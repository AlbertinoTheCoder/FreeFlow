import { Hono } from "hono";
import { authenticateRequest } from "../security/auth.js";
import { getRoutableModels } from "../router/models.js";
import { anthropicModelsResponse } from "./messages.js";

export const modelsRoutes = new Hono();

modelsRoutes.get("/models", (c) => {
  const auth = authenticateRequest(c.req.raw.headers);
  // Anthropic clients sometimes probe models before/with key; still require auth.
  if (!auth.ok) {
    if (c.req.header("anthropic-version")) {
      return c.json(
        { type: "error", error: { type: "authentication_error", message: auth.message } },
        401,
      );
    }
    return c.json({ error: { message: auth.message, type: "invalid_request_error" } }, 401);
  }

  if (c.req.header("anthropic-version")) {
    return c.json(anthropicModelsResponse());
  }

  const models = getRoutableModels();
  return c.json({
    object: "list",
    data: [
      {
        id: "auto",
        object: "model",
        created: 1704067200,
        owned_by: "freeflow",
      },
      ...models.map((m) => ({
        id: m.id,
        object: "model" as const,
        created: 1704067200,
        owned_by: m.providerId,
      })),
    ],
  });
});
