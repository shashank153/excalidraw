import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { newTotpSecret, totpAt } from "../src/util.ts";

import { PASSWORD, rectangle, startServer } from "./helpers.ts";

import type { Session, TestServer } from "./helpers.ts";

describe("access", () => {
  let server: TestServer;
  let admin: Session;
  let member: Session;
  let viewer: Session;
  let outsider: Session;
  let shared: string;

  const collections = async (who: Session, workspaceId = admin.workspaceId) =>
    (await who.call("GET", `/api/workspaces/${workspaceId}`)).body.collections;
  const createScene = async (who: Session, body: object) =>
    (
      await who.call(
        "POST",
        `/api/workspaces/${admin.workspaceId}/scenes`,
        body,
      )
    ).body.id as string;

  before(async () => {
    server = await startServer();
    admin = await server.signUp("Admin");
    member = await server.join(admin, "Member");
    viewer = await server.join(admin, "Viewer", "viewer");
    outsider = await server.signUp("Outsider");
    shared = (await collections(admin)).find((c: any) => !c.private).id;
  });
  after(() => server.stop());

  it("needs a session", async () => {
    for (const url of ["/api/me", "/api/nothing", "/api/notifications"]) {
      const { status } = await server.as("")("GET", url);
      assert.ok([401, 404].includes(status), url);
    }
  });

  it("keeps private scenes from everyone else, admins included", async () => {
    const mine = await createScene(member, {
      name: "Secret plan",
      elements: [rectangle("a")],
    });
    assert.equal((await member.call("GET", `/api/scenes/${mine}`)).status, 200);
    for (const other of [admin, viewer, outsider]) {
      assert.equal(
        (await other.call("GET", `/api/scenes/${mine}`)).status,
        404,
      );
      const thumbnail = `/api/scenes/${mine}/thumbnail`;
      assert.equal((await other.call("GET", thumbnail)).status, 404);
    }
    const found = await admin.call(
      "GET",
      `/api/workspaces/${admin.workspaceId}/scenes?q=Secret`,
    );
    assert.deepEqual(found.body, []);
    const home = await admin.call(
      "GET",
      `/api/workspaces/${admin.workspaceId}/home`,
    );
    assert.ok(!JSON.stringify(home.body).includes("Secret plan"));
    const logs = await admin.call(
      "GET",
      `/api/workspaces/${admin.workspaceId}/logs`,
    );
    assert.ok(!JSON.stringify(logs.body).includes("Secret plan"));
  });

  it("doesn't let one person use another's private collection", async () => {
    const [own] = await collections(member);
    assert.ok(own.private);
    const response = await admin.call(
      "POST",
      `/api/workspaces/${admin.workspaceId}/scenes`,
      { collectionId: own.id },
    );
    assert.equal(response.status, 404);
  });

  it("lets viewers look but not change anything", async () => {
    const scene = await createScene(admin, {
      collectionId: shared,
      name: "Team",
    });
    const seen = await viewer.call("GET", `/api/scenes/${scene}`);
    assert.equal(seen.body.role, "view");
    const attempts: [string, string, object?][] = [
      ["PATCH", `/api/scenes/${scene}`, { name: "x" }],
      ["DELETE", `/api/scenes/${scene}`],
      ["PATCH", `/api/scenes/${scene}/sharing`, { enabled: true }],
      ["POST", `/api/workspaces/${admin.workspaceId}/scenes`, {}],
      [
        "POST",
        `/api/workspaces/${admin.workspaceId}/collections`,
        { name: "x" },
      ],
      ["PATCH", `/api/workspaces/${admin.workspaceId}`, { name: "x" }],
      ["GET", `/api/workspaces/${admin.workspaceId}/logs`],
      [
        "POST",
        `/api/workspaces/${admin.workspaceId}/invites`,
        { role: "admin" },
      ],
    ];
    for (const [method, url, body] of attempts) {
      assert.equal((await viewer.call(method, url, body)).status, 403, url);
    }
  });

  it("keeps outsiders out of the workspace", async () => {
    const scene = await createScene(admin, {
      collectionId: shared,
      name: "Team",
    });
    for (const url of [
      `/api/workspaces/${admin.workspaceId}`,
      `/api/workspaces/${admin.workspaceId}/scenes`,
      `/api/scenes/${scene}`,
      `/api/scenes/${scene}/threads`,
    ]) {
      assert.equal((await outsider.call("GET", url)).status, 404, url);
    }
  });

  it("follows the share link's settings", async () => {
    const scene = await createScene(admin, {
      collectionId: shared,
      name: "Shared",
      elements: [
        rectangle("slide", 1, { customData: { slide: { notes: "psst" } } }),
      ],
    });
    const url = `/api/scenes/${scene}`;
    const sharing = await admin.call("PATCH", `${url}/sharing`, {
      enabled: true,
      role: "view",
    });
    const token = new URL(sharing.body.url).searchParams.get("share")!;
    const guest = (method: string, target: string, body?: object) =>
      server.as("")(method, target, body, { "x-share-token": token });

    const seen = await guest("GET", url);
    assert.equal(seen.body.role, "view");
    assert.equal(seen.body.workspaceId, null);
    assert.ok(!JSON.stringify(seen.body).includes("psst"));
    const image = { dataURL: "data:image/png;base64,AAAA" };
    assert.equal((await guest("PUT", `${url}/files/f1`, image)).status, 403);

    await admin.call("PATCH", `${url}/sharing`, { role: "edit" });
    assert.equal((await guest("PUT", `${url}/files/f1`, image)).status, 200);
    // editing through a link isn't managing
    assert.equal((await guest("DELETE", url)).status, 401);
    assert.equal(
      (
        await outsider.call("DELETE", `${url}?share=${token}`, undefined, {
          "x-share-token": token,
        })
      ).status,
      404,
    );

    const settings = `/api/workspaces/${admin.workspaceId}`;
    await admin.call("PATCH", settings, {
      settings: { sharingDisabled: true },
    });
    assert.equal((await guest("GET", url)).status, 404);
    await admin.call("PATCH", settings, {
      settings: { sharingDisabled: false },
    });
    await admin.call("PATCH", `${url}/sharing`, { enabled: false });
    assert.equal((await guest("GET", url)).status, 404);
  });

  it("stops read-only links when they're turned off", async () => {
    const scene = await createScene(admin, {
      collectionId: shared,
      name: "Published",
      elements: [
        rectangle("slide", 1, { customData: { slide: { notes: "psst" } } }),
      ],
    });
    const url = `/api/scenes/${scene}/links`;
    const { body } = await admin.call("POST", url, { name: "Site" });
    const [link] = body.links;
    const open = `/api/public?link=${link.url.split("/").pop()}`;
    const seen = await server.as("")("GET", open);
    assert.equal(seen.body.name, "Published");
    assert.ok(!JSON.stringify(seen.body).includes("psst"));
    await admin.call("PATCH", `${url}/${link.id}`, { active: false });
    assert.equal((await server.as("")("GET", open)).status, 404);
  });

  it("only takes images, and serves them so they can't run", async () => {
    const scene = await createScene(admin, { collectionId: shared });
    const url = `/api/scenes/${scene}/files`;
    const html = { dataURL: "data:text/html;base64,PGgxPg==" };
    assert.equal((await admin.call("PUT", `${url}/bad`, html)).status, 400);
    const svg = { dataURL: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" };
    await admin.call("PUT", `${url}/good`, svg);
    const { headers, body } = await admin.call("GET", `${url}/good`);
    assert.equal(body, "<svg></svg>");
    assert.match(headers["content-security-policy"], /sandbox/);
    assert.equal(headers["x-content-type-options"], "nosniff");
  });

  it("refuses requests other sites make with someone's cookie", async () => {
    const response = await admin.call(
      "PATCH",
      "/api/me",
      { name: "Hacked" },
      { origin: "https://evil.example" },
    );
    assert.equal(response.status, 403);
  });

  it("keeps at least one admin", async () => {
    const url = `/api/workspaces/${admin.workspaceId}/members/${admin.userId}`;
    assert.equal(
      (await admin.call("PATCH", url, { role: "viewer" })).status,
      400,
    );
    assert.equal((await admin.call("DELETE", url)).status, 400);
  });

  it("ends someone's access when they're removed", async () => {
    const leaver = await server.join(admin, "Leaver");
    const scene = await createScene(admin, { collectionId: shared });
    assert.equal(
      (await leaver.call("GET", `/api/scenes/${scene}`)).status,
      200,
    );
    await admin.call(
      "DELETE",
      `/api/workspaces/${admin.workspaceId}/members/${leaver.userId}`,
    );
    assert.equal(
      (await leaver.call("GET", `/api/scenes/${scene}`)).status,
      404,
    );
  });

  it("only resets passwords of people an admin fully manages", async () => {
    const url = (userId: string) =>
      `/api/workspaces/${admin.workspaceId}/members/${userId}/reset-link`;
    const target = await server.join(admin, "Forgetful");
    const { body } = await admin.call("POST", url(target.userId), {});
    const token = body.url.split("/").pop();
    const reset = { token, password: "a brand new password" };
    const anyone = server.as("");
    assert.equal((await anyone("POST", "/api/auth/reset", reset)).status, 200);
    assert.equal((await target.call("GET", "/api/me")).status, 401);
    assert.equal((await anyone("POST", "/api/auth/reset", reset)).status, 400);

    // `outsider` has a workspace of their own, which the admin isn't in
    const invite = await admin.call(
      "POST",
      `/api/workspaces/${admin.workspaceId}/invites`,
      { role: "member" },
    );
    const inviteToken = invite.body.url.split("/").pop();
    await outsider.call("POST", `/api/invites/${inviteToken}/accept`, {});
    assert.equal(
      (await admin.call("POST", url(outsider.userId), {})).status,
      403,
    );
  });

  it("asks for the second factor, and takes each code once", async () => {
    const careful = await server.join(admin, "Careful");
    const setup = await careful.call("POST", "/api/me/two-factor/setup", {
      password: PASSWORD,
    });
    const step = Math.floor(Date.now() / 30_000);
    const code = (offset: number) => totpAt(setup.body.secret, step + offset);
    const enabled = await careful.call("POST", "/api/me/two-factor/enable", {
      code: code(-1),
    });
    assert.equal(enabled.status, 200);
    const login = (extra: object) =>
      server.as("")("POST", "/api/auth/login", {
        email: "careful@example.com",
        password: PASSWORD,
        ...extra,
      });
    assert.equal((await login({})).body.code, "code");
    assert.equal(
      (await login({ code: totpAt(newTotpSecret(), step) })).status,
      401,
    );
    assert.equal((await login({ code: code(0) })).status, 200);
    assert.equal((await login({ code: code(0) })).status, 401);
  });

  it("limits password guessing", async () => {
    let status = 0;
    for (let i = 0; i < 12; i++) {
      ({ status } = await server.as("")(
        "POST",
        "/api/auth/login",
        { email: "member@example.com", password: "wrong password" },
        { "x-test-ip": `10.1.0.${i}` },
      ));
    }
    assert.equal(status, 429);
  });

  it("is invite-only when set up that way", async () => {
    const closed = await startServer({ signup: "invite" });
    // someone has to be there to invite the others
    await closed.signUp("First");
    await assert.rejects(closed.signUp("Stranger"), /invite/);
    await closed.stop();
  });

  it("restores from and empties the trash", async () => {
    const scene = await createScene(admin, {
      collectionId: shared,
      name: "Oops",
    });
    const url = `/api/scenes/${scene}`;
    await admin.call("DELETE", url);
    assert.equal((await admin.call("GET", url)).status, 404);
    const trash = await admin.call(
      "GET",
      `/api/workspaces/${admin.workspaceId}/scenes?trash=1`,
    );
    assert.deepEqual(
      trash.body.map((row: any) => row.name),
      ["Oops"],
    );
    await admin.call("POST", `${url}/restore`, {});
    assert.equal((await admin.call("GET", url)).status, 200);
    assert.equal(
      (await admin.call("DELETE", `${url}/permanently`)).status,
      400,
    );
    await admin.call("DELETE", url);
    assert.equal(
      (await admin.call("DELETE", `${url}/permanently`)).status,
      200,
    );
    assert.equal((await admin.call("POST", `${url}/restore`, {})).status, 404);
  });
});
