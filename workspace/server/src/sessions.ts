import { secretToken, sha256 } from "./util.ts";

import type { Db } from "./db.ts";
import type { User } from "./context.ts";

export const SESSION_COOKIE = "workspace_session";
export const SESSION_TTL = 14 * 24 * 3600 * 1000;

export const toUser = (row: any): User => ({
  id: row.id,
  email: row.email,
  name: row.name,
  color: row.color,
  preferences: JSON.parse(row.preferences),
  totpEnabled: !!row.totp_enabled,
});

export const createSession = (db: Db, userId: string) => {
  const token = secretToken();
  db.run(
    "INSERT INTO sessions (hash, user_id, expires_at) VALUES (?, ?, ?)",
    sha256(token),
    userId,
    Date.now() + SESSION_TTL,
  );
  return token;
};

export const findSessionUser = (db: Db, token: string | undefined) => {
  if (!token) {
    return null;
  }
  const row = db.get(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.hash = ? AND s.expires_at > ?`,
    sha256(token),
    Date.now(),
  );
  return row ? toUser(row) : null;
};
