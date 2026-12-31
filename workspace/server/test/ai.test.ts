import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

import { PROVIDERS } from "../src/ai.ts";
import { loadConfig } from "../src/config.ts";

import { startServer } from "./helpers.ts";

import type { AddressInfo } from "node:net";
import type { Session } from "./helpers.ts";

const KEY = "AQ.test-gemini-key-that-must-stay-secret";
const SERVER_KEY = "AQ.test-key-of-the-whole-server";

describe("AI with Gemini", () => {
  let server: Awaited<ReturnType<typeof startServer>>;
  let admin: Session;
  let member: Session;
  let answer: { status: number; body: string; location?: string };
  let received: { authorization?: string; body: any } | null;
  const realUrl = PROVIDERS.gemini.url;

  const gemini = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      received = {
        authorization: request.headers.authorization,
        body: JSON.parse(body || "null"),
      };
      response.writeHead(answer.status, {
        ...(answer.location && { location: answer.location }),
      });
      response.end(answer.body);
    });
  });

  const chunk = (content: string, finish_reason: string | null = null) =>
    `data: ${JSON.stringify({
      choices: [{ delta: { content }, finish_reason }],
    })}\n\n`;
  const failure = (code: number, message: string) => ({
    status: code,
    body: JSON.stringify([{ error: { code, message } }]),
  });
  const testUrl = () => `/api/workspaces/${admin.workspaceId}/ai-test`;
  const url = (what: string) => `/api/ai/${admin.workspaceId}/${what}`;
  const draw = () =>
    member.call("POST", url("text-to-diagram"), {
      messages: [{ role: "user", content: "A login flow" }],
    });

  before(async () => {
    await new Promise<void>((done) => gemini.listen(0, "127.0.0.1", done));
    const { port } = gemini.address() as AddressInfo;
    PROVIDERS.gemini.url = `http://127.0.0.1:${port}/chat/completions`;
    server = await startServer();
    admin = await server.signUp("Admin");
    const invite = await admin.call(
      "POST",
      `/api/workspaces/${admin.workspaceId}/invites`,
      { role: "member" },
    );
    member = await server.signUp("Member", invite.body.url.split("/").pop());
    // no provider given: Gemini is the default
    await admin.call("PATCH", `/api/workspaces/${admin.workspaceId}`, {
      settings: { aiKey: KEY },
    });
  });
  after(async () => {
    PROVIDERS.gemini.url = realUrl;
    await server.stop();
    gemini.close();
  });
  beforeEach(() => {
    received = null;
    answer = {
      status: 200,
      body: `${chunk("flowchart TD\n")}${chunk(
        "A --> B",
        "stop",
      )}data: [DONE]\n\n`,
    };
  });

  it("streams a diagram, with the key only in the header", async () => {
    const { status, body } = await draw();
    assert.equal(status, 200);
    assert.match(body, /flowchart TD/);
    assert.match(body, /"type":"done"/);
    assert.equal(received?.authorization, `Bearer ${KEY}`);
    assert.equal(received?.body.model, PROVIDERS.gemini.model);
    assert.ok(!JSON.stringify(received?.body).includes(KEY));
    assert.ok(!body.includes(KEY));
  });

  it("never gives the key back, not even to admins", async () => {
    for (const person of [admin, member]) {
      const { body } = await person.call(
        "GET",
        `/api/workspaces/${admin.workspaceId}`,
      );
      assert.equal(body.settings.hasAiKey, true);
      assert.ok(!JSON.stringify(body).includes(KEY));
      assert.equal(body.settings.aiKey, undefined);
    }
  });

  it("keeps the key encrypted on disk, in a private folder", () => {
    const { dataDir } = server;
    for (const name of readdirSync(dataDir)) {
      const file = path.join(dataDir, name);
      if (statSync(file).isFile()) {
        assert.ok(!readFileSync(file).includes(KEY), name);
      }
    }
    assert.equal(statSync(dataDir).mode & 0o077, 0);
  });

  it("lets admins test the key, and nobody else", async () => {
    assert.deepEqual((await admin.call("POST", testUrl(), {})).body, {
      ok: true,
      model: PROVIDERS.gemini.model,
    });
    received = null;
    assert.equal((await member.call("POST", testUrl(), {})).status, 403);
    assert.equal(received, null);

    answer = failure(400, "Please pass a valid API key");
    const { status, body } = await admin.call("POST", testUrl(), {});
    assert.equal(status, 502);
    assert.match(body.error, /key was rejected/);
  });

  it("explains failures without leaking the key", async () => {
    const cases: [typeof answer, RegExp][] = [
      [failure(400, "Please pass a valid API key"), /key was rejected/],
      [failure(403, `Key ${KEY} is blocked`), /key was rejected/],
      [failure(404, "no such model"), /doesn't know/],
      [failure(429, "Quota exceeded"), /reached its limit/],
      [failure(503, "overloaded"), /isn't available/],
      [failure(400, `Bad request from ${KEY}`), /Bad request from \[key\]/],
      [{ status: 200, body: chunk("", "content_filter") }, /declined/],
    ];
    for (const [given, expected] of cases) {
      answer = given;
      const { body } = await draw();
      assert.match(body, expected);
      assert.ok(!body.includes(KEY));
    }
  });

  it("doesn't take the key along on a redirect", async () => {
    answer = { status: 307, body: "", location: PROVIDERS.gemini.url };
    const { body } = await draw();
    assert.match(body, /"type":"error"/);
  });

  it("drops the key when the provider changes", async () => {
    const workspace = `/api/workspaces/${admin.workspaceId}`;
    await admin.call("PATCH", workspace, {
      settings: { aiProvider: "openai", aiModel: "some-model" },
    });
    const { body } = await admin.call("GET", workspace);
    assert.equal(body.settings.hasAiKey, false);
  });

  it("uses the server's key, with one limit for all workspaces", async () => {
    const shared = await startServer({
      geminiKey: SERVER_KEY,
      geminiDailyLimit: 2,
    });
    const person = await shared.signUp("Person");
    const ask = (workspaceId: string) =>
      person.call("POST", `/api/workspaces/${workspaceId}/ai-test`, {});
    const own = `/api/workspaces/${person.workspaceId}`;

    const { body } = await person.call("GET", own);
    assert.equal(body.settings.aiReady, true);
    assert.equal(body.settings.hasAiKey, false);
    assert.ok(!JSON.stringify(body).includes(SERVER_KEY));

    assert.equal((await ask(person.workspaceId)).status, 200);
    assert.equal(received?.authorization, `Bearer ${SERVER_KEY}`);
    const second = await person.call("POST", "/api/workspaces", { name: "B" });
    assert.equal((await ask(second.body.id)).status, 200);
    const third = await person.call("POST", "/api/workspaces", { name: "C" });
    assert.equal((await ask(third.body.id)).status, 429);

    // a workspace's own key goes first, and isn't held up by that limit
    await person.call("PATCH", own, { settings: { aiKey: KEY } });
    assert.equal((await ask(person.workspaceId)).status, 200);
    assert.equal(received?.authorization, `Bearer ${KEY}`);

    // other providers never get it
    received = null;
    await person.call("PATCH", own, {
      settings: { aiProvider: "openai", aiModel: "some-model" },
    });
    assert.equal((await ask(person.workspaceId)).status, 400);
    assert.equal(received, null);
    await shared.stop();
  });
});

