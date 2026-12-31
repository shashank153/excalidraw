import {
  bad,
  email,
  forbidden,
  id,
  notFound,
  oneOf,
  secretToken,
  sha256,
  text,
} from "../util.ts";
import { DEFAULT_PROVIDER, PROVIDERS } from "../ai.ts";

import { deleteBlobs } from "./scenes.ts";

import type { FastifyInstance } from "fastify";
import type { Context, Role } from "../context.ts";
import type { Row } from "../db.ts";

const ROLES = ["admin", "member", "viewer"] as const;
const INVITE_TTL = 14 * 24 * 3600 * 1000;

type WorkspaceParams = { Params: { workspaceId: string }; Body: Row };

export const workspaceRoutes = (app: FastifyInstance, ctx: Context) => {
  const { db, config } = ctx;

  const countAdmins = (workspaceId: string) =>
    db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM members WHERE workspace_id = ? AND role = 'admin'",
      workspaceId,
    )!.n;

  app.post<{ Body: Row }>("/api/workspaces", async (request) => {
    // on invite-only servers people stay in the workspaces they're invited to
    if (
      config.signup === "invite" &&
      !db.get(
        "SELECT 1 FROM members WHERE user_id = ? AND role = 'admin'",
        request.user!.id,
      )
    ) {
      throw forbidden("Only admins can create workspaces here");
    }
    const name = text(request.body?.name, "Workspace name", { max: 80 });
    return { id: ctx.createWorkspace(name, request.user!.id) };
  });

  app.get<WorkspaceParams>("/api/workspaces/:workspaceId", async (request) => {
    const { workspaceId } = request.params;
    const user = request.user!;
    const role = ctx.requireMember(user, workspaceId);
    ctx.privateCollection(workspaceId, user.id);
    const { aiKey, ...settings } = ctx.settings(workspaceId);
    const usesServerKey =
      !aiKey &&
      !!ctx.config.geminiKey &&
      (settings.aiProvider ?? DEFAULT_PROVIDER) === "gemini";
    return {
      ...db.get("SELECT id, name FROM workspaces WHERE id = ?", workspaceId)!,
      role,
      settings: {
        ...settings,
        hasAiKey: !!aiKey,
        serverHasGeminiKey: !!ctx.config.geminiKey,
        aiReady: (!!aiKey || usesServerKey) && settings.aiEnabled !== false,
      },
      collections: db.all(
        `SELECT c.id, c.name, c.icon, c.position, c.owner_id IS NOT NULL AS private,
          (SELECT COUNT(*) FROM scenes s
            WHERE s.collection_id = c.id AND s.deleted_at IS NULL) AS scenes
          FROM collections c
          WHERE c.workspace_id = ? AND c.deleted_at IS NULL
            AND (c.owner_id IS NULL OR c.owner_id = ?)
          ORDER BY c.owner_id IS NULL, c.position, c.created_at`,
        workspaceId,
        user.id,
      ),
      members: db.all(
        `SELECT u.id, u.name, u.email, u.color, m.role, m.joined_at
          FROM members m JOIN users u ON u.id = m.user_id
          WHERE m.workspace_id = ? ORDER BY u.name COLLATE NOCASE`,
        workspaceId,
      ),
    };
  });

  app.patch<WorkspaceParams>(
    "/api/workspaces/:workspaceId",
    async (request) => {
      const { workspaceId } = request.params;
      ctx.requireMember(request.user!, workspaceId, ["admin"]);
      const body = request.body ?? {};
      if (body.name !== undefined) {
        const name = text(body.name, "Workspace name", { max: 80 });
        db.run(
          "UPDATE workspaces SET name = ? WHERE id = ?",
          name,
          workspaceId,
        );
        ctx.log(workspaceId, request.user!.name, "renamed the workspace", name);
      }
      if (body.settings) {
        const next = ctx.settings(workspaceId);
        const input = body.settings as Row;
        for (const key of [
          "sharingDisabled",
          "personalKeysEnabled",
          "aiEnabled",
        ] as const) {
          if (typeof input[key] === "boolean") {
            next[key] = input[key];
          }
        }
        if (input.aiProvider !== undefined) {
          const provider = oneOf(
            input.aiProvider,
            Object.keys(PROVIDERS),
            "Provider",
          );
          if (provider !== next.aiProvider) {
            // a key only fits the provider it was made for
            delete next.aiKey;
          }
          next.aiProvider = provider;
        }
        if (input.aiModel !== undefined) {
          next.aiModel = text(input.aiModel, "Model", { min: 0, max: 100 });
        }
        if (typeof input.aiKey === "string") {
          if (input.aiKey.trim()) {
            next.aiKey = ctx.seal(input.aiKey.trim());
          } else {
            delete next.aiKey;
          }
        }
        if (input.aiDailyLimit !== undefined) {
          const limit = Number(input.aiDailyLimit);
          if (!Number.isInteger(limit) || limit < 1 || limit > 100_000) {
            throw bad("The daily limit must be a whole number above 0");
          }
          next.aiDailyLimit = limit;
        }
        db.run(
          "UPDATE workspaces SET settings = ? WHERE id = ?",
          JSON.stringify(next),
          workspaceId,
        );
        ctx.log(
          workspaceId,
          request.user!.name,
          "changed workspace settings",
          Object.keys(input).join(", "),
        );
        ctx.hub.recheckAccess();
      }
      ctx.hub.workspaceChanged(workspaceId);
      return { ok: true };
    },
  );

  app.delete<WorkspaceParams>(
    "/api/workspaces/:workspaceId",
    async (request) => {
      const { workspaceId } = request.params;
      ctx.requireMember(request.user!, workspaceId, ["admin"]);
      const row = db.get(
        "SELECT name FROM workspaces WHERE id = ?",
        workspaceId,
      )!;
      if (request.body?.confirm !== row.name) {
        throw bad("Type the workspace name to confirm");
      }
      for (const scene of db.all(
        "SELECT id FROM scenes WHERE workspace_id = ?",
        workspaceId,
      )) {
        ctx.scenes.forget(scene.id);
        deleteBlobs(ctx, scene.id);
      }
      db.run("DELETE FROM workspaces WHERE id = ?", workspaceId);
      ctx.hub.recheckAccess();
      return { ok: true };
    },
  );

  // --- members and invites --------------------------------------------------

  app.patch<{
    Params: { workspaceId: string; userId: string };
    Body: Row;
  }>("/api/workspaces/:workspaceId/members/:userId", async (request) => {
    const { workspaceId, userId } = request.params;
    ctx.requireMember(request.user!, workspaceId, ["admin"]);
    const current = ctx.membership(userId, workspaceId);
    if (!current) {
      throw notFound("Member");
    }
    const role = oneOf<Role>(request.body?.role, ROLES, "Role");
    if (
      current === "admin" &&
      role !== "admin" &&
      countAdmins(workspaceId) < 2
    ) {
      throw bad("A workspace needs at least one admin");
    }
    db.run(
      "UPDATE members SET role = ? WHERE workspace_id = ? AND user_id = ?",
      role,
      workspaceId,
      userId,
    );
    const target = db.get("SELECT name FROM users WHERE id = ?", userId)!;
    ctx.log(workspaceId, request.user!.name, `made ${role}`, target.name);
    ctx.hub.recheckAccess();
    ctx.hub.workspaceChanged(workspaceId);
    return { ok: true };
  });

  /** removes someone, or leaves when it's the user's own id */
  app.delete<{ Params: { workspaceId: string; userId: string } }>(
    "/api/workspaces/:workspaceId/members/:userId",
    async (request) => {
      const { workspaceId, userId } = request.params;
      const self = userId === request.user!.id;
      ctx.requireMember(
        request.user!,
        workspaceId,
        self ? undefined : ["admin"],
      );
      const role = ctx.membership(userId, workspaceId);
      if (!role) {
        throw notFound("Member");
      }
      if (role === "admin" && countAdmins(workspaceId) < 2) {
        throw bad("Make someone else an admin first");
      }
      const target = db.get("SELECT name FROM users WHERE id = ?", userId)!;
      // the private collection stays, and is there again if they come back
      db.tx(() => {
        db.run(
          "DELETE FROM members WHERE workspace_id = ? AND user_id = ?",
          workspaceId,
          userId,
        );
        db.run(
          "DELETE FROM api_keys WHERE workspace_id = ? AND user_id = ?",
          workspaceId,
          userId,
        );
      });
      ctx.log(
        workspaceId,
        request.user!.name,
        self ? "left the workspace" : "removed",
        self ? "" : target.name,
      );
      ctx.hub.recheckAccess();
      ctx.hub.workspaceChanged(workspaceId);
      return { ok: true };
    },
  );

  app.get<WorkspaceParams>(
    "/api/workspaces/:workspaceId/invites",
    async (request) => {
      ctx.requireMember(request.user!, request.params.workspaceId, ["admin"]);
      return db
        .all(
          `SELECT id, email, role, token, created_at, expires_at FROM invites
            WHERE workspace_id = ? AND expires_at > ? ORDER BY created_at DESC`,
          request.params.workspaceId,
          Date.now(),
        )
        .map(({ token, ...invite }) => ({
          ...invite,
          url: `${config.publicUrl}/invite/${token}`,
        }));
    },
  );

  app.post<WorkspaceParams>(
    "/api/workspaces/:workspaceId/invites",
    async (request) => {
      const { workspaceId } = request.params;
      ctx.requireMember(request.user!, workspaceId, ["admin"]);
      const role = oneOf<Role>(request.body?.role, ROLES, "Role");
      const address = request.body?.email ? email(request.body.email) : null;
      if (!address && role === "admin") {
        throw bad("Add an email address to invite an admin");
      }
      if (
        address &&
        db.get(
          `SELECT 1 FROM members m JOIN users u ON u.id = m.user_id
            WHERE m.workspace_id = ? AND u.email = ?`,
          workspaceId,
          address,
        )
      ) {
        throw bad("They're already in this workspace");
      }
      const token = secretToken();
      db.run(
        `INSERT INTO invites (id, workspace_id, token, email, role, created_by,
          created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id(),
        workspaceId,
        token,
        address,
        role,
        request.user!.id,
        Date.now(),
        Date.now() + INVITE_TTL,
      );
      ctx.log(
        workspaceId,
        request.user!.name,
        `created a ${role} invite`,
        address ?? "anyone with the link",
      );
      return { url: `${config.publicUrl}/invite/${token}` };
    },
  );

  app.delete<{ Params: { workspaceId: string; inviteId: string } }>(
    "/api/workspaces/:workspaceId/invites/:inviteId",
    async (request) => {
      const { workspaceId, inviteId } = request.params;
      ctx.requireMember(request.user!, workspaceId, ["admin"]);
      db.run(
        "DELETE FROM invites WHERE id = ? AND workspace_id = ?",
        inviteId,
        workspaceId,
      );
      return { ok: true };
    },
  );

  // --- collections ----------------------------------------------------------

  app.post<WorkspaceParams>(
    "/api/workspaces/:workspaceId/collections",
    async (request) => {
      const { workspaceId } = request.params;
      ctx.requireMember(request.user!, workspaceId, ["admin", "member"]);
      const collectionId = id();
      const name = text(request.body?.name, "Name", { max: 80 });
      db.run(
        `INSERT INTO collections (id, workspace_id, name, icon, position, created_at)
          VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1
            FROM collections WHERE workspace_id = ?), ?)`,
        collectionId,
        workspaceId,
        name,
        text(request.body?.icon ?? "", "Icon", { min: 0, max: 16 }),
        workspaceId,
        Date.now(),
      );
      ctx.log(workspaceId, request.user!.name, "created collection", name);
      ctx.hub.workspaceChanged(workspaceId);
      return { id: collectionId };
    },
  );

  app.patch<{ Params: { collectionId: string }; Body: Row }>(
    "/api/collections/:collectionId",
    async (request) => {
      const collection = ctx.requireCollection(
        request.params.collectionId,
        request.user!,
        { edit: true },
      );
      if (collection.owner_id) {
        throw bad("Your private collection can't be changed");
      }
      const body = request.body ?? {};
      db.run(
        "UPDATE collections SET name = ?, icon = ?, position = ? WHERE id = ?",
        body.name === undefined
          ? collection.name
          : text(body.name, "Name", { max: 80 }),
        body.icon === undefined
          ? collection.icon
          : text(body.icon, "Icon", { min: 0, max: 16 }),
        Number.isFinite(body.position) ? body.position : collection.position,
        collection.id,
      );
      ctx.hub.workspaceChanged(collection.workspace_id);
      return { ok: true };
    },
  );

  app.delete<{ Params: { collectionId: string } }>(
    "/api/collections/:collectionId",
    async (request) => {
      const collection = ctx.requireCollection(
        request.params.collectionId,
        request.user!,
        { edit: true },
      );
      if (collection.owner_id) {
        throw bad("Your private collection can't be deleted");
      }
      const now = Date.now();
      db.tx(() => {
        db.run(
          "UPDATE scenes SET deleted_at = ? WHERE collection_id = ? AND deleted_at IS NULL",
          now,
          collection.id,
        );
        db.run(
          "UPDATE collections SET deleted_at = ? WHERE id = ?",
          now,
          collection.id,
        );
      });
      ctx.log(
        collection.workspace_id,
        request.user!.name,
        "moved collection to trash",
        collection.name,
      );
      ctx.hub.recheckAccess();
      ctx.hub.workspaceChanged(collection.workspace_id);
      return { ok: true };
    },
  );

  // --- API keys and logs ----------------------------------------------------

  app.get<WorkspaceParams>(
    "/api/workspaces/:workspaceId/keys",
    async (request) => {
      const { workspaceId } = request.params;
      const role = ctx.requireMember(request.user!, workspaceId);
      return db.all(
        `SELECT k.id, k.name, k.hint, k.permission, k.created_at, k.expires_at,
          k.last_used_at, k.user_id, u.name AS user_name
          FROM api_keys k LEFT JOIN users u ON u.id = k.user_id
          WHERE k.workspace_id = ? AND (k.user_id = ? OR ?)
          ORDER BY k.created_at DESC`,
        workspaceId,
        request.user!.id,
        role === "admin" ? 1 : 0,
      );
    },
  );

  app.post<WorkspaceParams>(
    "/api/workspaces/:workspaceId/keys",
    async (request) => {
      const { workspaceId } = request.params;
      const user = request.user!;
      const personal = request.body?.kind === "personal";
      const role = ctx.requireMember(
        user,
        workspaceId,
        personal ? undefined : ["admin"],
      );
      if (personal && !ctx.settings(workspaceId).personalKeysEnabled) {
        throw forbidden("An admin has to turn on personal keys first");
      }
      const permission = oneOf(
        request.body?.permission,
        ["read", "full"],
        "Permission",
      );
      if (role === "viewer" && permission === "full") {
        throw forbidden("Viewers can only create read-only keys");
      }
      const days = Number(request.body?.expiresInDays ?? 0);
      const key = `${personal ? "uk" : "wk"}-${secretToken()}`;
      const name = text(request.body?.name, "Name", { max: 80 });
      db.run(
        `INSERT INTO api_keys (id, workspace_id, user_id, name, hash, hint,
          permission, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id(),
        workspaceId,
        personal ? user.id : null,
        name,
        sha256(key),
        `${key.slice(0, 6)}…${key.slice(-4)}`,
        permission,
        Date.now(),
        days > 0 ? Date.now() + days * 24 * 3600 * 1000 : null,
      );
      ctx.log(
        workspaceId,
        user.name,
        `created a ${personal ? "personal" : "workspace"} API key`,
        name,
      );
      return { key };
    },
  );

  app.delete<{ Params: { workspaceId: string; keyId: string } }>(
    "/api/workspaces/:workspaceId/keys/:keyId",
    async (request) => {
      const { workspaceId, keyId } = request.params;
      const role = ctx.requireMember(request.user!, workspaceId);
      const key = db.get(
        "SELECT * FROM api_keys WHERE id = ? AND workspace_id = ?",
        keyId,
        workspaceId,
      );
      if (!key || (role !== "admin" && key.user_id !== request.user!.id)) {
        throw notFound("Key");
      }
      db.run("DELETE FROM api_keys WHERE id = ?", keyId);
      ctx.log(workspaceId, request.user!.name, "deleted an API key", key.name);
      return { ok: true };
    },
  );

  app.get<WorkspaceParams>(
    "/api/workspaces/:workspaceId/logs",
    async (request) => {
      ctx.requireMember(request.user!, request.params.workspaceId, ["admin"]);
      return db.all(
        `SELECT id, actor, action, target, created_at FROM logs
          WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 300`,
        request.params.workspaceId,
      );
    },
  );
};
