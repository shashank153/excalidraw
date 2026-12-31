import { randomInt } from "node:crypto";

import { fromSkeletons } from "../skeleton.ts";
import {
  bad,
  createLimiter,
  forbidden,
  HttpError,
  id,
  notFound,
  secretToken,
  sha256,
  text,
} from "../util.ts";

import { addComment, createThread, listThreads } from "./comments.ts";

import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Context, User } from "../context.ts";
import type { Row } from "../db.ts";
import type { SceneElement } from "../scenes.ts";

type KeyHolder = {
  workspaceId: string;
  /** null for workspace keys, which can't see private collections */
  user: User | null;
  name: string;
  canWrite: boolean;
};

/** everything the REST API and the MCP tools can do, with access checked */
const createOperations = (ctx: Context, holder: KeyHolder) => {
  const { db, scenes } = ctx;
  const { workspaceId, user } = holder;
  const userId = user?.id ?? "";
  const author = { user, name: holder.name };

  const write = () => {
    if (!holder.canWrite) {
      throw forbidden("This key can only read");
    }
  };

  const requireCollection = (collectionId: string) => {
    const collection = db.get(
      `SELECT * FROM collections WHERE id = ? AND workspace_id = ?
        AND deleted_at IS NULL AND (owner_id IS NULL OR owner_id = ?)`,
      collectionId === "private" && user
        ? ctx.privateCollection(workspaceId, user.id)
        : collectionId,
      workspaceId,
      userId,
    );
    if (!collection) {
      throw notFound("Collection");
    }
    return collection;
  };

  const requireScene = (sceneId: string) => {
    const scene = ctx.findScene(sceneId);
    if (
      !scene ||
      scene.workspace_id !== workspaceId ||
      (scene.owner_id && scene.owner_id !== userId)
    ) {
      throw notFound("Scene");
    }
    return scene;
  };

  const summary = (row: Row) => ({
    id: row.id,
    name: row.name,
    collectionId: row.collection_id,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    url: `${ctx.config.publicUrl}/s/${row.id}`,
  });

  const save = (sceneId: string, elements: SceneElement[]) => {
    const { accepted } = scenes.apply(sceneId, elements, user?.id ?? null);
    ctx.hub.sceneElements(sceneId, accepted);
    return accepted;
  };

  const tombstone = (element: SceneElement): SceneElement => ({
    ...element,
    isDeleted: true,
    version: element.version + 1,
    versionNonce: randomInt(2 ** 31),
    updated: Date.now(),
  });

  /** takes full Excalidraw elements as well as the short form */
  const merge = (sceneId: string, input: unknown) => {
    if (!Array.isArray(input)) {
      throw bad("elements must be a list");
    }
    const current = scenes.all(sceneId);
    const byId = new Map(current.map((element) => [element.id, element]));
    const isFull = (element: any) => Number.isFinite(element?.version);
    const full = input.filter(isFull).map((element) => ({
      ...element,
      isDeleted: !!element.isDeleted,
      versionNonce: randomInt(2 ** 31),
      // what's sent replaces what's there, whichever version it came from
      version: Math.max(
        element.version,
        (byId.get(element.id)?.version ?? 0) + 1,
      ),
    }));
    const short = input.filter((element) => !isFull(element));
    const next = [
      ...full,
      ...(short.length ? fromSkeletons(short, current) : []),
    ];
    const placed = scenes.appendIndices(
      sceneId,
      next.filter((element) => !element.index),
    );
    return save(sceneId, [
      ...next.filter((element) => element.index),
      ...placed,
    ]);
  };

  return {
    workspace: () =>
      db.get("SELECT id, name FROM workspaces WHERE id = ?", workspaceId),

    users: () =>
      db.all(
        `SELECT u.id, u.name, u.email, m.role FROM members m
          JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?`,
        workspaceId,
      ),

    collections: () =>
      db
        .all(
          `SELECT id, name, icon, owner_id FROM collections WHERE workspace_id = ?
            AND deleted_at IS NULL AND (owner_id IS NULL OR owner_id = ?)
            ORDER BY owner_id IS NULL, position`,
          workspaceId,
          userId,
        )
        .map(({ owner_id, ...collection }) => ({
          ...collection,
          private: !!owner_id,
        })),

    createCollection: (input: Row) => {
      write();
      const collectionId = id();
      db.run(
        `INSERT INTO collections (id, workspace_id, name, icon, position, created_at)
          VALUES (?, ?, ?, ?, ?, ?)`,
        collectionId,
        workspaceId,
        text(input.name, "Name", { max: 80 }),
        text(input.icon ?? "", "Icon", { min: 0, max: 16 }),
        Date.now(),
        Date.now(),
      );
      ctx.hub.workspaceChanged(workspaceId);
      return { id: collectionId };
    },

    scenes: (query: Row) => {
      const collectionId = query.collectionId
        ? requireCollection(String(query.collectionId)).id
        : "";
      const like = `%${String(query.query ?? "").replace(/[\\%_]/g, "\\$&")}%`;
      return db
        .all(
          `SELECT s.* FROM scenes s JOIN collections c ON c.id = s.collection_id
            WHERE s.workspace_id = ?1 AND s.deleted_at IS NULL
              AND (c.owner_id IS NULL OR c.owner_id = ?2)
              AND (?3 = '' OR s.collection_id = ?3)
              AND (s.name LIKE ?4 ESCAPE '\\' OR s.search_text LIKE ?4 ESCAPE '\\')
            ORDER BY s.updated_at DESC LIMIT 200`,
          workspaceId,
          userId,
          collectionId,
          like,
        )
        .map(summary);
    },

    scene: (sceneId: string) => summary(requireScene(sceneId)),

    createScene: (input: Row) => {
      write();
      const collectionId = input.collectionId
        ? requireCollection(String(input.collectionId)).id
        : user
        ? ctx.privateCollection(workspaceId, user.id)
        : db.get(
            `SELECT id FROM collections WHERE workspace_id = ? AND owner_id IS NULL
              AND deleted_at IS NULL ORDER BY position LIMIT 1`,
            workspaceId,
          )?.id;
      if (!collectionId) {
        throw bad("Create a collection first");
      }
      const sceneId = ctx.createScene({
        workspaceId,
        collectionId,
        name: text(input.name || "Untitled scene", "Scene name"),
        userId: user?.id ?? null,
      });
      if (input.elements) {
        try {
          merge(sceneId, input.elements);
        } catch (error) {
          // a drawing that can't be made shouldn't leave an empty scene
          scenes.forget(sceneId);
          db.run("DELETE FROM scenes WHERE id = ?", sceneId);
          throw error;
        }
      }
      ctx.hub.workspaceChanged(workspaceId);
      return summary(requireScene(sceneId));
    },

    updateScene: (sceneId: string, input: Row) => {
      write();
      const scene = requireScene(sceneId);
      if (input.name !== undefined) {
        const name = text(input.name, "Scene name");
        db.run("UPDATE scenes SET name = ? WHERE id = ?", name, sceneId);
        ctx.hub.sceneRenamed(sceneId, name);
      }
      if (input.collectionId) {
        const target = requireCollection(String(input.collectionId));
        if (target.owner_id && scene.created_by !== userId) {
          throw forbidden("Only a scene's creator can make it private");
        }
        db.run(
          "UPDATE scenes SET collection_id = ? WHERE id = ?",
          target.id,
          sceneId,
        );
        ctx.hub.recheckAccess();
      }
      ctx.hub.workspaceChanged(workspaceId);
      return summary(requireScene(sceneId));
    },

    deleteScene: (sceneId: string) => {
      write();
      requireScene(sceneId);
      scenes.flush(sceneId);
      db.run(
        "UPDATE scenes SET deleted_at = ? WHERE id = ?",
        Date.now(),
        sceneId,
      );
      ctx.log(workspaceId, holder.name, "moved scene to trash (API)", sceneId);
      ctx.hub.recheckAccess();
      ctx.hub.workspaceChanged(workspaceId);
      return { ok: true };
    },

    content: (sceneId: string) => {
      requireScene(sceneId);
      return {
        type: "excalidraw",
        version: 2,
        elements: scenes.visible(sceneId),
        appState: scenes.appState(sceneId),
      };
    },

    addElements: (sceneId: string, input: unknown) => {
      write();
      requireScene(sceneId);
      return { elementIds: merge(sceneId, input).map((element) => element.id) };
    },

    replaceContent: (sceneId: string, input: Row) => {
      write();
      requireScene(sceneId);
      if (!Array.isArray(input.elements)) {
        throw bad("elements must be a list");
      }
      const kept = new Set(input.elements.map((element: Row) => element?.id));
      const removed = scenes
        .visible(sceneId)
        .filter((element) => !kept.has(element.id));
      const added = input.elements.length ? merge(sceneId, input.elements) : [];
      save(sceneId, removed.map(tombstone));
      return { elementIds: added.map((element) => element.id) };
    },

    deleteElements: (sceneId: string, elementIds: unknown) => {
      write();
      requireScene(sceneId);
      const wanted = new Set(Array.isArray(elementIds) ? elementIds : []);
      const removed = scenes
        .visible(sceneId)
        .filter(
          (element) =>
            wanted.has(element.id) || wanted.has(element.containerId),
        );
      save(sceneId, removed.map(tombstone));
      return { deleted: removed.length };
    },

    comments: (sceneId: string) => {
      requireScene(sceneId);
      return listThreads(ctx, sceneId);
    },

    addComment: (sceneId: string, input: Row) => {
      write();
      const scene = requireScene(sceneId);
      if (!input.threadId) {
        const anchor = input.elementId
          ? scenes
              .visible(sceneId)
              .find((element) => element.id === input.elementId)
          : undefined;
        return {
          threadId: createThread(ctx, scene, author, {
            x: anchor ? anchor.width : 0,
            y: 0,
            ...input,
            elementId: anchor?.id,
          }),
        };
      }
      const thread = db.get(
        "SELECT id FROM threads WHERE id = ? AND scene_id = ?",
        String(input.threadId),
        sceneId,
      );
      if (!thread) {
        throw notFound("Thread");
      }
      addComment(
        ctx,
        scene,
        thread.id,
        author,
        text(input.body, "Comment", { max: 5000 }),
      );
      return { threadId: thread.id };
    },

    createReadonlyLink: (sceneId: string, input: Row) => {
      write();
      requireScene(sceneId);
      if (ctx.settings(workspaceId).sharingDisabled) {
        throw forbidden("Sharing is turned off for this workspace");
      }
      const token = secretToken();
      db.run(
        `INSERT INTO readonly_links (id, scene_id, token, name, created_at)
          VALUES (?, ?, ?, ?, ?)`,
        id(),
        sceneId,
        token,
        text(input.name || "API link", "Name", { max: 80 }),
        Date.now(),
      );
      const url = `${ctx.config.publicUrl}/l/${token}`;
      return {
        url,
        embedHtml: `<iframe src="${url}?embed=1" width="800" height="600" style="border:0"></iframe>`,
      };
    },
  };
};

