import { Hono } from "hono";
import { cors } from "hono/cors";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { listProviders } from "@freeflow/shared";
import { messagesRoutes } from "./api/messages.js";
import { chatRoutes } from "./api/chat.js";
import { modelsRoutes } from "./api/models.js";
import { adminRoutes } from "./api/admin.js";
import { getSetting } from "./db/schema.js";

const APP_VERSION = "0.1.0";

export function createApp(): Hono {
  const app = new Hono();

  app.use(
    "*",
    cors({
      origin: (origin) => origin || "*",
      allowHeaders: [
        "Content-Type",
        "Authorization",
        "x-api-key",
        "anthropic-version",
        "anthropic-beta",
        "x-claude-code-session-id",
        "x-session-id",
      ],
      exposeHeaders: ["X-Routed-Via", "retry-after"],
    }),
  );

  // Claude Code connection-warming probe — safe to 204.
  app.on(["HEAD", "GET"], "/api/hello", (c) => c.body(null, 204));

  app.get("/health", (c) =>
    c.json({
      ok: true,
      name: "FreeFlow",
      version: APP_VERSION,
      freeOnly: getSetting("free_only") !== "0",
      // Desktop uses this to refuse reusing a stale pre-catalog gateway (~15 providers).
      catalogProviders: listProviders({ includeRetired: true }).length,
    }),
  );

  app.route("/v1", messagesRoutes);
  app.route("/v1", chatRoutes);
  app.route("/v1", modelsRoutes);
  app.route("/api", adminRoutes);

  const candidates = [
    process.env.FREEFLOW_DASHBOARD_DIR,
    join(process.cwd(), "dashboard"),
    join(process.cwd(), "packages/dashboard/dist"),
    join(process.cwd(), "../dashboard/dist"),
    join(process.cwd(), "dist/dashboard"),
  ].filter((p): p is string => Boolean(p));
  const absoluteStatic = candidates.find((p) => existsSync(join(p, "index.html")));

  if (absoluteStatic) {
    // serve-static root is resolved from cwd; prefer absolute via file:// workaround —
    // use path relative to cwd when possible.
    const relative = absoluteStatic.startsWith(process.cwd())
      ? absoluteStatic.slice(process.cwd().length).replace(/^[\\/]/, "").replace(/\\/g, "/")
      : absoluteStatic;
    app.use("/*", serveStatic({ root: relative || "." }));
    app.get("*", async (c, next) => {
      const index = join(absoluteStatic, "index.html");
      if (existsSync(index)) {
        const { readFileSync } = await import("node:fs");
        return c.html(readFileSync(index, "utf8"));
      }
      return next();
    });
  } else {
    app.get("/", (c) =>
      c.html(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><title>FreeFlow</title>
<style>
  body{font-family:ui-sans-serif,system-ui;background:#0b0f14;color:#e7ecf3;margin:0;padding:48px}
  a{color:#7dd3fc} code{background:#1a2332;padding:2px 6px;border-radius:4px}
</style></head>
<body>
  <h1>FreeFlow</h1>
  <p>Gateway is running. Dashboard build not found yet — API is live.</p>
  <ul>
    <li><code>POST /v1/messages</code> — Anthropic / Claude Code</li>
    <li><code>POST /v1/chat/completions</code> — OpenAI-compatible</li>
    <li><code>GET /api/overview</code> — admin overview</li>
    <li><code>GET /health</code></li>
  </ul>
</body></html>`),
    );
  }

  return app;
}
