import { Server } from "socket.io";

import { findSessionUser, SESSION_COOKIE } from "./sessions.ts";
import { withoutNotes } from "./routes/scenes.ts";
import { colorFor, secretToken } from "./util.ts";

import type { FastifyInstance } from "fastify";
import type { Socket } from "socket.io";
import type { Context, SceneRole, User } from "./context.ts";
import type { SceneElement } from "./scenes.ts";

type Person = {
  socketId: string;
  id: string | null;
  name: string;
  color: string;
};

type Talk = {
  sceneId: string;
  hostId: string;
  hostKey: string;
  hostName: string;
  remoteCode: string;
  slide: number;
  step: number;
  startedAt: number;
  hands: Set<string>;
  endTimer: NodeJS.Timeout | null;
};

const HOST_GRACE = 30_000;

export const attachRealtime = (app: FastifyInstance, ctx: Context) => {
  const { db, scenes, config } = ctx;

  const io = new Server(app.server, {
    path: "/socket",
    maxHttpBufferSize: 32 * 1024 * 1024,
    // cookies are sent along by any site, so only ours may connect
    allowRequest: (request, callback) => {
      const { origin, host } = request.headers;
      callback(
        null,
        !origin ||
          origin === config.publicUrl ||
          URL.parse(origin)?.host === host,
      );
    },
  });

  const calls = new Map<
    string,
    Map<string, { muted: boolean; sharing: boolean }>
  >();
  const spotlights = new Map<string, string>();
  const talks = new Map<string, Talk>();

  const sessionUser = (socket: Socket): User | null =>
    findSessionUser(
      db,
      app.parseCookie(socket.handshake.headers.cookie ?? "")[SESSION_COOKIE],
    );

  const personOf = (socket: Socket, user: User | null): Person => {
    const guestName = String(socket.handshake.auth.guestName ?? "")
      .trim()
      .slice(0, 60);
    return {
      socketId: socket.id,
      id: user?.id ?? null,
      name: user?.name ?? `${guestName || "Guest"}`,
      color: user?.color ?? colorFor(socket.id),
    };
  };

  const socketsIn = (room: string) =>
    [...(io.sockets.adapter.rooms.get(room) ?? [])].flatMap(
      (socketId) => io.sockets.sockets.get(socketId) ?? [],
    );

  const throttled = new Map<string, NodeJS.Timeout>();
  /** dashboards refetch on this, so bursts are sent as one */
  const workspaceChanged = (workspaceId: string) => {
    if (!throttled.has(workspaceId)) {
      throttled.set(
        workspaceId,
        setTimeout(() => {
          throttled.delete(workspaceId);
          io.to(`workspace:${workspaceId}`).emit("workspace:changed");
        }, 300),
      );
    }
  };

  // --- editing together -----------------------------------------------------

  const joinScene = (socket: Socket) => {
    const { sceneId, shareToken } = socket.handshake.auth;
    const user = sessionUser(socket);
    const access = ctx.accessTo(ctx.findScene(String(sceneId)), {
      user,
      shareToken,
    });
    if (!access) {
      socket.emit("access:lost");
      socket.disconnect(true);
      return;
    }
    const id = access.scene.id as string;
    const room = `scene:${id}`;
    socket.data = {
      kind: "scene",
      sceneId: id,
      shareToken,
      userId: user?.id ?? null,
      role: access.role,
      person: personOf(socket, user),
    };
    const role = (): SceneRole => socket.data.role;

    const presence = () => {
      const call = calls.get(id);
      const people = socketsIn(room).map((peer) => ({
        ...peer.data.person,
        role: peer.data.role,
        call: call?.get(peer.id) ?? null,
      }));
      io.to(room).emit("presence", {
        people,
        spotlight: spotlights.get(id) ?? null,
      });
    };

    void socket.join(room);
    const elements = scenes.all(id);
    socket.emit("init", {
      elements: role() === "edit" ? elements : withoutNotes(elements),
      appState: scenes.appState(id),
      role: role(),
      name: access.scene.name,
    });
    presence();

    socket.on(
      "elements",
      (incoming: unknown, ack?: (reply: unknown) => void) => {
        if (role() !== "edit") {
          ack?.({ newer: [] });
          return;
        }
        const { accepted, newer } = scenes.apply(
          id,
          incoming,
          user?.id ?? null,
        );
        sendElements(id, accepted, socket);
        ack?.({ newer });
      },
    );
    socket.on("appState", (value: unknown) => {
      const next =
        role() === "edit" && scenes.setAppState(id, value, user?.id ?? null);
      if (next) {
        socket.to(room).emit("appState", next);
      }
    });
    socket.on("pointer", (value: unknown) =>
      socket.volatile.to(room).emit("pointer", socket.id, value),
    );
    const unfollow = () => {
      for (const joined of [...socket.rooms]) {
        if (joined.startsWith("follow:")) {
          void socket.leave(joined);
          io.to(joined.slice(7)).emit(
            "followers",
            socketsIn(joined).map((item) => item.id),
          );
        }
      }
    };
    socket.on("disconnecting", unfollow);
    socket.on("follow", (target: string | null) => {
      unfollow();
      const peer = target && io.sockets.sockets.get(target);
      if (peer && peer.data.sceneId === id) {
        void socket.join(`follow:${target}`);
        peer.emit(
          "followers",
          socketsIn(`follow:${target}`).map((item) => item.id),
        );
      }
    });
    socket.on("viewport", (bounds: unknown) =>
      socket.volatile
        .to(`follow:${socket.id}`)
        .emit("viewport", socket.id, bounds),
    );
    socket.on("spotlight", (on: boolean) => {
      if (role() !== "edit") {
        return;
      }
      if (on) {
        spotlights.set(id, socket.id);
      } else if (spotlights.get(id) === socket.id) {
        spotlights.delete(id);
      }
      presence();
    });

    // the media goes directly between browsers; this only introduces them
    socket.on("call:join", () => {
      if (access.via === "share" && !ctx.findScene(id)?.share_calls) {
        return;
      }
      const call = calls.get(id) ?? new Map();
      socket.emit("call:peers", [...call.keys()]);
      call.set(socket.id, { muted: false, sharing: false });
      calls.set(id, call);
      presence();
      workspaceChanged(access.scene.workspace_id);
    });
    const leaveCall = () => {
      const call = calls.get(id);
      if (call?.delete(socket.id)) {
        if (!call.size) {
          calls.delete(id);
        }
        socket.to(room).emit("call:left", socket.id);
        workspaceChanged(access.scene.workspace_id);
      }
    };
    socket.on("call:leave", () => {
      leaveCall();
      presence();
    });
    socket.on("call:state", (state: { muted: boolean; sharing: boolean }) => {
      if (calls.get(id)?.has(socket.id)) {
        calls
          .get(id)!
          .set(socket.id, { muted: !!state?.muted, sharing: !!state?.sharing });
        presence();
      }
    });
    socket.on("call:signal", (to: string, data: unknown) => {
      const call = calls.get(id);
      if (call?.has(socket.id) && call.has(to)) {
        io.to(to).emit("call:signal", socket.id, data);
      }
    });
    socket.on("disconnect", () => {
      leaveCall();
      if (spotlights.get(id) === socket.id) {
        spotlights.delete(id);
      }
      presence();
    });
  };

  const sendElements = (
    sceneId: string,
    elements: SceneElement[],
    from?: Socket,
  ) => {
    if (!elements.length) {
      return;
    }
    for (const peer of socketsIn(`scene:${sceneId}`)) {
      if (peer !== from) {
        peer.emit(
          "elements",
          peer.data.role === "edit" ? elements : withoutNotes(elements),
        );
      }
    }
    io.to(`talk:${sceneId}`).emit("elements", withoutNotes(elements));
  };

  // --- presenting -----------------------------------------------------------

  const publishTalk = (sceneId: string) => {
    const talk = talks.get(sceneId);
    const audience = socketsIn(`talk:${sceneId}`).filter(
      (socket) => socket.data.part === "viewer" && socket.id !== talk?.hostId,
    );
    for (const socket of socketsIn(`talk:${sceneId}`)) {
      const leads =
        !!talk && (socket.id === talk.hostId || socket.data.part === "remote");
      socket.emit("talk", {
        active: !!talk,
        leads,
        slide: talk?.slide ?? 0,
        step: talk?.step ?? 0,
        host: talk?.hostName ?? null,
        startedAt: talk?.startedAt ?? null,
        audience: audience.map((peer) => ({
          ...peer.data.person,
          hand: !!talk?.hands.has(peer.id),
        })),
        ...(leads && { remoteCode: talk.remoteCode, hostKey: talk.hostKey }),
      });
    }
  };

  const endTalk = (sceneId: string) => {
    const talk = talks.get(sceneId);
    if (talk) {
      if (talk.endTimer) {
        clearTimeout(talk.endTimer);
      }
      talks.delete(sceneId);
      io.to(`talk:${sceneId}`).emit("talk:ended");
      publishTalk(sceneId);
    }
  };

  const joinTalk = (socket: Socket) => {
    const { sceneId, shareToken, presentation, remote } = socket.handshake.auth;
    const user = sessionUser(socket);
    let id: string | null = null;
    let canHost = false;
    if (remote) {
      id = remoteScene(String(remote));
    } else if (presentation) {
      const scene = db.get(
        "SELECT id, workspace_id FROM scenes WHERE presentation_token = ? AND deleted_at IS NULL",
        String(presentation),
      );
      id =
        scene && !ctx.settings(scene.workspace_id).sharingDisabled
          ? scene.id
          : null;
    } else {
      const access = ctx.accessTo(ctx.findScene(String(sceneId)), {
        user,
        shareToken,
      });
      id = access?.scene.id ?? null;
      canHost = access?.role === "edit" || access?.via === "member";
    }
    if (!id) {
      socket.emit("access:lost");
      socket.disconnect(true);
      return;
    }
    const talkId = id;
    socket.data = {
      kind: "talk",
      part: remote ? "remote" : "viewer",
      sceneId: talkId,
      shareToken,
      presentation,
      userId: user?.id ?? null,
      person: personOf(socket, user),
    };
    void socket.join(`talk:${talkId}`);

    const leads = () => {
      const talk = talks.get(talkId);
      return talk &&
        (talk.hostId === socket.id || socket.data.part === "remote")
        ? talk
        : null;
    };

    socket.on("talk:start", (options: { hostKey?: string; slide?: number }) => {
      if (!canHost) {
        return;
      }
      const running = talks.get(talkId);
      if (running) {
        // the presenter's page was reloaded or lost its connection
        if (options?.hostKey === running.hostKey) {
          running.hostId = socket.id;
          if (running.endTimer) {
            clearTimeout(running.endTimer);
            running.endTimer = null;
          }
        }
      } else {
        talks.set(talkId, {
          sceneId: talkId,
          hostId: socket.id,
          hostKey: secretToken(),
          hostName: socket.data.person.name,
          remoteCode: secretToken(),
          slide: Math.max(0, Number(options?.slide) || 0),
          step: 0,
          startedAt: Date.now(),
          hands: new Set(),
          endTimer: null,
        });
      }
      publishTalk(talkId);
    });
    socket.on("talk:go", (to: { slide: number; step: number }) => {
      const talk = leads();
      if (talk && Number.isInteger(to?.slide) && Number.isInteger(to?.step)) {
        talk.slide = Math.max(0, to.slide);
        talk.step = Math.max(0, to.step);
        publishTalk(talkId);
      }
    });
    socket.on("talk:pointer", (value: unknown) => {
      if (leads()) {
        socket.volatile.to(`talk:${talkId}`).emit("talk:pointer", value);
      }
    });
    socket.on("talk:react", (emoji: unknown) => {
      if (
        talks.has(talkId) &&
        typeof emoji === "string" &&
        emoji.length <= 16
      ) {
        io.to(`talk:${talkId}`).emit(
          "talk:reaction",
          emoji,
          socket.data.person.name,
        );
      }
    });
    socket.on("talk:hand", (up: boolean) => {
      const hands = talks.get(talkId)?.hands;
      up ? hands?.add(socket.id) : hands?.delete(socket.id);
      publishTalk(talkId);
    });
    socket.on("talk:lower", (socketId: string) => {
      leads()?.hands.delete(socketId);
      publishTalk(talkId);
    });
    socket.on("talk:end", () => {
      if (leads()) {
        endTalk(talkId);
      }
    });
    socket.on("disconnect", () => {
      const talk = talks.get(talkId);
      talk?.hands.delete(socket.id);
      if (talk?.hostId === socket.id) {
        talk.endTimer = setTimeout(() => endTalk(talkId), HOST_GRACE);
        talk.endTimer.unref();
      }
      publishTalk(talkId);
    });
    publishTalk(talkId);
  };

  function remoteScene(code: string) {
    for (const talk of talks.values()) {
      if (talk.remoteCode === code) {
        return talk.sceneId;
      }
    }
    return null;
  }

  // --- dashboards -----------------------------------------------------------

  const joinDashboard = (socket: Socket) => {
    const user = sessionUser(socket);
    const workspaceId = String(socket.handshake.auth.workspaceId);
    if (!user || !ctx.membership(user.id, workspaceId)) {
      socket.disconnect(true);
      return;
    }
    socket.data = { kind: "dashboard", workspaceId, userId: user.id };
    void socket.join([`workspace:${workspaceId}`, `user:${user.id}`]);
  };

  io.on("connection", (socket) => {
    switch (socket.handshake.auth.kind) {
      case "scene":
        return joinScene(socket);
      case "talk":
        return joinTalk(socket);
      case "dashboard":
        return joinDashboard(socket);
      default:
        socket.disconnect(true);
    }
  });

  const recheckAccess = () => {
    for (const socket of io.sockets.sockets.values()) {
      const { kind, sceneId, shareToken, presentation, part } = socket.data;
      const user = sessionUser(socket);
      let allowed = true;
      if (kind === "dashboard") {
        allowed = !!user && !!ctx.membership(user.id, socket.data.workspaceId);
      } else if (kind === "scene" || (part === "viewer" && !presentation)) {
        const access = ctx.accessTo(ctx.findScene(sceneId), {
          user,
          shareToken,
        });
        allowed = !!access && socket.data.userId === (user?.id ?? null);
        if (allowed && kind === "scene" && access!.role !== socket.data.role) {
          socket.data.role = access!.role;
          socket.emit("access:role", access!.role);
        }
      } else if (presentation) {
        const scene = ctx.findScene(sceneId);
        allowed =
          scene?.presentation_token === presentation &&
          !ctx.settings(scene!.workspace_id).sharingDisabled;
      }
      if (!allowed) {
        socket.emit("access:lost");
        socket.disconnect(true);
      }
    }
  };

  Object.assign(ctx.hub, {
    workspaceChanged,
    notify: (userId: string) => io.to(`user:${userId}`).emit("notification"),
    commentsChanged: (sceneId: string) =>
      io.to(`scene:${sceneId}`).emit("comments:changed"),
    sceneElements: (sceneId: string, elements: SceneElement[]) =>
      sendElements(sceneId, elements),
    sceneRenamed: (sceneId: string, name: string) =>
      io.to(`scene:${sceneId}`).emit("scene:renamed", name),
    recheckAccess,
    remoteScene,
    hangouts: () =>
      new Map(
        [...calls].map(([sceneId, call]) => [
          sceneId,
          [...call.keys()].flatMap(
            (socketId) => io.sockets.sockets.get(socketId)?.data.person ?? [],
          ),
        ]),
      ),
  });

  return io;
};
