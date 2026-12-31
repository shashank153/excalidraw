import {
  ask,
  DEFAULT_PROVIDER,
  DIAGRAM_TO_CODE,
  PROVIDERS,
  TEXT_TO_DIAGRAM,
} from "../ai.ts";
import { bad, forbidden, HttpError } from "../util.ts";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AiMessage } from "../ai.ts";
import type { Context } from "../context.ts";
import type { Row } from "../db.ts";

const DEFAULT_DAILY_LIMIT = 100;

export const aiRoutes = (app: FastifyInstance, ctx: Context) => {
  const { db } = ctx;

  app.get("/api/ai/providers", async () =>
    Object.entries(PROVIDERS).map(([id, { label, model }]) => ({
      id,
      label,
      model,
    })),
  );

  /** checks access and counts the request; throws when it isn't allowed */
  const admit = (request: FastifyRequest) => {
    const { workspaceId } = request.params as Row;
    const user = request.user!;
    ctx.requireMember(user, workspaceId, ["admin", "member"]);
    const settings = ctx.settings(workspaceId);
    if (settings.aiEnabled === false) {
      throw forbidden("AI is turned off for this workspace");
    }
    const provider = settings.aiProvider ?? DEFAULT_PROVIDER;
    const model = settings.aiModel || PROVIDERS[provider].model;
    const serverKey =
      !settings.aiKey && provider === "gemini" ? ctx.config.geminiKey : null;
    const key = settings.aiKey ? ctx.unseal(settings.aiKey) : serverKey;
    if (!key) {
      throw bad("An admin has to add an AI key in Workspace settings first");
    }
    if (!model) {
      throw bad("An admin has to pick a model in Workspace settings first");
    }
    const day = new Date().toISOString().slice(0, 10);
    const limit = settings.aiDailyLimit ?? DEFAULT_DAILY_LIMIT;
    const used =
      db.get(
        "SELECT count FROM ai_usage WHERE workspace_id = ? AND user_id = ? AND day = ?",
        workspaceId,
        user.id,
        day,
      )?.count ?? 0;
    // people can make more workspaces, so the server's key is counted apart
    const usedOfServer =
      db.get(
        "SELECT count FROM server_ai_usage WHERE user_id = ? AND day = ?",
        user.id,
        day,
      )?.count ?? 0;
    const left = Math.min(
      limit - used,
      serverKey ? ctx.config.geminiDailyLimit - usedOfServer : Infinity,
    );
    if (left <= 0) {
      throw new HttpError(429, "You've used all your AI requests for today");
    }
    if (serverKey) {
      db.run(
        `INSERT INTO server_ai_usage (user_id, day, count) VALUES (?, ?, 1)
          ON CONFLICT DO UPDATE SET count = count + 1`,
        user.id,
        day,
      );
    }
    db.run(
      `INSERT INTO ai_usage (workspace_id, user_id, day, count) VALUES (?, ?, ?, 1)
        ON CONFLICT DO UPDATE SET count = count + 1`,
      workspaceId,
      user.id,
      day,
    );
    return {
      provider,
      model,
      key,
      limit,
      remaining: left - 1,
    };
  };

  /** streams in the format the editor's `parseSSEStream` reads */
  const stream = async (
    request: FastifyRequest,
    reply: FastifyReply,
    prompt: { system: string; messages: AiMessage[]; image?: string },
  ) => {
    const { limit, remaining, ...target } = admit(request);
    const abort = new AbortController();
    reply.raw.on("close", () => abort.abort());
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "X-Accel-Buffering": "no",
      "X-Ratelimit-Limit": String(limit),
      "X-Ratelimit-Remaining": String(remaining),
    });
    const send = (data: unknown) =>
      reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
    try {
      for await (const delta of ask({
        ...target,
        ...prompt,
        signal: abort.signal,
      })) {
        send({ type: "content", delta });
      }
      send({ type: "done", finishReason: "stop" });
    } catch (error: any) {
      if (!abort.signal.aborted) {
        request.log.error({ err: error }, "AI request failed");
        send({
          type: "error",
          error: {
            message:
              error instanceof HttpError
                ? error.message
                : "The AI request failed. Try again.",
          },
        });
      }
    }
    reply.raw.end();
  };

  /** asks for one word, to see that the key and the model work */
  app.post<{ Params: { workspaceId: string } }>(
    "/api/workspaces/:workspaceId/ai-test",
    async (request) => {
      ctx.requireMember(request.user!, request.params.workspaceId, ["admin"]);
      const { limit, remaining, ...target } = admit(request);
      const signal = AbortSignal.timeout(30_000);
      try {
        const answer = ask({
          ...target,
          system: "Answer with the single word OK.",
          messages: [{ role: "user", content: "Are you there?" }],
          signal,
        });
        const { done } = await answer.next();
        await answer.return(undefined);
        if (!done) {
          return { ok: true, model: target.model };
        }
      } catch (error) {
        if (error instanceof HttpError) {
          throw error;
        }
        throw new HttpError(502, "The AI provider can't be reached");
      }
      throw new HttpError(502, "The AI provider sent an empty answer");
    },
  );

  app.post<{ Body: Row }>(
    "/api/ai/:workspaceId/text-to-diagram",
    async (request, reply) => {
      const messages = (
        Array.isArray(request.body?.messages) ? request.body.messages : []
      )
        .filter(
          (message: Row) =>
            ["user", "assistant"].includes(message?.role) &&
            typeof message.content === "string" &&
            message.content.trim(),
        )
        .map(({ role, content }: Row) => ({ role, content }))
        .slice(-20) as AiMessage[];
      while (messages.length && messages[0].role !== "user") {
        messages.shift();
      }
      if (messages[messages.length - 1]?.role !== "user") {
        throw bad("Describe the diagram first");
      }
      await stream(request, reply, { system: TEXT_TO_DIAGRAM, messages });
    },
  );

  app.post<{ Body: Row }>(
    "/api/ai/:workspaceId/diagram-to-code",
    { bodyLimit: 20 * 1024 * 1024 },
    async (request, reply) => {
      const { image, texts, theme } = request.body ?? {};
      if (typeof image !== "string") {
        throw bad("The wireframe image is missing");
      }
      const content = `Text in the wireframe:\n${String(texts ?? "").slice(
        0,
        20_000,
      )}\n\nTheme: ${theme === "dark" ? "dark" : "light"}`;
      await stream(request, reply, {
        system: DIAGRAM_TO_CODE,
        messages: [{ role: "user", content }],
        image,
      });
    },
  );
};
