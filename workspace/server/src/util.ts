import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

import { nanoid } from "nanoid";

export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string | undefined;
  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const bad = (message: string) => new HttpError(400, message);
export const forbidden = (message = "You don't have access to this") =>
  new HttpError(403, message);
export const notFound = (what = "Page") =>
  new HttpError(404, `${what} not found`);

export const id = () => nanoid(16);
/** for anything which grants access by itself (links, sessions, keys) */
export const secretToken = () => randomBytes(24).toString("base64url");
export const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  length: number,
) => Promise<Buffer>;

export const hashPassword = async (password: string) => {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `${salt.toString("hex")}:${key.toString("hex")}`;
};

export const verifyPassword = async (password: string, stored: string) => {
  const [salt, key] = stored.split(":").map((part) => Buffer.from(part, "hex"));
  return timingSafeEqual(await scryptAsync(password, salt, 64), key);
};

export const encrypt = (secret: Buffer, value: string) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret, iv);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
};

export const decrypt = (secret: Buffer, value: string) => {
  const raw = Buffer.from(value, "base64");
  const decipher = createDecipheriv("aes-256-gcm", secret, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([
    decipher.update(raw.subarray(28)),
    decipher.final(),
  ]).toString("utf8");
};

// --- one-time codes (RFC 6238, what authenticator apps generate) -----------

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const newTotpSecret = () =>
  Array.from(randomBytes(32), (byte) => BASE32[byte % 32]).join("");

export const totpAt = (secret: string, step: number) => {
  let bits = "";
  for (const char of secret) {
    bits += BASE32.indexOf(char).toString(2).padStart(5, "0");
  }
  const key = Buffer.from(
    (bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  return String(
    (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000,
  ).padStart(6, "0");
};

/** the time step the code belongs to, or null if it's wrong or was used */
export const matchTotp = (secret: string, code: string, lastStep: number) => {
  const now = Math.floor(Date.now() / 30_000);
  for (const step of [now - 1, now, now + 1]) {
    if (step > lastStep && totpAt(secret, step) === code) {
      return step;
    }
  }
  return null;
};

// --- input checks ----------------------------------------------------------

export const text = (
  value: unknown,
  label: string,
  { min = 1, max = 200 }: { min?: number; max?: number } = {},
) => {
  if (typeof value !== "string") {
    throw bad(`${label} is required`);
  }
  const trimmed = value.trim();
  if (trimmed.length < min) {
    throw bad(
      min === 1 ? `${label} is required` : `${label} needs ${min}+ characters`,
    );
  }
  if (trimmed.length > max) {
    throw bad(`${label} can be at most ${max} characters`);
  }
  return trimmed;
};

export const oneOf = <T extends string>(
  value: unknown,
  options: readonly T[],
  label: string,
): T => {
  if (!options.includes(value as T)) {
    throw bad(`${label} must be one of: ${options.join(", ")}`);
  }
  return value as T;
};

export const email = (value: unknown) => {
  const address = text(value, "Email", { max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
    throw bad("That doesn't look like an email address");
  }
  return address;
};

export const password = (value: unknown) => {
  if (typeof value !== "string" || value.length < 8) {
    throw bad("Use a password with at least 8 characters");
  }
  if (value.length > 200) {
    throw bad("That password is too long");
  }
  return value;
};

/** fixed-window limiter for sign-in attempts and other guessable things */
export const createLimiter = (limit: number, windowMs: number) => {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (key: string) => {
    const now = Date.now();
    if (hits.size > 10_000) {
      for (const [k, hit] of hits) {
        if (hit.resetAt < now) {
          hits.delete(k);
        }
      }
    }
    const hit = hits.get(key);
    if (!hit || hit.resetAt < now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }
    if (++hit.count > limit) {
      throw new HttpError(
        429,
        "Too many attempts. Try again in a few minutes.",
      );
    }
  };
};

const COLORS = [
  "#6965db",
  "#1c7ed6",
  "#0c8599",
  "#2f9e44",
  "#e8590c",
  "#c2255c",
  "#9c36b5",
];
export const colorFor = (value: string) =>
  COLORS[parseInt(sha256(value).slice(0, 8), 16) % COLORS.length];
