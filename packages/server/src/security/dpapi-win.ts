/**
 * Windows DPAPI helpers for protecting the FreeFlow master key.
 * Uses .NET ProtectedData via PowerShell — no admin rights required.
 * Scope: CurrentUser only.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { masterKeyPath } from "../paths.js";
import { join, dirname } from "node:path";

export function dpapiBlobPath(): string {
  return join(dirname(masterKeyPath()), "master.dpapi.b64");
}

function psProtect(plainB64: string): string {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$bytes = [Convert]::FromBase64String('${plainB64}')
$protected = [System.Security.Cryptography.ProtectedData]::Protect(
  $bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Convert]::ToBase64String($protected)
`;
  return execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", windowsHide: true },
  ).trim();
}

function psUnprotect(cipherB64: string): string {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$bytes = [Convert]::FromBase64String('${cipherB64}')
$plain = [System.Security.Cryptography.ProtectedData]::Unprotect(
  $bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Convert]::ToBase64String($plain)
`;
  return execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", windowsHide: true },
  ).trim();
}

export function isWindowsDpapiAvailable(): boolean {
  return process.platform === "win32";
}

/** Migrate or create a DPAPI-protected copy of the master key hex. */
export function protectMasterKeyWithDpapi(keyHex: string): void {
  if (!isWindowsDpapiAvailable()) return;
  const plainB64 = Buffer.from(keyHex, "utf8").toString("base64");
  const sealed = psProtect(plainB64);
  writeFileSync(dpapiBlobPath(), sealed, { encoding: "utf8", flag: "w" });
}

export function tryLoadMasterKeyFromDpapi(): Buffer | null {
  if (!isWindowsDpapiAvailable()) return null;
  const path = dpapiBlobPath();
  if (!existsSync(path)) return null;
  try {
    const sealed = readFileSync(path, "utf8").trim();
    const plainB64 = psUnprotect(sealed);
    const keyHex = Buffer.from(plainB64, "base64").toString("utf8").trim();
    return Buffer.from(keyHex, "hex");
  } catch {
    return null;
  }
}
