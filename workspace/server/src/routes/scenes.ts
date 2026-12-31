import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import {
  bad,
  forbidden,
  id,
  notFound,
  oneOf,
  secretToken,
  text,
} from "../util.ts";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Actor, Context } from "../context.ts";
import type { Row } from "../db.ts";
import type { SceneElement } from "../scenes.ts";

export const TRASH_TTL = 30 * 24 * 3600 * 1000;

const IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/svg+xml",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/x-icon",
  "image/avif",
  "image/jfif",
];

type SceneParams = {
  Params: { sceneId: string };
  Body: Row;
  Querystring: Row;
};

export const actorOf = (request: FastifyRequest): Actor => ({
  user: request.user,
  shareToken:
    (request.headers["x-share-token"] as string | undefined) ??
    (request.query as Row)?.share ??
    null,
});

/** presenter notes are for the people who can edit the scene */
export const withoutNotes = (elements: SceneElement[]) =>
  elements.map((element) => {
    if (!element.customData?.slide?.notes) {
      return element;
    }
    const { notes, ...slide } = element.customData.slide;
    return { ...element, customData: { ...element.customData, slide } };
  });

export const deleteBlobs = (ctx: Context, sceneId: string) => {
  for (const file of ctx.db.all(
    "SELECT blob FROM files WHERE scene_id = ?",
    sceneId,
  )) {
    rmSync(file.blob, { force: true });
  }
  rmSync(ctx.blobPath("thumbnail", sceneId), { force: true });
};

const SCENE_COLUMNS = `s.id, s.name, s.collection_id, s.created_at, s.updated_at,
  s.thumbnail_at, s.deleted_at, s.share_token IS NOT NULL AS shared,
  c.name AS collection_name, c.icon AS collection_icon,
  c.owner_id IS NOT NULL AS private,
  COALESCE(u.name, 'former member') AS author,
  EXISTS (SELECT 1 FROM pins p WHERE p.scene_id = s.id AND p.user_id = ?1) AS pinned`;
const SCENE_JOINS = `FROM scenes s
  JOIN collections c ON c.id = s.collection_id
  LEFT JOIN members am ON am.user_id = s.created_by AND am.workspace_id = s.workspace_id
  LEFT JOIN users u ON u.id = am.user_id`;
const VISIBLE =
  "s.workspace_id = ?2 AND (c.owner_id IS NULL OR c.owner_id = ?1)";

