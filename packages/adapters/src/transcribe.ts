import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { basename, extname } from "node:path";

import type { MediaInput, Ocr, Transcriber, Transcript } from "@latent/core";

/**
 * #190: the local transcriber is a **subprocess**, not a dependency. whisper.cpp
 * and tesseract are installed by the operator and pointed at with an environment
 * variable; this repository never downloads a model and never calls a network.
 * The binary missing is a named failure, because a capture that silently stores
 * an empty transcript is worse than a capture that refuses.
 */
export class TranscriberUnavailable extends Error {
  readonly code = "TRANSCRIBER_UNAVAILABLE";
  constructor(message: string) {
    super(message);
    this.name = "TranscriberUnavailable";
  }
}

export class MediaUnreadable extends Error {
  readonly code = "MEDIA_UNREADABLE";
  constructor(message: string) {
    super(message);
    this.name = "MediaUnreadable";
  }
}

/**
 * A recording can be long, but a capture must not block forever, and a
 * transcript over a megabyte must not be reported as "binary missing" (#190
 * review): both limits are named here so the error can say what happened.
 */
const TIMEOUT_MS = 180_000;
const MAX_BUFFER = 16 * 1024 * 1024;

const AUDIO = new Set([".wav", ".mp3", ".m4a", ".ogg", ".flac"]);
const IMAGE = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

function requireReadable(path: string, allowed: Set<string>, kind: string): void {
  if (!existsSync(path) || !statSync(path).isFile()) {
    throw new MediaUnreadable(`no such ${kind} file: ${path}`);
  }
  if (!allowed.has(extname(path).toLowerCase())) {
    throw new MediaUnreadable(
      `unsupported ${kind} extension ${JSON.stringify(extname(path))}; expected ${[...allowed].join(", ")}`,
    );
  }
}

/** The binary's own first line of `--version`, or `unknown` if it cannot say. */
function versionOf(bin: string): string {
  const result = spawnSync(bin, ["--version"], { encoding: "utf8" });
  if (result.status !== 0) return "unknown";
  const line = (result.stdout ?? "").split("\n")[0]?.trim() ?? "";
  return line === "" ? "unknown" : line;
}

function run(bin: string, args: string[]): string {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    timeout: TIMEOUT_MS,
    maxBuffer: MAX_BUFFER,
  });
  if (result.error !== undefined && result.error !== null) {
    const code = (result.error as { code?: string }).code;
    if (code === "ETIMEDOUT") {
      throw new TranscriberUnavailable(
        `${bin} did not finish within ${TIMEOUT_MS / 1000}s; a capture is not allowed to block forever`,
      );
    }
    if (code === "ENOBUFS") {
      throw new TranscriberUnavailable(
        `${basename(bin)} printed more than ${MAX_BUFFER} bytes; the transcript is larger than this capture accepts`,
      );
    }
    // A missing executable is the operator's install problem, not the media's.
    throw new TranscriberUnavailable(
      `cannot run ${bin}: ${result.error.message}; install it and point LATENT_WHISPER_BIN / LATENT_TESSERACT_BIN at it`,
    );
  }
  if (result.status !== 0) {
    const detail = (result.stderr ?? "").trim().split("\n")[0] ?? "";
    throw new TranscriberUnavailable(
      `${basename(bin)} exited ${result.status ?? "unknown"}${detail === "" ? "" : `: ${detail}`}`,
    );
  }
  return result.stdout ?? "";
}

class WhisperTranscriber implements Transcriber {
  readonly #bin: string;
  #version: string | null = null;

  constructor(bin: string) {
    this.#bin = bin;
  }

  /** Asked once per instance: the banner of a binary does not change while we run. */
  #model(): string {
    this.#version ??= versionOf(this.#bin);
    return this.#version;
  }

  async transcribe(input: MediaInput): Promise<Transcript> {
    requireReadable(input.path, AUDIO, "audio");
    const stdout = run(this.#bin, ["--json", input.path]);
    let parsed: { text?: unknown; language?: unknown };
    try {
      parsed = JSON.parse(stdout) as { text?: unknown; language?: unknown };
    } catch {
      throw new TranscriberUnavailable(
        `${basename(this.#bin)} printed output that is not JSON; expected {"text","language"}`,
      );
    }
    if (typeof parsed.text !== "string" || parsed.text.trim() === "") {
      throw new TranscriberUnavailable(
        `${basename(this.#bin)} returned no text for ${basename(input.path)}`,
      );
    }
    return {
      text: parsed.text,
      language: typeof parsed.language === "string" ? parsed.language : null,
      model: this.#model(),
    };
  }
}

class TesseractOcr implements Ocr {
  readonly #bin: string;
  #version: string | null = null;

  constructor(bin: string) {
    this.#bin = bin;
  }

  #model(): string {
    this.#version ??= versionOf(this.#bin);
    return this.#version;
  }

  async ocr(input: MediaInput): Promise<Transcript> {
    requireReadable(input.path, IMAGE, "image");
    const text = run(this.#bin, [input.path, "stdout"]).trim();
    if (text === "") {
      throw new TranscriberUnavailable(
        `${basename(this.#bin)} returned no text for ${basename(input.path)}`,
      );
    }
    return { text, language: null, model: this.#model() };
  }
}

/** A transcriber that always refuses, so a caller can wire the port before installing one. */
export class UnavailableTranscriber implements Transcriber {
  async transcribe(): Promise<Transcript> {
    throw new TranscriberUnavailable(
      "LATENT_WHISPER_BIN is not set; a voice capture needs a local whisper.cpp binary",
    );
  }
}

export class UnavailableOcr implements Ocr {
  async ocr(): Promise<Transcript> {
    throw new TranscriberUnavailable(
      "LATENT_TESSERACT_BIN is not set; an image capture needs a local tesseract binary",
    );
  }
}

export function transcriberFromEnv(
  env: Record<string, string | undefined> = process.env,
): Transcriber {
  const bin = env.LATENT_WHISPER_BIN;
  return bin === undefined || bin === "" ? new UnavailableTranscriber() : new WhisperTranscriber(bin);
}

export function ocrFromEnv(env: Record<string, string | undefined> = process.env): Ocr {
  const bin = env.LATENT_TESSERACT_BIN;
  return bin === undefined || bin === "" ? new UnavailableOcr() : new TesseractOcr(bin);
}
