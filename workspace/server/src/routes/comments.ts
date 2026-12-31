import { bad, createLimiter, forbidden, id, notFound, text } from "../util.ts";

import { actorOf } from "./scenes.ts";

import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Context, SceneAccess, User } from "../context.ts";
import type { Row } from "../db.ts";

type Author = { user: User | null; name: string };

/** `@[Name](userId)`, which the comment box writes for a picked person */
const MENTION = /@\[([^\]]+)\]\(([\w-]+)\)/g;

export const listThreads = (ctx: Context, sceneId: string) => {
  const threads = ctx.db.all(
    "SELECT id, element_id, x, y, created_at, resolved_at FROM threads WHERE scene_id = ? ORDER BY created_at",
    sceneId,
  );
  const comments = ctx.db.all(
    `SELECT c.id, c.thread_id, c.user_id, c.author_name, c.body, c.created_at,
      c.edited_at, u.color FROM comments c
      JOIN threads t ON t.id = c.thread_id
      LEFT JOIN users u ON u.id = c.user_id
      WHERE t.scene_id = ? ORDER BY c.created_at`,
    sceneId,
  );
  const reactions = ctx.db.all(
    `SELECT r.comment_id, r.user_id, r.emoji FROM reactions r
      JOIN comments c ON c.id = r.comment_id
      JOIN threads t ON t.id = c.thread_id WHERE t.scene_id = ?`,
    sceneId,
  );
  return threads.map((thread) => ({
    ...thread,
    comments: comments
      .filter((comment) => comment.thread_id === thread.id)
      .map((comment) => ({
        ...comment,
        reactions: reactions
          .filter((reaction) => reaction.comment_id === comment.id)
          .map(({ user_id, emoji }) => ({ user_id, emoji })),
      })),
  }));
};

