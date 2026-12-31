import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import fastify from "fastify";

import { createContext } from "./context.ts";
import { openDb } from "./db.ts";
import { attachRealtime } from "./realtime.ts";
import { aiRoutes } from "./routes/ai.ts";
import { authRoutes } from "./routes/auth.ts";
import { commentRoutes } from "./routes/comments.ts";
import { publicApiRoutes } from "./routes/publicApi.ts";
import { purgeTrash, sceneRoutes } from "./routes/scenes.ts";
import { workspaceRoutes } from "./routes/workspaces.ts";
import { SceneStore } from "./scenes.ts";
import { findSessionUser, SESSION_COOKIE } from "./sessions.ts";
import { forbidden, HttpError, notFound } from "./util.ts";

import type { Config } from "./config.ts";
import type { User } from "./context.ts";

declare module "fastify" {
  interface FastifyRequest {
    user: User | null;
  }
  interface FastifyContextConfig {
    /** can be called without being signed in */
    public?: boolean;
    /** takes an API key instead of a session */
    key?: boolean;
  }
}

export const buildApp = async (
  config: Config,
  { logger = true }: { logger?: boolean } = {},
) => {
  const db = openDb(config.dataDir);
  const scenes = new SceneStore(db);
  const ctx = createContext(config, db, scenes);
  const app = fastify({
    logger: logger && { level: "warn" },
    trustProxy: config.trustProxy,
    routerOptions: { maxParamLength: 200 },
  });

  await app.register(cookie);
  app.decorateRequest("user", null);

  app.addHook("onRequest", async (request, reply) => {
    const url = request.url.split("?")[0];
    reply.header("Referrer-Policy", "same-origin");
    // only read-only links and presentations are made to be embedded
    if (!/^\/(l|p)\//.test(url)) {
      reply.header("Content-Security-Policy", "frame-ancestors 'self'");
    }

    const { public: isPublic, key } = request.routeOptions.config;
    if (key || !url.startsWith("/api/")) {
      return;
    }
    const { origin, host } = request.headers;
    if (
      !["GET", "HEAD"].includes(request.method) &&
      origin &&
      origin !== config.publicUrl &&
      URL.parse(origin)?.host !== host
    ) {
      throw forbidden("Requests from other sites aren't allowed");
    }
    request.user = findSessionUser(db, request.cookies[SESSION_COOKIE]);
    if (!request.user && !isPublic) {
      throw request.routeOptions.url
        ? new HttpError(401, "Sign in first")
        : notFound();
    }
  });

  app.setErrorHandler((error: any, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 500 && !(error instanceof HttpError)) {
      request.log.error(error);
    }
    const message =
      status < 500 || error instanceof HttpError
        ? error.message
        : "Something went wrong on the server";
    if (request.method === "POST" && request.url.startsWith("/api/ai/")) {
      // the editor's AI dialogs show the body as it is
      return reply.code(status).type("text/plain").send(message);
    }
    return reply.code(status).send({
      error: message,
      code: error instanceof HttpError ? error.code : undefined,
    });
  });

  authRoutes(app, ctx);
  workspaceRoutes(app, ctx);
  sceneRoutes(app, ctx);
  commentRoutes(app, ctx);
  aiRoutes(app, ctx);
  publicApiRoutes(app, ctx);
  app.get("/healthz", async () => ({ ok: !!db.get("SELECT 1") }));

  if (config.staticDir) {
    await app.register(fastifyStatic, { root: config.staticDir });
  }
  app.setNotFoundHandler((request, reply) => {
    const isPage =
      request.method === "GET" &&
      !/^\/(api|mcp|socket|assets|fonts)\b/.test(request.url);
    return config.staticDir && isPage
      ? reply.sendFile("index.html")
      : reply.code(404).send({ error: "Page not found" });
  });

  const io = attachRealtime(app, ctx);
  scenes.onSaved = (sceneId) => {
    const scene = ctx.findScene(sceneId);
    if (scene) {
      ctx.hub.workspaceChanged(scene.workspace_id);
    }
  };

  purgeTrash(ctx);
  const purger = setInterval(() => purgeTrash(ctx), 3600_000);
  purger.unref();

  app.addHook("preClose", async () => {
    clearInterval(purger);
    io.disconnectSockets(true);
    scenes.close();
  });
  app.addHook("onClose", async () => {
    db.close();
  });

  return { app, ctx };
};
