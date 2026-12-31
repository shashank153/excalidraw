import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export type Config = {
  host: string;
  port: number;
  dataDir: string;
  /** where people open the app; links and cookies are based on it */
  publicUrl: string;
  /** "invite" only lets people with an invite link create an account */
  signup: "open" | "invite";
  /** the built front end, served by this server in production */
  staticDir: string | null;
  iceServers: unknown[];
  /** 32 bytes; encrypts provider keys and two-factor secrets at rest */
  secret: Buffer;
  /** used by workspaces which don't have an AI key of their own */
  geminiKey: string | null;
  /** how often one person can use `geminiKey` per day, in all workspaces */
  geminiDailyLimit: number;
  trustProxy: boolean;
};

/**
 * Reads a secret from the file `NAME_FILE` points to, or else from `NAME`. A
 * file is safer: variables show up in process lists and `docker inspect`.
 */
const readSecret = (env: NodeJS.ProcessEnv, name: string) => {
  const file = env[`${name}_FILE`];
  const value = file ? readFileSync(file, "utf8") : env[name];
  // nothing this process starts or logs should come across it
  delete env[name];
  if (!value?.trim()) {
    return undefined;
  }
  if (file && statSync(file).mode & 0o077) {
    throw new Error(
      `${name}_FILE can be read by other people. Run: chmod 600 ${file}`,
    );
  }
  return value.trim();
};

const loadGeminiKey = (
  env: NodeJS.ProcessEnv,
  signup: Config["signup"],
  publicUrl: string,
) => {
  const key = readSecret(env, "GEMINI_API_KEY");
  if (!key) {
    return null;
  }
  if (/[^\x21-\x7e]/.test(key)) {
    throw new Error("The Gemini key must be a single line without spaces");
  }
  const { hostname } = new URL(publicUrl);
  if (signup === "open" && !["localhost", "127.0.0.1"].includes(hostname)) {
    throw new Error(
      "Anyone could sign up and use up the Gemini key. Set SIGNUP=invite.",
    );
  }
  return key;
};

const loadSecret = (dataDir: string, fromEnv: string | undefined) => {
  if (fromEnv) {
    const secret = Buffer.from(fromEnv, "hex");
    if (secret.length !== 32) {
      throw new Error("SECRET_KEY must be 64 hex characters (32 bytes)");
    }
    return secret;
  }
  const file = path.join(dataDir, "secret.key");
  if (!existsSync(file)) {
    writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 });
  }
  return Buffer.from(readFileSync(file, "utf8").trim(), "hex");
};

export const loadConfig = (
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<Config> = {},
): Config => {
  const dataDir =
    overrides.dataDir ??
    path.resolve(env.DATA_DIR || path.join(here, "../../data"));
  mkdirSync(path.join(dataDir, "files"), { recursive: true });
  try {
    // drawings, sessions and keys are nobody else's business on this machine
    chmodSync(dataDir, 0o700);
  } catch {
    // a mounted volume can belong to someone else
  }
  const staticDir = path.resolve(
    env.STATIC_DIR || path.join(here, "../../app/dist"),
  );

  const publicUrl = (env.PUBLIC_URL || "http://localhost:3100").replace(
    /\/$/,
    "",
  );
  const signup = env.SIGNUP === "invite" ? "invite" : "open";
  const geminiDailyLimit = Number(env.GEMINI_DAILY_LIMIT || 100);
  if (!Number.isInteger(geminiDailyLimit) || geminiDailyLimit < 1) {
    throw new Error("GEMINI_DAILY_LIMIT must be a whole number above 0");
  }

  return {
    host: env.HOST || "127.0.0.1",
    port: Number(env.PORT || 3101),
    dataDir,
    publicUrl,
    signup,
    geminiKey: loadGeminiKey(env, signup, publicUrl),
    geminiDailyLimit,
    staticDir: existsSync(path.join(staticDir, "index.html"))
      ? staticDir
      : null,
    iceServers: env.ICE_SERVERS
      ? JSON.parse(env.ICE_SERVERS)
      : [{ urls: "stun:stun.l.google.com:19302" }],
    secret: loadSecret(dataDir, readSecret(env, "SECRET_KEY")),
    trustProxy: env.TRUST_PROXY === "true",
    ...overrides,
  };
};
