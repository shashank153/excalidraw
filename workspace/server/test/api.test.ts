import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { nextEvent, startServer } from "./helpers.ts";

import type { Session, TestServer } from "./helpers.ts";

describe("API keys and MCP", () => {
  let server: TestServer;
  let admin: Session;
  let fullKey: string;
  let readKey: string;

  const createKey = async (who: Session, body: object) =>
    who.call("POST", `/api/workspaces/${admin.workspaceId}/keys`, {
      name: "Key",
      permission: "full",
      ...body,
    });
  const api = (key: string, method: string, url: string, body?: object) =>
    server.as("")(method, url, body, { authorization: `Bearer ${key}` });
  const tool = async (key: string, name: string, args = {}) => {
    const { body } = await api(key, "POST", "/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
    const [{ text }] = body.result.content;
    return body.result.isError ? { error: text } : JSON.parse(text);
  };

  before(async () => {
    server = await startServer();
    admin = await server.signUp("Admin");
    fullKey = (await createKey(admin, {})).body.key;
    readKey = (await createKey(admin, { permission: "read" })).body.key;
  });
  after(() => server.stop());

  it("refuses wrong keys, and cookies in place of keys", async () => {
    assert.equal((await api("wk-nope", "GET", "/api/v1/scenes")).status, 401);
    assert.equal((await admin.call("GET", "/api/v1/scenes")).status, 401);
  });

  it("keeps workspace keys out of private scenes", async () => {
    const mine = await admin.call(
      "POST",
      `/api/workspaces/${admin.workspaceId}/scenes`,
      { name: "Private" },
    );
    const url = `/api/v1/scenes/${mine.body.id}`;
    assert.equal((await api(fullKey, "GET", url)).status, 404);
    assert.equal((await api(fullKey, "GET", `${url}/content`)).status, 404);
    assert.deepEqual((await api(fullKey, "GET", "/api/v1/scenes")).body, []);
  });

  it("only allows personal keys once an admin turns them on", async () => {
    const personal = { kind: "personal" };
    assert.equal((await createKey(admin, personal)).status, 403);
    const settings = `/api/workspaces/${admin.workspaceId}`;
    const allow = (on: boolean) =>
      admin.call("PATCH", settings, { settings: { personalKeysEnabled: on } });
    await allow(true);
    const { key } = (await createKey(admin, personal)).body;
    const list = await api(key, "GET", "/api/v1/scenes");
    assert.deepEqual(
      list.body.map((scene: any) => scene.name),
      ["Private"],
    );
    await allow(false);
    assert.equal((await api(key, "GET", "/api/v1/scenes")).status, 401);
  });

  it("doesn't write with a read-only key", async () => {
    const created = await api(readKey, "POST", "/api/v1/scenes", { name: "x" });
    assert.equal(created.status, 403);
    assert.match(
      (await tool(readKey, "create_scene", { name: "x" })).error,
      /read/,
    );
  });

  it("draws connected shapes which open editors receive", async () => {
    const scene = await tool(fullKey, "create_scene", {
      name: "Flow",
      elements: [
        { id: "a", type: "rectangle", x: 0, y: 0, text: "Start" },
        { id: "b", type: "ellipse", x: 400, y: 0, text: "End" },
        { type: "arrow", start: "a", end: "b", text: "then" },
      ],
    });
    const { elements } = (
      await api(fullKey, "GET", `/api/v1/scenes/${scene.id}/content`)
    ).body;
    const byId = new Map(elements.map((e: any) => [e.id, e]));
    const arrow = elements.find((e: any) => e.type === "arrow");
    assert.equal(arrow.startBinding.elementId, "a");
    assert.equal(arrow.endBinding.elementId, "b");
    for (const end of ["a", "b"]) {
      assert.ok(
        (byId.get(end) as any).boundElements.some(
          (b: any) => b.id === arrow.id,
        ),
      );
    }
    assert.ok(arrow.x > 200 && arrow.x + arrow.width < 400);
    assert.equal(
      new Set(elements.map((e: any) => e.index)).size,
      elements.length,
    );

    const socket = server.connect(
      { kind: "scene", sceneId: scene.id },
      admin.cookie,
    );
    await nextEvent(socket, "init");
    const received = nextEvent(socket, "elements");
    await tool(fullKey, "draw", {
      sceneId: scene.id,
      elements: [
        { id: "c", type: "diamond", x: 0, y: 300 },
        { type: "arrow", start: "a", end: "c" },
      ],
    });
    // the existing shape changes too, as an arrow is attached to it now
    assert.ok((await received).some((e: any) => e.id === "a"));

    const found = await tool(fullKey, "search_scenes", { query: "then" });
    assert.equal(found.length, 0, "not saved yet");
    server.ctx.scenes.flushAll();
    assert.equal(
      (await tool(fullKey, "search_scenes", { query: "then" })).length,
      1,
    );

    const { deleted } = await tool(fullKey, "erase", {
      sceneId: scene.id,
      elementIds: ["b"],
    });
    assert.equal(deleted, 2, "the shape and its label");
    socket.disconnect();
  });

  it("explains arrows that lead nowhere", async () => {
    const result = await tool(fullKey, "create_scene", {
      name: "Broken",
      elements: [{ type: "arrow", start: "ghost" }],
    });
    assert.match(result.error, /ghost/);
  });

  it("lists its tools", async () => {
    const { body } = await api(readKey, "POST", "/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    assert.ok(body.result.tools.every((t: any) => t.inputSchema && !t.run));
  });

  it("never gives the AI key back", async () => {
    const url = `/api/workspaces/${admin.workspaceId}`;
    await admin.call("PATCH", url, { settings: { aiKey: "sk-very-secret" } });
    const { body } = await admin.call("GET", url);
    assert.equal(body.settings.aiReady, true);
    assert.ok(!JSON.stringify(body).includes("aiKey"));
    const row = server.ctx.db.get("SELECT settings FROM workspaces");
    assert.ok(!JSON.stringify(row).includes("sk-very-secret"));
  });
});
