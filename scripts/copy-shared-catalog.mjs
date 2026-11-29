import { cpSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "packages", "shared", "catalog");
const dest = join(root, "packages", "shared", "dist", "catalog");
if (!existsSync(src)) {
  console.error("Missing catalog at", src);
  process.exit(1);
}
mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
console.log("Copied shared catalog →", dest);
