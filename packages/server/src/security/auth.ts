import { getSetting } from "../db/schema.js";
import { decryptSecret } from "./crypto.js";

export function getGatewayKey(): string {
  const enc = getSetting("gateway_key_encrypted");
  if (!enc) throw new Error("Gateway key not initialized");
  return decryptSecret(enc);
}

export function extractApiToken(headers: Headers): string | null {
  const xApiKey = headers.get("x-api-key");
  if (xApiKey?.trim()) return xApiKey.trim();

  const auth = headers.get("authorization");
  if (!auth) return null;
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m?.[1]?.trim() ?? null;
}

export function authenticateRequest(headers: Headers): { ok: true } | { ok: false; message: string } {
  const token = extractApiToken(headers);
  if (!token) {
    return {
      ok: false,
      message: "Missing API key. Send x-api-key or Authorization: Bearer <freeflow-key>.",
    };
  }
  try {
    const expected = getGatewayKey();
    if (token !== expected) {
      return { ok: false, message: "Invalid API key." };
    }
    return { ok: true };
  } catch {
    return { ok: false, message: "Gateway key not configured." };
  }
}