type Operations = ReturnType<typeof createOperations>;

const ELEMENTS_SCHEMA = {
  type: "array",
  description:
    "Shapes to draw. Give shapes an id to connect arrows to them. Leave 80+ px between shapes. To make slides, add frames of 960x540 and set frameId on what's inside.",
  items: {
    type: "object",
    properties: {
      id: { type: "string", description: "Your own name for the element" },
      type: {
        type: "string",
        enum: [
          "rectangle",
          "ellipse",
          "diamond",
          "text",
          "arrow",
          "line",
          "frame",
        ],
      },
      x: { type: "number" },
      y: { type: "number" },
      width: { type: "number" },
      height: { type: "number" },
      text: {
        type: "string",
        description:
          "The text itself, a shape's or arrow's label, or a frame's name",
      },
      fontSize: { type: "number" },
      strokeColor: { type: "string", description: "e.g. #1e1e1e" },
      backgroundColor: { type: "string", description: "e.g. #a5d8ff" },
      start: {
        type: "string",
        description: "Arrows: id of the shape it leaves",
      },
      end: {
        type: "string",
        description: "Arrows: id of the shape it points to",
      },
      points: {
        type: "array",
        items: { type: "array", items: { type: "number" } },
        description: "Lines without start/end: points relative to x, y",
      },
      frameId: { type: "string" },
    },
    required: ["type"],
  },
};

