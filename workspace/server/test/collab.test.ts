import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { nextEvent, rectangle, startServer } from "./helpers.ts";

import type { Session, TestServer } from "./helpers.ts";

describe("working together", () => {
  let server: TestServer;
  let admin: Session;
  let member: Session;
  let shared: string;
  let sceneId: string;

  before(async () => {
    server = await startServer();
    admin = await server.signUp("Admin");
    member = await server.join(admin, "Member");
    const { body } = await admin.call(
      "GET",
      `/api/workspaces/${admin.workspaceId}`,
    );
    shared = body.collections.find((c: any) => !c.private).id;
    sceneId = (
      await admin.call("POST", `/api/workspaces/${admin.workspaceId}/scenes`, {
        name: "Board",
        collectionId: shared,
      })
    ).body.id;
  });
  after(() => server.stop());

  const open = async (who: Session, auth = {}) => {
    const socket = server.connect(
      { kind: "scene", sceneId, ...auth },
      who.cookie,
    );
    return { socket, init: await nextEvent(socket, "init") };
  };

  it("passes edits on, merges them, and keeps them", async () => {
    const a = await open(admin);
    const b = await open(member);
    const received = nextEvent(b.socket, "elements");
    await a.socket.emitWithAck("elements", [rectangle("one", 5)]);
    assert.equal((await received)[0].id, "one");

    // an edit based on an old version loses, and the sender is told
    const { newer } = await b.socket.emitWithAck("elements", [
      rectangle("one", 3),
      rectangle("two", 1),
    ]);
    assert.deepEqual(
      newer.map((element: any) => [element.id, element.version]),
      [["one", 5]],
    );
    a.socket.disconnect();
    b.socket.disconnect();
    server.ctx.scenes.flushAll();
    server.ctx.scenes.forget(sceneId);
    const again = await admin.call("GET", `/api/scenes/${sceneId}`);
    assert.deepEqual(
      again.body.elements.map((element: any) => element.id).sort(),
      ["one", "two"],
    );
  });

  it("ignores edits of people who can only view", async () => {
    const viewer = await server.join(admin, "Viewer", "viewer");
    const { socket, init } = await open(viewer);
    assert.equal(init.role, "view");
    await socket.emitWithAck("elements", [rectangle("intruder")]);
    const scene = await admin.call("GET", `/api/scenes/${sceneId}`);
    assert.ok(!JSON.stringify(scene.body).includes("intruder"));
    socket.disconnect();
  });

  it("refuses sockets without access, and from other sites", async () => {
    const stranger = server.connect({ kind: "scene", sceneId });
    await nextEvent(stranger, "access:lost");
    const evil = server.connect(
      { kind: "scene", sceneId },
      admin.cookie,
      "https://evil.example",
    );
    await nextEvent(evil, "connect_error");
  });

  it("disconnects someone the moment they lose access", async () => {
    const leaver = await server.join(admin, "Leaver");
    const { socket } = await open(leaver);
    const lost = nextEvent(socket, "access:lost");
    await admin.call(
      "DELETE",
      `/api/workspaces/${admin.workspaceId}/members/${leaver.userId}`,
    );
    await lost;
  });

  it("introduces people in a call, and only them", async () => {
    const a = await open(admin);
    const b = await open(member);
    const bystander = await open(member);
    a.socket.emit("call:join");
    assert.deepEqual(await nextEvent(a.socket, "call:peers"), []);
    b.socket.emit("call:join");
    assert.deepEqual(await nextEvent(b.socket, "call:peers"), [a.socket.id]);

    const signal = nextEvent(a.socket, "call:signal");
    bystander.socket.emit("call:signal", a.socket.id, "from outside");
    b.socket.emit("call:signal", a.socket.id, "offer");
    assert.deepEqual(await signal, [b.socket.id, "offer"]);

    const home = await member.call(
      "GET",
      `/api/workspaces/${admin.workspaceId}/home`,
    );
    assert.deepEqual(
      home.body.hangouts[0].people.map((person: any) => person.name),
      ["Admin", "Member"],
    );
    const left = nextEvent(a.socket, "call:left");
    b.socket.disconnect();
    await left;
    a.socket.disconnect();
    bystander.socket.disconnect();
  });

  it("notifies people who are mentioned, but not in scenes they can't see", async () => {
    const mention = `@[Member](${member.userId}) have a look`;
    const thread = { body: mention, x: 1, y: 2 };
    await admin.call("POST", `/api/scenes/${sceneId}/threads`, thread);
    const mine = await admin.call(
      "POST",
      `/api/workspaces/${admin.workspaceId}/scenes`,
      { name: "Private" },
    );
    await admin.call("POST", `/api/scenes/${mine.body.id}/threads`, thread);
    const { body } = await member.call("GET", "/api/notifications");
    assert.deepEqual(
      body.map((n: any) => [n.kind, n.scene_name, n.excerpt]),
      [["mention", "Board", "@Member have a look"]],
    );
  });

  it("only lets people edit their own comments", async () => {
    const url = `/api/scenes/${sceneId}/threads`;
    const { id } = (await admin.call("POST", url, { body: "hi", x: 0, y: 0 }))
      .body;
    const [comment] = (await admin.call("GET", url)).body.find(
      (thread: any) => thread.id === id,
    ).comments;
    const target = `${url}/${id}/comments/${comment.id}`;
    const edit = { body: "changed" };
    assert.equal((await member.call("PATCH", target, edit)).status, 403);
    assert.equal((await member.call("DELETE", target)).status, 403);
    assert.equal((await admin.call("PATCH", target, edit)).status, 200);
  });

  it("runs a presentation with an audience and a phone", async () => {
    const { body } = await admin.call(
      "PATCH",
      `/api/scenes/${sceneId}/sharing`,
      {
        presentation: true,
      },
    );
    const presentation = body.presentation.split("/").pop();
    const host = server.connect({ kind: "talk", sceneId }, admin.cookie);
    await nextEvent(host, "talk");
    const guest = server.connect({
      kind: "talk",
      presentation,
      guestName: "Pat",
    });
    await nextEvent(guest, "talk");

    // the audience can't take over
    guest.emit("talk:start", {});
    host.emit("talk:start", { slide: 0 });
    const lead = await nextEvent(host, "talk", (talk) => talk.active);
    assert.ok(lead.leads);
    assert.equal(lead.host, "Admin");
    const seen = await nextEvent(guest, "talk", (talk) => talk.active).catch(
      () => null,
    );
    assert.equal(seen?.remoteCode, undefined);
    guest.emit("talk:go", { slide: 9, step: 0 });

    const phone = server.connect({ kind: "talk", remote: lead.remoteCode });
    await nextEvent(phone, "talk", (talk) => talk.leads);
    const moved = nextEvent(guest, "talk", (talk) => talk.slide > 0);
    phone.emit("talk:go", { slide: 1, step: 0 });
    assert.equal((await moved).slide, 1);

    const raised = nextEvent(host, "talk", (talk) =>
      talk.audience.some((person: any) => person.hand),
    );
    guest.emit("talk:hand", true);
    assert.equal((await raised).audience.at(-1).name, "Pat");

    const ended = nextEvent(guest, "talk:ended");
    host.emit("talk:end");
    await ended;
    for (const socket of [host, guest, phone]) {
      socket.disconnect();
    }
  });
});
