import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  MediaUnreadable,
  TranscriberUnavailable,
  transcriberFromEnv,
  ocrFromEnv,
} from "../src/transcribe.js";

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const wav = `${fixtures}capture.wav`;
const png = `${fixtures}capture.png`;

test("a whisper.cpp stand-in is read for its transcript, language and version (#190 B1)", async () => {
  const transcriber = transcriberFromEnv({
    LATENT_WHISPER_BIN: `${fixtures}fake-whisper.sh`,
  });
  const result = await transcriber.transcribe({ path: wav });
  assert.deepEqual(result, {
    text: "a soil biosensor needs a readout",
    language: "en",
    model: "whisper.cpp 1.7.4-fake",
  });
});

test("an unset binary is TRANSCRIBER_UNAVAILABLE, never an empty transcript (#190 C1)", async () => {
  const transcriber = transcriberFromEnv({});
  await assert.rejects(
    () => transcriber.transcribe({ path: wav }),
    (error: unknown) =>
      error instanceof TranscriberUnavailable &&
      error.code === "TRANSCRIBER_UNAVAILABLE" &&
      /LATENT_WHISPER_BIN/.test(error.message),
  );
});

test("a missing media file is MEDIA_UNREADABLE before any subprocess (#190 C2)", async () => {
  const transcriber = transcriberFromEnv({
    LATENT_WHISPER_BIN: `${fixtures}fake-whisper.sh`,
  });
  await assert.rejects(
    () => transcriber.transcribe({ path: `${fixtures}absent.wav` }),
    (error: unknown) =>
      error instanceof MediaUnreadable && error.code === "MEDIA_UNREADABLE",
  );
});

test("an unsupported extension is MEDIA_UNREADABLE, not a text fallback (#190 C2)", async () => {
  const transcriber = transcriberFromEnv({
    LATENT_WHISPER_BIN: `${fixtures}fake-whisper.sh`,
  });
  await assert.rejects(
    () => transcriber.transcribe({ path: `${fixtures}fake-whisper.sh` }),
    (error: unknown) =>
      error instanceof MediaUnreadable && error.code === "MEDIA_UNREADABLE",
  );
});

test("an OCR stand-in returns the image text and its version (#190 B1)", async () => {
  const ocr = ocrFromEnv({ LATENT_TESSERACT_BIN: `${fixtures}fake-tesseract.sh` });
  const result = await ocr.ocr({ path: png });
  assert.deepEqual(result, {
    text: "a soil biosensor sketch",
    language: null,
    model: "tesseract 5.4.1-fake",
  });
});

test("an unset OCR binary is TRANSCRIBER_UNAVAILABLE, not an empty text (#190 C1)", async () => {
  const ocr = ocrFromEnv({});
  await assert.rejects(
    () => ocr.ocr({ path: png }),
    (error: unknown) => error instanceof TranscriberUnavailable,
  );
});