export const sceneRoutes = (app: FastifyInstance, ctx: Context) => {
  const { db, scenes, config } = ctx;

  app.get<{ Params: { workspaceId: string }; Querystring: Row }>(
    "/api/workspaces/:workspaceId/scenes",
    async (request) => {
      const { workspaceId } = request.params;
      const user = request.user!;
      ctx.requireMember(user, workspaceId);
      const { collection, q, trash, sort } = request.query;
      const order =
        { created: "s.created_at DESC", name: "s.name COLLATE NOCASE" }[
          String(sort)
        ] ?? "s.updated_at DESC";
      const like = `%${String(q ?? "").replace(/[\\%_]/g, "\\$&")}%`;
      return db.all(
        `SELECT ${SCENE_COLUMNS} ${SCENE_JOINS} WHERE ${VISIBLE}
          AND (s.deleted_at IS NOT NULL) = ?3
          AND (?4 = '' OR s.collection_id = ?4)
          AND (?5 = '%%' OR s.name LIKE ?5 ESCAPE '\\' OR s.search_text LIKE ?5 ESCAPE '\\')
          ORDER BY pinned DESC, (s.name LIKE ?5 ESCAPE '\\') DESC, ${order} LIMIT 500`,
        user.id,
        workspaceId,
        trash ? 1 : 0,
        String(collection ?? ""),
        like,
      );
    },
  );

  app.get<{ Params: { workspaceId: string } }>(
    "/api/workspaces/:workspaceId/home",
    async (request) => {
      const { workspaceId } = request.params;
      const user = request.user!;
      ctx.requireMember(user, workspaceId);
      const list = (where: string, order: string, joins = "") =>
        db.all(
          `SELECT ${SCENE_COLUMNS} ${SCENE_JOINS} ${joins}
            WHERE ${VISIBLE} AND s.deleted_at IS NULL AND ${where}
            ORDER BY ${order} LIMIT 12`,
          user.id,
          workspaceId,
        );
      const calls = ctx.hub.hangouts();
      return {
        hangouts: [...calls].flatMap(([sceneId, people]) => {
          const scene = ctx.findScene(sceneId);
          return scene?.workspace_id === workspaceId &&
            ctx.accessTo(scene, { user })
            ? [{ id: sceneId, name: scene.name, people }]
            : [];
        }),
        modified: list("s.updated_by = ?1", "s.updated_at DESC"),
        visited: list(
          "1",
          "v.at DESC",
          "JOIN visits v ON v.scene_id = s.id AND v.user_id = ?1",
        ),
        team: list("c.owner_id IS NULL", "s.updated_at DESC"),
      };
    },
  );

  app.post<{ Params: { workspaceId: string }; Body: Row }>(
    "/api/workspaces/:workspaceId/scenes",
    { bodyLimit: 64 * 1024 * 1024 },
    async (request) => {
      const { workspaceId } = request.params;
      const user = request.user!;
      ctx.requireMember(user, workspaceId, ["admin", "member"]);
      const body = request.body ?? {};
      const collection = ctx.requireCollection(
        body.collectionId || ctx.privateCollection(workspaceId, user.id),
        user,
        { edit: true },
      );
      if (collection.workspace_id !== workspaceId) {
        throw notFound("Collection");
      }
      const sceneId = ctx.createScene({
        workspaceId,
        collectionId: collection.id,
        name: text(body.name || "Untitled scene", "Scene name"),
        userId: user.id,
        elements: body.elements,
        appState: body.appState,
      });
      ctx.hub.workspaceChanged(workspaceId);
      return { id: sceneId };
    },
  );

  app.get<SceneParams>(
    "/api/scenes/:sceneId",
    { config: { public: true } },
    async (request) => {
      const { scene, role, via } = ctx.requireScene(
        request.params.sceneId,
        actorOf(request),
      );
      if (request.user && via === "member") {
        db.run(
          `INSERT INTO visits (user_id, scene_id, at) VALUES (?, ?, ?)
            ON CONFLICT DO UPDATE SET at = excluded.at`,
          request.user.id,
          scene.id,
          Date.now(),
        );
      }
      const elements = scenes.all(scene.id);
      return {
        id: scene.id,
        name: scene.name,
        workspaceId: via === "member" ? scene.workspace_id : null,
        collectionId: via === "member" ? scene.collection_id : null,
        private: !!scene.owner_id,
        shared: !!scene.share_token,
        calls: via === "member" || !!scene.share_calls,
        role,
        via,
        elements: role === "edit" ? elements : withoutNotes(elements),
        appState: scenes.appState(scene.id),
      };
    },
  );

  app.patch<SceneParams>("/api/scenes/:sceneId", async (request) => {
    const user = request.user!;
    const { scene } = ctx.requireScene(
      request.params.sceneId,
      { user },
      { edit: true, member: true },
    );
    const body = request.body ?? {};
    if (body.name !== undefined) {
      const name = text(body.name, "Scene name");
      db.run("UPDATE scenes SET name = ? WHERE id = ?", name, scene.id);
      ctx.hub.sceneRenamed(scene.id, name);
    }
    if (body.collectionId && body.collectionId !== scene.collection_id) {
      const target = ctx.requireCollection(body.collectionId, user, {
        edit: true,
      });
      if (target.workspace_id !== scene.workspace_id) {
        throw bad("Scenes can only be moved within their workspace");
      }
      if (target.owner_id && scene.created_by !== user.id) {
        throw forbidden(
          "Only the person who created a scene can make it private",
        );
      }
      db.run(
        "UPDATE scenes SET collection_id = ? WHERE id = ?",
        target.id,
        scene.id,
      );
      ctx.hub.recheckAccess();
    }
    ctx.hub.workspaceChanged(scene.workspace_id);
    return { ok: true };
  });

  app.post<SceneParams>("/api/scenes/:sceneId/duplicate", async (request) => {
    const user = request.user!;
    const { scene } = ctx.requireScene(
      request.params.sceneId,
      { user },
      { edit: true, member: true },
    );
    const target = ctx.requireCollection(
      request.body?.collectionId || scene.collection_id,
      user,
      { edit: true },
    );
    if (target.workspace_id !== scene.workspace_id) {
      throw bad("Scenes can only be copied within their workspace");
    }
    const copyId = ctx.createScene({
      workspaceId: scene.workspace_id,
      collectionId: target.id,
      name: `${scene.name.slice(0, 190)} (copy)`,
      userId: user.id,
      elements: scenes.visible(scene.id),
      appState: scenes.appState(scene.id),
    });
    for (const file of db.all(
      "SELECT * FROM files WHERE scene_id = ?",
      scene.id,
    )) {
      const blob = ctx.blobPath("file", copyId, file.id);
      writeFileSync(blob, readFileSync(file.blob));
      db.run(
        "INSERT INTO files (scene_id, id, mime, blob, created_at) VALUES (?, ?, ?, ?, ?)",
        copyId,
        file.id,
        file.mime,
        blob,
        Date.now(),
      );
    }
    const thumbnail = ctx.blobPath("thumbnail", scene.id);
    if (scene.thumbnail_at && existsSync(thumbnail)) {
      writeFileSync(ctx.blobPath("thumbnail", copyId), readFileSync(thumbnail));
      db.run(
        "UPDATE scenes SET thumbnail_at = ? WHERE id = ?",
        Date.now(),
        copyId,
      );
    }
    ctx.hub.workspaceChanged(scene.workspace_id);
    return { id: copyId };
  });

  app.put<SceneParams>("/api/scenes/:sceneId/pin", async (request) => {
    const { scene } = ctx.requireScene(
      request.params.sceneId,
      { user: request.user },
      { member: true },
    );
    db.run(
      request.body?.pinned
        ? "INSERT OR IGNORE INTO pins (user_id, scene_id) VALUES (?, ?)"
        : "DELETE FROM pins WHERE user_id = ? AND scene_id = ?",
      request.user!.id,
      scene.id,
    );
    return { ok: true };
  });

  // --- trash ----------------------------------------------------------------

  app.delete<SceneParams>("/api/scenes/:sceneId", async (request) => {
    const { scene } = ctx.requireScene(
      request.params.sceneId,
      { user: request.user },
      { edit: true, member: true },
    );
    scenes.flush(scene.id);
    db.run(
      "UPDATE scenes SET deleted_at = ? WHERE id = ?",
      Date.now(),
      scene.id,
    );
    ctx.log(
      scene.workspace_id,
      request.user!.name,
      "moved scene to trash",
      scene.owner_id ? "(private scene)" : scene.name,
    );
    ctx.hub.recheckAccess();
    ctx.hub.workspaceChanged(scene.workspace_id);
    return { ok: true };
  });

  const requireTrashed = (request: FastifyRequest<SceneParams>) => {
    const { scene } = ctx.requireScene(
      request.params.sceneId,
      { user: request.user },
      { edit: true, member: true, trashed: true },
    );
    if (!scene.deleted_at) {
      throw bad("This scene isn't in the trash");
    }
    return scene;
  };

  app.post<SceneParams>("/api/scenes/:sceneId/restore", async (request) => {
    const scene = requireTrashed(request);
    db.tx(() => {
      db.run("UPDATE scenes SET deleted_at = NULL WHERE id = ?", scene.id);
      // a scene can't come back into a collection which is gone
      db.run(
        "UPDATE collections SET deleted_at = NULL WHERE id = ?",
        scene.collection_id,
      );
    });
    ctx.hub.workspaceChanged(scene.workspace_id);
    return { ok: true };
  });

  app.delete<SceneParams>(
    "/api/scenes/:sceneId/permanently",
    async (request) => {
      const scene = requireTrashed(request);
      scenes.forget(scene.id);
      deleteBlobs(ctx, scene.id);
      db.run("DELETE FROM scenes WHERE id = ?", scene.id);
      ctx.log(
        scene.workspace_id,
        request.user!.name,
        "deleted scene permanently",
        scene.owner_id ? "(private scene)" : scene.name,
      );
      ctx.hub.workspaceChanged(scene.workspace_id);
      return { ok: true };
    },
  );

  // --- images ---------------------------------------------------------------

  const sendBlob = (reply: FastifyReply, blob: string, mime: string) => {
    if (!existsSync(blob)) {
      throw notFound("File");
    }
    return reply
      .header("Content-Type", mime)
      .header("Cache-Control", "private, max-age=31536000, immutable")
      .header("X-Content-Type-Options", "nosniff")
      .header(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      )
      .send(readFileSync(blob));
  };

  app.put<{ Params: { sceneId: string }; Body: Row }>(
    "/api/scenes/:sceneId/thumbnail",
    { bodyLimit: 2 * 1024 * 1024, config: { public: true } },
    async (request) => {
      const { scene } = ctx.requireScene(
        request.params.sceneId,
        actorOf(request),
        { edit: true },
      );
      const match = /^data:image\/png;base64,([\w+/=]+)$/.exec(
        String(request.body?.dataURL ?? ""),
      );
      if (!match) {
        throw bad("The thumbnail must be a PNG");
      }
      writeFileSync(
        ctx.blobPath("thumbnail", scene.id),
        Buffer.from(match[1], "base64"),
      );
      db.run(
        "UPDATE scenes SET thumbnail_at = ? WHERE id = ?",
        Date.now(),
        scene.id,
      );
      ctx.hub.workspaceChanged(scene.workspace_id);
      return { ok: true };
    },
  );

  app.get<SceneParams>(
    "/api/scenes/:sceneId/thumbnail",
    async (request, reply) => {
      const { scene } = ctx.requireScene(
        request.params.sceneId,
        { user: request.user },
        { member: true, trashed: true },
      );
      return sendBlob(reply, ctx.blobPath("thumbnail", scene.id), "image/png");
    },
  );

  app.put<{ Params: { sceneId: string; fileId: string }; Body: Row }>(
    "/api/scenes/:sceneId/files/:fileId",
    { bodyLimit: 24 * 1024 * 1024, config: { public: true } },
    async (request) => {
      const { sceneId, fileId } = request.params;
      const { scene } = ctx.requireScene(sceneId, actorOf(request), {
        edit: true,
      });
      const match = /^data:([\w/+.-]+);base64,([\w+/=]*)$/.exec(
        String(request.body?.dataURL ?? ""),
      );
      if (!match || !IMAGE_TYPES.includes(match[1])) {
        throw bad("Only images can be added to a scene");
      }
      const blob = ctx.blobPath("file", scene.id, fileId);
      writeFileSync(blob, Buffer.from(match[2], "base64"));
      db.run(
        `INSERT INTO files (scene_id, id, mime, blob, created_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT DO UPDATE SET mime = excluded.mime`,
        scene.id,
        text(fileId, "File id", { max: 100 }),
        match[1],
        blob,
        Date.now(),
      );
      return { ok: true };
    },
  );

  app.get<{
    Params: { sceneId: string; fileId: string };
    Querystring: Row;
  }>(
    "/api/scenes/:sceneId/files/:fileId",
    { config: { public: true } },
    async (request, reply) => {
      const { sceneId, fileId } = request.params;
      const publicly =
        request.query.link || request.query.presentation || request.query.remote
          ? findPublic(request.query)
          : null;
      if (publicly?.id !== sceneId) {
        ctx.requireScene(sceneId, actorOf(request));
      }
      const file = db.get(
        "SELECT mime, blob FROM files WHERE scene_id = ? AND id = ?",
        sceneId,
        fileId,
      );
      if (!file) {
        throw notFound("File");
      }
      return sendBlob(reply, file.blob, file.mime);
    },
  );

  // --- sharing --------------------------------------------------------------

  const linkUrl = (token: string) => `${config.publicUrl}/l/${token}`;

  const sharingOf = (sceneId: string) => {
    const scene = ctx.findScene(sceneId)!;
    return {
      disabled: !!ctx.settings(scene.workspace_id).sharingDisabled,
      enabled: !!scene.share_token,
      url: scene.share_token
        ? `${config.publicUrl}/s/${scene.id}?share=${scene.share_token}`
        : null,
      role: scene.share_role,
      calls: !!scene.share_calls,
      presentation: scene.presentation_token
        ? `${config.publicUrl}/p/${scene.presentation_token}`
        : null,
      links: db
        .all(
          `SELECT id, name, token, active, start_element, theme, created_at
            FROM readonly_links WHERE scene_id = ? ORDER BY created_at DESC`,
          sceneId,
        )
        .map(({ token, ...link }) => ({ ...link, url: linkUrl(token) })),
    };
  };

  const requireSharing = (request: FastifyRequest<SceneParams>) => {
    const access = ctx.requireScene(
      request.params.sceneId,
      { user: request.user },
      { edit: true, member: true },
    );
    if (
      request.method !== "GET" &&
      ctx.settings(access.scene.workspace_id).sharingDisabled
    ) {
      throw forbidden("Sharing is turned off for this workspace");
    }
    return access.scene;
  };

  app.get<SceneParams>("/api/scenes/:sceneId/sharing", async (request) =>
    sharingOf(requireSharing(request).id),
  );

  app.patch<SceneParams>("/api/scenes/:sceneId/sharing", async (request) => {
    const scene = requireSharing(request);
    const body = request.body ?? {};
    const toggled = (on: unknown, token: string | null) =>
      on === undefined ? token : on ? token ?? secretToken() : null;
    db.run(
      `UPDATE scenes SET share_token = ?, share_role = ?, share_calls = ?,
        presentation_token = ? WHERE id = ?`,
      toggled(body.enabled, scene.share_token),
      body.role === undefined
        ? scene.share_role
        : oneOf(body.role, ["edit", "view"], "Access"),
      body.calls === undefined ? scene.share_calls : body.calls ? 1 : 0,
      toggled(body.presentation, scene.presentation_token),
      scene.id,
    );
    if (body.enabled !== undefined || body.presentation !== undefined) {
      ctx.log(
        scene.workspace_id,
        request.user!.name,
        `turned ${body.enabled ?? body.presentation ? "on" : "off"} the ${
          body.enabled === undefined ? "presentation" : "share"
        } link`,
        scene.owner_id ? "(private scene)" : scene.name,
      );
    }
    ctx.hub.recheckAccess();
    ctx.hub.workspaceChanged(scene.workspace_id);
    return sharingOf(scene.id);
  });

  app.post<SceneParams>("/api/scenes/:sceneId/links", async (request) => {
    const scene = requireSharing(request);
    db.run(
      `INSERT INTO readonly_links (id, scene_id, token, name, start_element, theme, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id(),
      scene.id,
      secretToken(),
      text(request.body?.name || "Read-only link", "Name", { max: 80 }),
      request.body?.startElement ?? null,
      oneOf(request.body?.theme ?? "light", ["light", "dark"], "Theme"),
      Date.now(),
    );
    return sharingOf(scene.id);
  });

  app.patch<{ Params: { sceneId: string; linkId: string }; Body: Row }>(
    "/api/scenes/:sceneId/links/:linkId",
    async (request) => {
      const scene = requireSharing(request as any);
      db.run(
        "UPDATE readonly_links SET active = ? WHERE id = ? AND scene_id = ?",
        request.body?.active ? 1 : 0,
        request.params.linkId,
        scene.id,
      );
      return sharingOf(scene.id);
    },
  );

  app.delete<{ Params: { sceneId: string; linkId: string } }>(
    "/api/scenes/:sceneId/links/:linkId",
    async (request) => {
      const scene = requireSharing(request as any);
      db.run(
        "DELETE FROM readonly_links WHERE id = ? AND scene_id = ?",
        request.params.linkId,
        scene.id,
      );
      return sharingOf(scene.id);
    },
  );

  /** the scene behind a read-only or presentation link, while it's on */
  function findPublic(query: Row) {
    if (query.remote) {
      const sceneId = ctx.hub.remoteScene(String(query.remote));
      return sceneId
        ? db.get(
            "SELECT * FROM scenes WHERE id = ? AND deleted_at IS NULL",
            sceneId,
          )
        : null;
    }
    const row = query.link
      ? db.get(
          `SELECT s.*, l.start_element, l.theme FROM readonly_links l
            JOIN scenes s ON s.id = l.scene_id
            WHERE l.token = ? AND l.active = 1 AND s.deleted_at IS NULL`,
          String(query.link),
        )
      : db.get(
          "SELECT * FROM scenes WHERE presentation_token = ? AND deleted_at IS NULL",
          String(query.presentation),
        );
    return row && !ctx.settings(row.workspace_id).sharingDisabled ? row : null;
  }

  app.get<{ Querystring: Row }>(
    "/api/public",
    { config: { public: true } },
    async (request) => {
      const scene = findPublic(request.query);
      if (!scene) {
        throw notFound("Link");
      }
      const elements = scenes.visible(scene.id);
      return {
        id: scene.id,
        name: scene.name,
        // the remote is the presenter's own phone
        elements: request.query.remote ? elements : withoutNotes(elements),
        appState: scenes.appState(scene.id),
        startElement: scene.start_element ?? null,
        theme: scene.theme ?? "light",
      };
    },
  );
};

/** removes what has been in the trash for longer than we promise to keep it */
export const purgeTrash = (ctx: Context) => {
  for (const scene of ctx.db.all(
    "SELECT id FROM scenes WHERE deleted_at < ?",
    Date.now() - TRASH_TTL,
  )) {
    ctx.scenes.forget(scene.id);
    deleteBlobs(ctx, scene.id);
    ctx.db.run("DELETE FROM scenes WHERE id = ?", scene.id);
  }
  const now = Date.now();
  ctx.db.run("DELETE FROM sessions WHERE expires_at < ?", now);
  ctx.db.run("DELETE FROM resets WHERE expires_at < ?", now);
  ctx.db.run("DELETE FROM invites WHERE expires_at < ?", now);
};
