import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync } from "node:fs";

export function dataDir(): string {
  const override = process.env.FREEFLOW_DATA_DIR;
  const dir = override?.trim()
    ? override
    : join(homedir(), ".freeflow");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function dbPath(): string {
  return join(dataDir(), "freeflow.db");
}

export function masterKeyPath(): string {
  return join(dataDir(), "master.key");
}

export function claudeBackupPath(): string {
  return join(dataDir(), "claude-settings.backup.json");
}
