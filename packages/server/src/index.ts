import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { getDb, getSetting } from "./db/schema.js";
import { getGatewayKey } from "./security/auth.js";
import { dataDir } from "./paths.js";
import { initRegistryFromDisk } from "./services/catalog-sync.js";
import { startHealthChecker } from "./services/health-checker.js";

initRegistryFromDisk();
getDb();
startHealthChecker();

const host = process.env.FREEFLOW_HOST ?? getSetting("host") ?? "127.0.0.1";
const port = Number(process.env.FREEFLOW_PORT ?? getSetting("port") ?? "8787");

const app = createApp();

serve({ fetch: app.fetch, hostname: host, port }, (info) => {
  console.log(`FreeFlow listening on http://${host}:${info.port}`);
  console.log(`Data dir: ${dataDir()}`);
  if (!process.env.FREEFLOW_DESKTOP) {
    // Never print key material — even truncated — in desktop/child logs.
    getGatewayKey();
    console.log(`Claude Code: ANTHROPIC_BASE_URL=http://${host}:${info.port}`);
    console.log(`             ANTHROPIC_AUTH_TOKEN=<from dashboard / print-key>`);
    console.log(`             CLAUDE_CODE_AUTO_MODE_SERVER=0`);
  }
  console.log(`Dashboard / API: http://${host}:${info.port}/`);
});
