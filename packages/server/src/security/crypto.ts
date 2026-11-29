import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, chmodSync, unlinkSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { masterKeyPath } from "../paths.js";
import {
  isWindowsDpapiAvailable,
  protectMasterKeyWithDpapi,
  tryLoadMasterKeyFromDpapi,
} from "./dpapi-win.js";

const ALGO = "aes-256-gcm";

function loadOrCreateMasterKey(): Buffer {
  // Prefer Windows DPAPI-backed key when available.
  const fromDpapi = tryLoadMasterKeyFromDpapi();
  if (fromDpapi && fromDpapi.length === 32) return fromDpapi;

  const path = masterKeyPath();
  if (existsSync(path)) {
    const key = Buffer.from(readFileSync(path, "utf8").trim(), "hex");
    if (isWindowsDpapiAvailable()) {
      try {
        protectMasterKeyWithDpapi(key.toString("hex"));
        // Remove plaintext master.key after successful DPAPI protect.
        try {
          unlinkSync(path);
        } catch {
          /* keep if delete fails */
        }
      } catch {
        /* keep file-based key */
      }
    }
    return key;
  }

  const salt = `${hostname()}:${userInfo().username}:freeflow-v1`;
  const random = randomBytes(32);
  const key = scryptSync(Buffer.concat([random, Buffer.from(salt)]), "freeflow-master", 32);
  const hex = key.toString("hex");

  if (isWindowsDpapiAvailable()) {
    try {
      protectMasterKeyWithDpapi(hex);
      return key;
    } catch {
      /* fall through to file */
    }
  }

  writeFileSync(path, hex, { encoding: "utf8", flag: "wx" });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* Windows may ignore chmod */
  }
  return key;
}

let cachedKey: Buffer | null = null;

function masterKey(): Buffer {
  if (!cachedKey) cachedKey = loadOrCreateMasterKey();
  return cachedKey;
}

/** Encrypt a secret for at-rest storage. Never log the plaintext. */
export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, masterKey(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${enc.toString("base64url")}`;
}

export function decryptSecret(payload: string): string {
  const [version, ivB64, tagB64, dataB64] = payload.split(":");
  if (version !== "v1" || !ivB64 || !tagB64 || !dataB64) {
    throw new Error("Invalid encrypted secret format");
  }
  const decipher = createDecipheriv(ALGO, masterKey(), Buffer.from(ivB64, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  const dec = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64url")),
    decipher.final(),
  ]);
  return dec.toString("utf8");
}

export function generateGatewayKey(): string {
  return `freeflow-${randomBytes(24).toString("base64url")}`;
}

export function generateId(prefix = "id"): string {
  return `${prefix}_${randomBytes(12).toString("hex")}`;
}

/** Redact secrets from log strings. */
export function redactSecrets(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [REDACTED]")
    .replace(/x-api-key["\s:=]+[A-Za-z0-9._\-]+/gi, "x-api-key=[REDACTED]")
    .replace(/freeflow-[A-Za-z0-9_\-]+/g, "freeflow-[REDACTED]")
    .replace(/sk-[A-Za-z0-9_\-]+/g, "sk-[REDACTED]")
    .replace(/gsk_[A-Za-z0-9_\-]+/g, "gsk_[REDACTED]")
    .replace(/nvapi-[A-Za-z0-9_\-]+/g, "nvapi-[REDACTED]")
    .replace(/hf_[A-Za-z0-9_\-]+/g, "hf_[REDACTED]");
}

export function secretStorageMode(): "windows-dpapi" | "file-master-key" {
  return tryLoadMasterKeyFromDpapi() ? "windows-dpapi" : "file-master-key";
}