const object = (properties: Row, required: string[] = []) => ({
  type: "object",
  properties,
  required,
});
const string = (description: string) => ({ type: "string", description });
const SCENE_ID = string("The scene's id");

const TOOLS: {
  name: string;
  description: string;
  inputSchema: Row;
  run: (operations: Operations, input: any) => unknown;
}[] = [
  {
    name: "list_collections",
    description: "Lists the collections scenes are organized in.",
    inputSchema: object({}),
    run: (operations) => operations.collections(),
  },
  {
    name: "search_scenes",
    description:
      "Finds scenes by name or by the text drawn in them, newest first. Without a query it lists recent scenes.",
    inputSchema: object({
      query: string("What to look for"),
      collectionId: string("Only look in this collection"),
    }),
    run: (operations, input) => operations.scenes(input),
  },
  {
    name: "read_scene",
    description: "Reads what's drawn in a scene.",
    inputSchema: object({ sceneId: SCENE_ID }, ["sceneId"]),
    run: (operations, { sceneId }) => ({
      ...operations.scene(sceneId),
      elements: operations.content(sceneId).elements.map((element) => ({
        id: element.id,
        type: element.type,
        x: Math.round(element.x),
        y: Math.round(element.y),
        width: Math.round(element.width),
        height: Math.round(element.height),
        text: element.originalText ?? element.name ?? undefined,
        containerId: element.containerId ?? undefined,
        frameId: element.frameId ?? undefined,
        start: element.startBinding?.elementId,
        end: element.endBinding?.elementId,
      })),
    }),
  },
  {
    name: "create_scene",
    description:
      "Creates a scene, optionally with a drawing in it. Returns its link.",
    inputSchema: object(
      {
        name: string("The scene's name"),
        collectionId: string("Where to put it"),
        elements: ELEMENTS_SCHEMA,
      },
      ["name"],
    ),
    run: (operations, input) => operations.createScene(input),
  },
  {
    name: "draw",
    description:
      "Adds shapes to a scene. People who have it open see them appear.",
    inputSchema: object({ sceneId: SCENE_ID, elements: ELEMENTS_SCHEMA }, [
      "sceneId",
      "elements",
    ]),
    run: (operations, { sceneId, elements }) =>
      operations.addElements(sceneId, elements),
  },
  {
    name: "erase",
    description: "Deletes elements from a scene.",
    inputSchema: object(
      {
        sceneId: SCENE_ID,
        elementIds: { type: "array", items: { type: "string" } },
      },
      ["sceneId", "elementIds"],
    ),
    run: (operations, { sceneId, elementIds }) =>
      operations.deleteElements(sceneId, elementIds),
  },
  {
    name: "list_comments",
    description: "Reads a scene's comment threads.",
    inputSchema: object({ sceneId: SCENE_ID }, ["sceneId"]),
    run: (operations, { sceneId }) => operations.comments(sceneId),
  },
  {
    name: "comment",
    description: "Starts a comment thread, or replies when threadId is given.",
    inputSchema: object(
      {
        sceneId: SCENE_ID,
        body: string("What to say"),
        elementId: string("The element the comment is about"),
        threadId: string("The thread to reply to"),
      },
      ["sceneId", "body"],
    ),
    run: (operations, { sceneId, ...input }) =>
      operations.addComment(sceneId, input),
  },
];

