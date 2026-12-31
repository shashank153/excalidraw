import {
  bad,
  colorFor,
  createLimiter,
  email,
  forbidden,
  hashPassword,
  HttpError,
  id,
  matchTotp,
  newTotpSecret,
  notFound,
  oneOf,
  password,
  secretToken,
  sha256,
  text,
  verifyPassword,
} from "../util.ts";
import { createSession, SESSION_COOKIE, SESSION_TTL } from "../sessions.ts";

import type { FastifyInstance, FastifyReply } from "fastify";
import type { Context, Role } from "../context.ts";
import type { Row } from "../db.ts";

const RESET_TTL = 24 * 3600 * 1000;

export const authRoutes = (app: FastifyInstance, ctx: Context) => {
  const { db, config } = ctx;
  const byAddress = createLimiter(50, 15 * 60_000);
  const byAccount = createLimiter(10, 15 * 60_000);
  // spends the same time on unknown addresses, so they can't be told apart
  const decoy = hashPassword(secretToken());

  const signIn = (reply: FastifyReply, userId: string) =>
    reply.setCookie(SESSION_COOKIE, createSession(db, userId), {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: config.publicUrl.startsWith("https:"),
      maxAge: SESSION_TTL / 1000,
    });

  const findInvite = (token: unknown) =>
    typeof token === "string"
      ? db.get(
          `SELECT i.*, w.name AS workspace_name FROM invites i
            JOIN workspaces w ON w.id = i.workspace_id
            WHERE i.token = ? AND i.expires_at > ?`,
          token,
          Date.now(),
        )
      : undefined;

  const acceptInvite = (
    invite: Row,
    user: { id: string; name: string; email: string },
  ) => {
    if (invite.email && invite.email !== user.email.toLowerCase()) {
      throw forbidden(`This invite is for ${invite.email}`);
    }
    ctx.addMember(invite.workspace_id, user.id, invite.role as Role);
    if (invite.email) {
      db.run("DELETE FROM invites WHERE id = ?", invite.id);
    }
    ctx.log(invite.workspace_id, user.name, "joined the workspace");
    ctx.hub.workspaceChanged(invite.workspace_id);
    return invite.workspace_id as string;
  };

  /** a new server has nobody yet who could send an invite */
  const signupOpen = () =>
    config.signup === "open" || !db.get("SELECT 1 FROM users");

  app.get("/api/config", { config: { public: true } }, async () => ({
    signup: signupOpen() ? "open" : "invite",
    publicUrl: config.publicUrl,
    iceServers: config.iceServers,
  }));

  app.get<{ Params: { token: string } }>(
    "/api/invites/:token",
    { config: { public: true } },
    async (request) => {
      byAddress(request.ip);
      const invite = findInvite(request.params.token);
      if (!invite) {
        throw notFound("Invite");
      }
      return {
        workspace: invite.workspace_name,
        email: invite.email,
        role: invite.role,
      };
    },
  );

  app.post<{ Params: { token: string } }>(
    "/api/invites/:token/accept",
    async (request) => {
      const invite = findInvite(request.params.token);
      if (!invite) {
        throw notFound("Invite");
      }
      return { workspaceId: acceptInvite(invite, request.user!) };
    },
  );

  app.post<{ Body: Row }>(
    "/api/auth/signup",
    { config: { public: true } },
    async (request, reply) => {
      byAddress(request.ip);
      const body = request.body ?? {};
      const invite = findInvite(body.invite);
      if (body.invite && !invite) {
        throw bad("This invite has expired. Ask for a new one.");
      }
      if (!invite && !signupOpen()) {
        throw forbidden("You need an invite to join");
      }
      const user = {
        id: id(),
        name: text(body.name, "Name", { max: 80 }),
        email: email(body.email),
      };
      if (invite?.email && invite.email !== user.email) {
        throw forbidden(`This invite is for ${invite.email}`);
      }
      const workspaceName = invite
        ? null
        : text(body.workspace || `${user.name}'s workspace`, "Workspace name", {
            max: 80,
          });
      const hash = await hashPassword(password(body.password));
      if (db.get("SELECT 1 FROM users WHERE email = ?", user.email)) {
        throw new HttpError(409, "An account with this email already exists");
      }
      const workspaceId = db.tx(() => {
        db.run(
          `INSERT INTO users (id, email, name, password_hash, color, created_at)
            VALUES (?, ?, ?, ?, ?, ?)`,
          user.id,
          user.email,
          user.name,
          hash,
          colorFor(user.id),
          Date.now(),
        );
        return invite
          ? acceptInvite(invite, user)
          : ctx.createWorkspace(workspaceName!, user.id);
      });
      signIn(reply, user.id);
      return { workspaceId };
    },
  );

  app.post<{ Body: Row }>(
    "/api/auth/login",
    { config: { public: true } },
    async (request, reply) => {
      const address = email(request.body?.email);
      byAddress(request.ip);
      byAccount(address);
      const row = db.get("SELECT * FROM users WHERE email = ?", address);
      const matches = await verifyPassword(
        String(request.body?.password ?? ""),
        row?.password_hash ?? (await decoy),
      );
      if (!row || !matches) {
        throw new HttpError(401, "Wrong email or password");
      }
      if (row.totp_enabled) {
        const code = String(request.body?.code ?? "").replace(/\s/g, "");
        if (!code) {
          throw new HttpError(401, "Enter the code from your app", "code");
        }
        const step = matchTotp(
          ctx.unseal(row.totp_secret),
          code,
          row.totp_last_step,
        );
        if (step === null) {
          throw new HttpError(401, "That code isn't right", "code");
        }
        db.run(
          "UPDATE users SET totp_last_step = ? WHERE id = ?",
          step,
          row.id,
        );
      }
      signIn(reply, row.id);
      return { ok: true };
    },
  );

  app.post("/api/auth/logout", async (request, reply) => {
    db.run(
      "DELETE FROM sessions WHERE hash = ?",
      sha256(request.cookies[SESSION_COOKIE] ?? ""),
    );
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    ctx.hub.recheckAccess();
    return { ok: true };
  });

  app.post("/api/auth/logout-everywhere", async (request, reply) => {
    db.run("DELETE FROM sessions WHERE user_id = ?", request.user!.id);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    ctx.hub.recheckAccess();
    return { ok: true };
  });

  app.post<{ Body: Row }>(
    "/api/auth/reset",
    { config: { public: true } },
    async (request) => {
      byAddress(request.ip);
      const next = password(request.body?.password);
      const reset = db.get(
        "SELECT * FROM resets WHERE hash = ? AND expires_at > ?",
        sha256(String(request.body?.token ?? "")),
        Date.now(),
      );
      if (!reset) {
        throw bad("This link has expired. Ask your admin for a new one.");
      }
      const hash = await hashPassword(next);
      db.tx(() => {
        db.run(
          "UPDATE users SET password_hash = ? WHERE id = ?",
          hash,
          reset.user_id,
        );
        db.run("DELETE FROM resets WHERE user_id = ?", reset.user_id);
        db.run("DELETE FROM sessions WHERE user_id = ?", reset.user_id);
      });
      ctx.hub.recheckAccess();
      return { ok: true };
    },
  );

  /** there's no mail server to send these, so an admin passes them on */
  app.post<{ Params: { workspaceId: string; userId: string } }>(
    "/api/workspaces/:workspaceId/members/:userId/reset-link",
    async (request) => {
      const { workspaceId, userId } = request.params;
      ctx.requireMember(request.user!, workspaceId, ["admin"]);
      if (!ctx.membership(userId, workspaceId)) {
        throw notFound("Member");
      }
      // an account can be in several workspaces, and a reset opens them all
      const elsewhere = db.get(
        `SELECT 1 FROM members theirs WHERE theirs.user_id = ? AND NOT EXISTS (
          SELECT 1 FROM members mine WHERE mine.workspace_id = theirs.workspace_id
            AND mine.user_id = ? AND mine.role = 'admin')`,
        userId,
        request.user!.id,
      );
      if (elsewhere) {
        throw forbidden(
          "This person is also in workspaces you don't manage, so you can't reset their password",
        );
      }
      const token = secretToken();
      db.run(
        "INSERT INTO resets (hash, user_id, expires_at) VALUES (?, ?, ?)",
        sha256(token),
        userId,
        Date.now() + RESET_TTL,
      );
      const target = db.get("SELECT name FROM users WHERE id = ?", userId)!;
      ctx.log(
        workspaceId,
        request.user!.name,
        "created a password reset link",
        target.name,
      );
      return { url: `${config.publicUrl}/reset/${token}` };
    },
  );

  // --- the signed-in user ---------------------------------------------------

  app.get("/api/me", async (request) => ({
    user: request.user,
    workspaces: db.all(
      `SELECT w.id, w.name, m.role FROM members m
        JOIN workspaces w ON w.id = m.workspace_id
        WHERE m.user_id = ? ORDER BY w.name COLLATE NOCASE`,
      request.user!.id,
    ),
    unread: db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL",
      request.user!.id,
    )!.n,
  }));

  app.patch<{ Body: Row }>("/api/me", async (request) => {
    const user = request.user!;
    const body = request.body ?? {};
    if (body.name !== undefined) {
      db.run(
        "UPDATE users SET name = ? WHERE id = ?",
        text(body.name, "Name", { max: 80 }),
        user.id,
      );
    }
    if (body.color !== undefined) {
      if (!/^#[0-9a-f]{6}$/i.test(String(body.color))) {
        throw bad("Pick a color from the list");
      }
      db.run("UPDATE users SET color = ? WHERE id = ?", body.color, user.id);
    }
    if (body.preferences) {
      const { theme, home, sort } = body.preferences;
      const next = { ...user.preferences };
      if (theme !== undefined) {
        next.theme = oneOf(theme, ["light", "dark", "system"], "Theme");
      }
      if (home !== undefined) {
        next.home = oneOf(home, ["dashboard", "private"], "Home page");
      }
      if (sort !== undefined) {
        next.sort = oneOf(sort, ["modified", "created", "name"], "Sort order");
      }
      db.run(
        "UPDATE users SET preferences = ? WHERE id = ?",
        JSON.stringify(next),
        user.id,
      );
    }
    return { ok: true };
  });

  const checkPassword = async (userId: string, given: unknown) => {
    byAccount(userId);
    const row = db.get("SELECT password_hash FROM users WHERE id = ?", userId)!;
    if (!(await verifyPassword(String(given ?? ""), row.password_hash))) {
      throw new HttpError(403, "That's not your current password");
    }
  };

  app.post<{ Body: Row }>("/api/me/password", async (request) => {
    await checkPassword(request.user!.id, request.body?.current);
    const hash = await hashPassword(password(request.body?.next));
    db.tx(() => {
      db.run(
        "UPDATE users SET password_hash = ? WHERE id = ?",
        hash,
        request.user!.id,
      );
      // other devices have to sign in again
      db.run(
        "DELETE FROM sessions WHERE user_id = ? AND hash != ?",
        request.user!.id,
        sha256(request.cookies[SESSION_COOKIE] ?? ""),
      );
    });
    return { ok: true };
  });

  app.post<{ Body: Row }>("/api/me/two-factor/setup", async (request) => {
    const user = request.user!;
    await checkPassword(user.id, request.body?.password);
    if (user.totpEnabled) {
      throw bad("Two-factor authentication is already on");
    }
    const secret = newTotpSecret();
    db.run(
      "UPDATE users SET totp_secret = ? WHERE id = ?",
      ctx.seal(secret),
      user.id,
    );
    const label = encodeURIComponent(`Team Canvas:${user.email}`);
    return {
      secret,
      uri: `otpauth://totp/${label}?secret=${secret}&issuer=Team%20Canvas`,
    };
  });

  app.post<{ Body: Row }>("/api/me/two-factor/enable", async (request) => {
    byAccount(request.user!.id);
    const row = db.get(
      "SELECT totp_secret, totp_last_step FROM users WHERE id = ?",
      request.user!.id,
    )!;
    const step =
      row.totp_secret &&
      matchTotp(
        ctx.unseal(row.totp_secret),
        String(request.body?.code ?? "").replace(/\s/g, ""),
        row.totp_last_step,
      );
    if (!step) {
      throw bad("That code isn't right. Check the time on your phone.");
    }
    db.run(
      "UPDATE users SET totp_enabled = 1, totp_last_step = ? WHERE id = ?",
      step,
      request.user!.id,
    );
    return { ok: true };
  });

  app.post<{ Body: Row }>("/api/me/two-factor/disable", async (request) => {
    await checkPassword(request.user!.id, request.body?.password);
    db.run(
      "UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?",
      request.user!.id,
    );
    return { ok: true };
  });

  app.get("/api/me/library", async (request) => ({
    libraryItems: JSON.parse(
      db.get("SELECT library FROM users WHERE id = ?", request.user!.id)!
        .library,
    ),
  }));

  app.put<{ Body: Row }>("/api/me/library", async (request) => {
    if (!Array.isArray(request.body?.libraryItems)) {
      throw bad("libraryItems must be a list");
    }
    db.run(
      "UPDATE users SET library = ? WHERE id = ?",
      JSON.stringify(request.body.libraryItems),
      request.user!.id,
    );
    return { ok: true };
  });

  app.get("/api/notifications", async (request) =>
    db.all(
      `SELECT n.*, s.name AS scene_name FROM notifications n
        JOIN scenes s ON s.id = n.scene_id AND s.deleted_at IS NULL
        JOIN members m ON m.workspace_id = n.workspace_id AND m.user_id = n.user_id
        WHERE n.user_id = ? ORDER BY n.created_at DESC LIMIT 50`,
      request.user!.id,
    ),
  );

  app.post("/api/notifications/read", async (request) => {
    db.run(
      "UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL",
      Date.now(),
      request.user!.id,
    );
    return { ok: true };
  });
};
