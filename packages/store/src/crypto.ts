import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";

/**
 * `#168` — envelope encryption for the four free-text `data` columns.
 *
 * A 32-byte DEK encrypts rows; the DEK is wrapped by a 32-byte KEK that lives
 * outside the database (`LATENT_STORE_KEK` or a 0600 `LATENT_STORE_KEK_FILE`).
 * A copied SQLite file without that KEK is ciphertext, and the store refuses to
 * open instead of quietly reading or writing plaintext.
 */

export const KEK_BYTES = 32;
export const SEALED_PREFIX = "v1:";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export type StoreCryptoCode = "ENC_KEY_MISSING" | "ENC_KEY_INVALID" | "DECRYPT_FAILED";

export class StoreCryptoError extends Error {
  readonly code: StoreCryptoCode;
  constructor(code: StoreCryptoCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "StoreCryptoError";
    this.code = code;
  }
}

export function isSealed(value: string): boolean {
  return value.startsWith(SEALED_PREFIX);
}

function decodeKek(raw: string, source: string): Buffer {
  const trimmed = raw.trim();
  const decoded = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, "hex")
    : Buffer.from(trimmed, "base64");
  if (decoded.length !== KEK_BYTES) {
    throw new StoreCryptoError(
      "ENC_KEY_INVALID",
      `${source} must decode to ${String(KEK_BYTES)} bytes, got ${String(decoded.length)}`,
    );
  }
  return decoded;
}

/**
 * Read the key-encryption key from the environment. Returns `null` when neither
 * variable is set: a plaintext database from a pre-`#168` install must stay
 * openable, and refusing to open it would strand every existing file.
 */
export function loadKek(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const inline = env.LATENT_STORE_KEK;
  if (inline !== undefined && inline.trim() !== "") {
    return decodeKek(inline, "LATENT_STORE_KEK");
  }
  const file = env.LATENT_STORE_KEK_FILE;
  if (file !== undefined && file.trim() !== "") {
    // One descriptor for the permission check and the read: `stat` then
    // `readFile` would check one inode and read another if the path is swapped
    // between the two calls (CodeQL js/file-system-race).
    let fd: number | null = null;
    try {
      fd = openSync(file, "r");
      const stats = fstatSync(fd);
      if ((stats.mode & 0o077) !== 0) {
        throw new StoreCryptoError(
          "ENC_KEY_INVALID",
          `LATENT_STORE_KEK_FILE ${file} must be 0600, not ${(stats.mode & 0o777).toString(8)}`,
        );
      }
      return decodeKek(readFileSync(fd, "utf8"), `LATENT_STORE_KEK_FILE ${file}`);
    } catch (error) {
      if (error instanceof StoreCryptoError) throw error;
      throw new StoreCryptoError(
        "ENC_KEY_INVALID",
        `LATENT_STORE_KEK_FILE is not readable: ${String((error as Error).message)}`,
      );
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }
  return null;
}

export function generateDek(): Buffer {
  return randomBytes(KEK_BYTES);
}

/** `v1:` + base64(nonce ‖ tag ‖ ciphertext), one random nonce per call. */
export function sealBytes(key: Buffer, plaintext: Buffer): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return SEALED_PREFIX + Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString("base64");
}

/** The string form used by row payloads; the envelope is byte-identical. */
export function seal(key: Buffer, plaintext: string): string {
  return sealBytes(key, Buffer.from(plaintext, "utf8"));
}

/**
 * The binary half of the envelope (`#582`). A retained media blob is raw bytes,
 * so encrypting its base64 text would expand it twice; this keeps the envelope
 * at one `v1:` layer and returns the original bytes without an intermediate
 * string.
 */
export function openBytes(key: Buffer, sealed: string): Buffer {
  if (!isSealed(sealed)) {
    throw new StoreCryptoError("DECRYPT_FAILED", "value is not a v1 envelope");
  }
  const bytes = Buffer.from(sealed.slice(SEALED_PREFIX.length), "base64");
  if (bytes.length < NONCE_BYTES + TAG_BYTES) {
    throw new StoreCryptoError("DECRYPT_FAILED", "envelope is shorter than its nonce and tag");
  }
  const nonce = bytes.subarray(0, NONCE_BYTES);
  const tag = bytes.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES);
  const ciphertext = bytes.subarray(NONCE_BYTES + TAG_BYTES);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    // Never echo the ciphertext or the key: a tampered row is only "it did not
    // authenticate", and the caller must not receive a partial field.
    throw new StoreCryptoError(
      "DECRYPT_FAILED",
      "the row did not authenticate; it was tampered with or encrypted under another key",
    );
  }
}

export function unseal(key: Buffer, sealed: string): string {
  return openBytes(key, sealed).toString("utf8");
}