export const addComment = (
  ctx: Context,
  scene: Row,
  threadId: string,
  author: Author,
  body: string,
) => {
  const { db } = ctx;
  const commentId = id();
  db.run(
    `INSERT INTO comments (id, thread_id, user_id, author_name, body, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`,
    commentId,
    threadId,
    author.user?.id ?? null,
    author.name,
    body,
    Date.now(),
  );

  const mentioned = new Set(
    [...body.matchAll(MENTION)].map((match) => match[2]),
  );
  const participants = new Set(
    db
      .all(
        "SELECT DISTINCT user_id FROM comments WHERE thread_id = ? AND user_id IS NOT NULL",
        threadId,
      )
      .map((row) => row.user_id as string),
  );
  if (scene.created_by) {
    participants.add(scene.created_by);
  }
  for (const userId of new Set([...mentioned, ...participants])) {
    // only people who can open the scene hear about what's said in it
    if (
      userId === author.user?.id ||
      !ctx.membership(userId, scene.workspace_id) ||
      (scene.owner_id && scene.owner_id !== userId)
    ) {
      continue;
    }
    db.run(
      `INSERT INTO notifications (id, user_id, workspace_id, scene_id, thread_id,
        kind, actor_name, excerpt, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id(),
      userId,
      scene.workspace_id,
      scene.id,
      threadId,
      mentioned.has(userId) ? "mention" : "reply",
      author.name,
      body.replace(MENTION, "@$1").slice(0, 200),
      Date.now(),
    );
    ctx.hub.notify(userId);
  }
  ctx.hub.commentsChanged(scene.id);
  return commentId;
};

export const createThread = (
  ctx: Context,
  scene: Row,
  author: Author,
  input: Row,
) => {
  const body = text(input.body, "Comment", { max: 5000 });
  const x = Number(input.x);
  const y = Number(input.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw bad("A comment needs a place on the canvas");
  }
  const threadId = id();
  ctx.db.run(
    "INSERT INTO threads (id, scene_id, element_id, x, y, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    threadId,
    scene.id,
    input.elementId ? String(input.elementId).slice(0, 100) : null,
    x,
    y,
    Date.now(),
  );
  addComment(ctx, scene, threadId, author, body);
  return threadId;
};

export const commentRoutes = (app: FastifyInstance, ctx: Context) => {
  const { db } = ctx;
  const open = { config: { public: true } };
  const guestLimit = createLimiter(60, 10 * 60_000);

  const access = (request: FastifyRequest) =>
    ctx.requireScene((request.params as Row).sceneId, actorOf(request));

  const authorOf = (request: FastifyRequest, { via }: SceneAccess): Author => {
    if (request.user) {
      return { user: request.user, name: request.user.name };
    }
    guestLimit(request.ip);
    const name = text((request.body as Row)?.guestName, "Your name", {
      max: 60,
    });
    return { user: null, name: via === "share" ? `${name} (guest)` : name };
  };

  const requireThread = (request: FastifyRequest) => {
    const { sceneId, threadId } = request.params as Row;
    const thread = db.get(
      "SELECT * FROM threads WHERE id = ? AND scene_id = ?",
      threadId,
      sceneId,
    );
    if (!thread) {
      throw notFound("Comment");
    }
    return thread;
  };

  const base = "/api/scenes/:sceneId/threads";

  app.get(base, open, async (request) =>
    listThreads(ctx, access(request).scene.id),
  );

  app.post(base, open, async (request) => {
    const granted = access(request);
    const threadId = createThread(
      ctx,
      granted.scene,
      authorOf(request, granted),
      (request.body as Row) ?? {},
    );
    return { id: threadId };
  });

  app.post(`${base}/:threadId/comments`, open, async (request) => {
    const granted = access(request);
    const thread = requireThread(request);
    const commentId = addComment(
      ctx,
      granted.scene,
      thread.id,
      authorOf(request, granted),
      text((request.body as Row)?.body, "Comment", { max: 5000 }),
    );
    return { id: commentId };
  });

  app.patch(`${base}/:threadId`, async (request) => {
    const { scene } = access(request);
    const thread = requireThread(request);
    db.run(
      "UPDATE threads SET resolved_at = ? WHERE id = ?",
      (request.body as Row)?.resolved ? Date.now() : null,
      thread.id,
    );
    ctx.hub.commentsChanged(scene.id);
    return { ok: true };
  });

  const requireComment = (request: FastifyRequest) => {
    const thread = requireThread(request);
    const comment = db.get(
      "SELECT * FROM comments WHERE id = ? AND thread_id = ?",
      (request.params as Row).commentId,
      thread.id,
    );
    if (!comment) {
      throw notFound("Comment");
    }
    return comment;
  };

  app.patch(`${base}/:threadId/comments/:commentId`, async (request) => {
    const { scene } = access(request);
    const comment = requireComment(request);
    if (comment.user_id !== request.user!.id) {
      throw forbidden("You can only edit your own comments");
    }
    db.run(
      "UPDATE comments SET body = ?, edited_at = ? WHERE id = ?",
      text((request.body as Row)?.body, "Comment", { max: 5000 }),
      Date.now(),
      comment.id,
    );
    ctx.hub.commentsChanged(scene.id);
    return { ok: true };
  });

  app.delete(`${base}/:threadId/comments/:commentId`, async (request) => {
    const { scene } = access(request);
    const comment = requireComment(request);
    const admin =
      ctx.membership(request.user!.id, scene.workspace_id) === "admin";
    if (comment.user_id !== request.user!.id && !admin) {
      throw forbidden("You can only delete your own comments");
    }
    db.tx(() => {
      db.run("DELETE FROM comments WHERE id = ?", comment.id);
      db.run(
        `DELETE FROM threads WHERE id = ?1
          AND NOT EXISTS (SELECT 1 FROM comments WHERE thread_id = ?1)`,
        comment.thread_id,
      );
    });
    ctx.hub.commentsChanged(scene.id);
    return { ok: true };
  });

  app.post(
    `${base}/:threadId/comments/:commentId/reactions`,
    async (request) => {
      const { scene } = access(request);
      const comment = requireComment(request);
      const emoji = text((request.body as Row)?.emoji, "Emoji", { max: 16 });
      const removed = db.run(
        "DELETE FROM reactions WHERE comment_id = ? AND user_id = ? AND emoji = ?",
        comment.id,
        request.user!.id,
        emoji,
      );
      if (!removed) {
        db.run(
          "INSERT INTO reactions (comment_id, user_id, emoji) VALUES (?, ?, ?)",
          comment.id,
          request.user!.id,
          emoji,
        );
      }
      ctx.hub.commentsChanged(scene.id);
      return { ok: true };
    },
  );
};