describe("secrets of the server", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "workspace-secret-"));
  const file = path.join(dir, "key");
  const load = (env: NodeJS.ProcessEnv) => loadConfig(env, { dataDir: dir });
  before(() => writeFileSync(file, `${SERVER_KEY}\n`, { mode: 0o600 }));
  after(() => rmSync(dir, { recursive: true }));

  it("reads the Gemini key from a file or a variable", () => {
    assert.equal(load({}).geminiKey, null);
    // what compose.yaml mounts when there's no key
    assert.equal(load({ GEMINI_API_KEY_FILE: "/dev/null" }).geminiKey, null);
    assert.equal(load({ GEMINI_API_KEY_FILE: file }).geminiKey, SERVER_KEY);
    const env = { GEMINI_API_KEY: SERVER_KEY };
    assert.equal(load(env).geminiKey, SERVER_KEY);
    assert.deepEqual(env, {});
  });

  it("refuses a file which others can read", () => {
    chmodSync(file, 0o644);
    assert.throws(() => load({ GEMINI_API_KEY_FILE: file }), /chmod 600/);
    chmodSync(file, 0o600);
  });

  it("refuses to share the key with strangers", () => {
    const env = { GEMINI_API_KEY_FILE: file, PUBLIC_URL: "https://a.example" };
    assert.throws(() => load(env), /SIGNUP=invite/);
    assert.equal(load({ ...env, SIGNUP: "invite" }).geminiKey, SERVER_KEY);
  });
});
