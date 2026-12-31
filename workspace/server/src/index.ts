import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";

// not with Node's --env-file: in watch mode that also watches the file's
// folder, and so restarts whenever the database next to it changes
const envFile = fileURLToPath(new URL("../../.env.local", import.meta.url));
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

const config = loadConfig();
const { app } = await buildApp(config);

await app.listen({ host: config.host, port: config.port });
// eslint-disable-next-line no-console
console.log(
  `Workspace server on http://${config.host}:${config.port} (data in ${config.dataDir})`,
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    // saves whatever was drawn in the last moment
    void app.close().then(() => process.exit(0));
  });
}