export const publicApiRoutes = (app: FastifyInstance, ctx: Context) => {
  const { db } = ctx;
  const failures = createLimiter(30, 60_000);
  const requests = createLimiter(300, 60_000);
  const options = {
    config: { public: true, key: true },
    bodyLimit: 32 * 1024 * 1024,
  };

  const operationsFor = (request: FastifyRequest): Operations => {
    const token = /^Bearer (.+)$/.exec(
      request.headers.authorization ?? "",
    )?.[1];
    const key = token
      ? db.get(
          "SELECT * FROM api_keys WHERE hash = ? AND (expires_at IS NULL OR expires_at > ?)",
          sha256(token),
          Date.now(),
        )
      : undefined;
    if (!key) {
      failures(request.ip);
      throw new HttpError(401, "Missing, wrong or expired API key");
    }
    requests(key.id);
    let user: User | null = null;
    let canWrite = key.permission === "full";
    if (key.user_id) {
      const role = ctx.membership(key.user_id, key.workspace_id);
      if (!role || !ctx.settings(key.workspace_id).personalKeysEnabled) {
        throw new HttpError(401, "This key no longer works");
      }
      canWrite &&= role !== "viewer";
      const row = db.get("SELECT * FROM users WHERE id = ?", key.user_id)!;
      user = {
        id: row.id,
        name: row.name,
        email: row.email,
        color: row.color,
        preferences: {},
        totpEnabled: false,
      };
    }
    db.run(
      "UPDATE api_keys SET last_used_at = ? WHERE id = ?",
      Date.now(),
      key.id,
    );
    return createOperations(ctx, {
      workspaceId: key.workspace_id,
      user,
      name: user?.name ?? "Workspace API",
      canWrite,
    });
  };

  const route = (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    run: (
      operations: Operations,
      sceneId: string,
      input: Row,
      params: Row,
    ) => unknown,
  ) =>
    app.route({
      method,
      url: `/api/v1${url}`,
      ...options,
      handler: async (request) => {
        const params = request.params as Row;
        const input = method === "GET" ? request.query : request.body;
        return run(
          operationsFor(request),
          params.sceneId,
          (input as Row) ?? {},
          params,
        );
      },
    });

  route("GET", "/workspace", (o) => o.workspace());
  route("GET", "/users", (o) => o.users());
  route("GET", "/collections", (o) => o.collections());
  route("POST", "/collections", (o, _, input) => o.createCollection(input));
  route("GET", "/scenes", (o, _, input) => o.scenes(input));
  route("POST", "/scenes", (o, _, input) => o.createScene(input));
  route("GET", "/scenes/:sceneId", (o, scene) => o.scene(scene));
  route("PATCH", "/scenes/:sceneId", (o, scene, input) =>
    o.updateScene(scene, input),
  );
  route("DELETE", "/scenes/:sceneId", (o, scene) => o.deleteScene(scene));
  route("GET", "/scenes/:sceneId/content", (o, scene) => o.content(scene));
  route("PUT", "/scenes/:sceneId/content", (o, scene, input) =>
    o.replaceContent(scene, input),
  );
  route("PATCH", "/scenes/:sceneId/content", (o, scene, input) =>
    o.addElements(scene, input.elements),
  );
  route("GET", "/scenes/:sceneId/comments", (o, scene) => o.comments(scene));
  route("POST", "/scenes/:sceneId/comments", (o, scene, input) =>
    o.addComment(scene, input),
  );
  route("POST", "/scenes/:sceneId/links", (o, scene, input) =>
    o.createReadonlyLink(scene, input),
  );

  // --- MCP (streamable HTTP, without sessions) ------------------------------

  app.get("/mcp", options, async (_, reply) =>
    reply.code(405).header("Allow", "POST").send(),
  );

  app.post<{ Body: Row }>("/mcp", options, async (request, reply) => {
    const operations = operationsFor(request);
    const { id: callId, method, params } = request.body ?? {};
    const answer = (result: unknown) => ({
      jsonrpc: "2.0",
      id: callId,
      result,
    });

    if (callId === undefined) {
      return reply.code(202).send();
    }
    switch (method) {
      case "initialize":
        return answer({
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "team-canvas", version: "0.1.0" },
        });
      case "ping":
        return answer({});
      case "tools/list":
        return answer({
          tools: TOOLS.map(({ run, ...tool }) => tool),
        });
      case "tools/call": {
        const tool = TOOLS.find((candidate) => candidate.name === params?.name);
        if (!tool) {
          break;
        }
        try {
          const result = tool.run(operations, params.arguments ?? {});
          return answer({
            content: [{ type: "text", text: JSON.stringify(result) }],
          });
        } catch (error) {
          if (!(error instanceof HttpError)) {
            throw error;
          }
          return answer({
            content: [{ type: "text", text: error.message }],
            isError: true,
          });
        }
      }
    }
    return {
      jsonrpc: "2.0",
      id: callId,
      error: { code: -32601, message: "Unknown method or tool" },
    };
  });
};
