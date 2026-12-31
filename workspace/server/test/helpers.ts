import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { io } from "socket.io-client";

import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

import type { Config } from "../src/config.ts";

export type Session = {
  cookie: string;
  userId: string;
  workspaceId: string;
  call: (
    method: string,
    url: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => Promise<{ status: number; body: any; headers: any }>;
};

export const PASSWORD = "correct horse battery";

export const startServer = async (overrides: Partial<Config> = {}) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "workspace-test-"));
  const config = {
    ...loadConfig({}, { dataDir }),
    staticDir: null,
    ...overrides,
  };
  const { app, ctx } = await buildApp(config, { logger: false });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const { port } = app.server.address() as { port: number };
  const url = `http://127.0.0.1:${port}`;
  let people = 0;

  const as =
    (cookie: string): Session["call"] =>
    async (method, target, body, headers = {}) => {
      const response = await app.inject({
        method: method as "GET",
        url: target,
        headers: { ...(cookie && { cookie }), ...headers },
        ...(body !== undefined && { payload: body as object }),
        // every person has their own address, so limits don't add up
        remoteAddress: headers["x-test-ip"] ?? `10.0.0.${people % 250}`,
      });
      let parsed: any = response.body;
      try {
        parsed = response.json();
      } catch {}
      return {
        status: response.statusCode,
        body: parsed,
        headers: response.headers,
      };
    };

  const signUp = async (name: string, invite?: string): Promise<Session> => {
    people++;
    const response = await as("")("POST", "/api/auth/signup", {
      name,
      email: `${name.toLowerCase()}@example.com`,
      password: PASSWORD,
      invite,
    });
    if (response.status !== 200) {
      throw new Error(`sign-up failed: ${JSON.stringify(response.body)}`);
    }
    const cookie = String(response.headers["set-cookie"]).split(";")[0];
    const call = as(cookie);
    const me = await call("GET", "/api/me");
    return {
      cookie,
      call,
      userId: me.body.user.id,
      workspaceId: response.body.workspaceId,
    };
  };

  /** adds someone to the workspace of `admin` */
  const join = async (admin: Session, name: string, role = "member") => {
    const { body } = await admin.call(
      "POST",
      `/api/workspaces/${admin.workspaceId}/invites`,
      { role },
    );
    return signUp(name, body.url.split("/").pop());
  };

  const connect = (auth: object, cookie = "", origin?: string) =>
    io(url, {
      path: "/socket",
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
      auth,
      extraHeaders: { ...(cookie && { cookie }), ...(origin && { origin }) },
    });

  const stop = async () => {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  };

  return { app, ctx, url, dataDir, as, signUp, join, connect, stop };
};

export type TestServer = Awaited<ReturnType<typeof startServer>>;

export const nextEvent = (
  socket: any,
  name: string,
  matches = (..._: any[]) => true,
) =>
  new Promise<any>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`no "${name}" event arrived`)),
      3000,
    );
    const listener = (...args: any[]) => {
      if (matches(...args)) {
        clearTimeout(timer);
        socket.off(name, listener);
        resolve(args.length > 1 ? args : args[0]);
      }
    };
    socket.on(name, listener);
  });

export const rectangle = (id: string, version = 1, extra = {}) => ({
  id,
  type: "rectangle",
  x: 0,
  y: 0,
  width: 100,
  height: 50,
  version,
  versionNonce: 1000 - version,
  isDeleted: false,
  updated: Date.now(),
  ...extra,
});
