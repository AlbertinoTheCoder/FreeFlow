/**
 * FreeFlow desktop shell (Electron).
 *
 * Why Electron over Tauri: the gateway is already Node/TypeScript. Electron
 * ships a Node runtime, so we can run the gateway without a Rust sidecar or
 * requiring users to install Node.js. The window loads the same dashboard the
 * gateway serves; closing the window keeps the gateway alive in the tray.
 */
import {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  dialog,
  shell,
  safeStorage,
} from "electron";
import { join, dirname } from "node:path";
import {
  existsSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let gatewayProc: ChildProcess | null = null;
let gatewayOrigin = "http://127.0.0.1:8787";
let quitting = false;

function dataDir(): string {
  const dir = process.env.FREEFLOW_DATA_DIR || join(homedir(), ".freeflow");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveGatewayEntry(): string {
  const candidates = [
    join(process.resourcesPath, "server", "index.js"),
    join(__dirname, "..", "..", "server", "dist", "index.js"),
    join(app.getAppPath(), "..", "server", "dist", "index.js"),
  ];
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) {
    throw new Error(
      "Gateway build missing. Run `npm run build` before launching the desktop app.",
    );
  }
  return hit;
}

/** Prefer Windows DPAPI via Electron safeStorage for the master key envelope. */
function ensureOsBackedMasterKey(): void {
  const dir = dataDir();
  const dpapiPath = join(dir, "master.dpapi");
  const legacyPath = join(dir, "master.key");

  if (!safeStorage.isEncryptionAvailable()) {
    if (!existsSync(legacyPath)) {
      writeFileSync(legacyPath, randomBytes(32).toString("hex"), { flag: "wx" });
    }
    return;
  }

  if (existsSync(dpapiPath)) return;

  let keyHex: string;
  if (existsSync(legacyPath)) {
    keyHex = readFileSync(legacyPath, "utf8").trim();
  } else {
    keyHex = randomBytes(32).toString("hex");
    writeFileSync(legacyPath, keyHex, { flag: "wx" });
  }

  const sealed = safeStorage.encryptString(keyHex);
  writeFileSync(dpapiPath, sealed);
}

/** Minimum seed size for a catalog-aware build (legacy hardcoded list was ~15). */
const MIN_CATALOG_PROVIDERS = 50;

type HealthPayload = {
  ok?: boolean;
  version?: string;
  catalogProviders?: number;
};

async function readHealth(origin: string): Promise<HealthPayload | null> {
  try {
    const res = await fetch(`${origin}/health`);
    if (!res.ok) return null;
    return (await res.json()) as HealthPayload;
  } catch {
    return null;
  }
}

/** Reuse only a live gateway that already exposes the expanded provider catalog. */
function isCatalogAwareGateway(health: HealthPayload | null): boolean {
  return (
    Boolean(health?.ok) &&
    typeof health?.catalogProviders === "number" &&
    health.catalogProviders >= MIN_CATALOG_PROVIDERS
  );
}

async function waitForHealth(origin: string, timeoutMs = 30_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const health = await readHealth(origin);
    if (isCatalogAwareGateway(health)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("Gateway did not become healthy in time.");
}

/** Free localhost port so a stale/old FreeFlow gateway cannot shadow the new build. */
async function freeGatewayPort(port: number): Promise<void> {
  if (process.platform === "win32") {
    try {
      const out = await new Promise<string>((resolve) => {
        const child = spawn("netstat", ["-ano"], { windowsHide: true });
        let buf = "";
        child.stdout?.on("data", (d) => {
          buf += String(d);
        });
        child.on("close", () => resolve(buf));
        child.on("error", () => resolve(""));
      });
      const pids = new Set<number>();
      for (const line of out.split(/\r?\n/)) {
        if (!line.includes(`:${port}`) || !line.includes("LISTENING")) continue;
        const parts = line.trim().split(/\s+/);
        const pid = Number(parts[parts.length - 1]);
        if (pid > 0) pids.add(pid);
      }
      for (const pid of pids) {
        spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
      }
    } catch {
      /* ignore */
    }
  } else {
    try {
      spawn("sh", ["-c", `fuser -k ${port}/tcp 2>/dev/null || true`], {
        stdio: "ignore",
      });
    } catch {
      /* ignore */
    }
  }
  // Give the OS a moment to release the bind.
  await new Promise((r) => setTimeout(r, 400));
}

function startGateway(): ChildProcess {
  ensureOsBackedMasterKey();
  const entry = resolveGatewayEntry();
  const host = "127.0.0.1";
  const port = Number(process.env.FREEFLOW_PORT || "8787");
  gatewayOrigin = `http://${host}:${port}`;

  const repoRoot = join(__dirname, "..", "..", "..");
  const resourcesRoot = process.resourcesPath || dirname(entry);
  const packagedCatalog = join(
    resourcesRoot,
    "node_modules",
    "@freeflow",
    "shared",
    "dist",
    "catalog",
    "providers.json",
  );
  const packagedDashboard = join(resourcesRoot, "dashboard");
  const child = spawn(process.execPath, [entry], {
    cwd: existsSync(join(repoRoot, "package.json")) ? repoRoot : resourcesRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      FREEFLOW_DATA_DIR: dataDir(),
      FREEFLOW_HOST: host,
      FREEFLOW_PORT: String(port),
      FREEFLOW_DESKTOP: "1",
      ...(existsSync(packagedCatalog) ? { FREEFLOW_CATALOG_PATH: packagedCatalog } : {}),
      ...(existsSync(packagedDashboard)
        ? { FREEFLOW_DASHBOARD_DIR: packagedDashboard }
        : {}),
      NODE_PATH: [
        join(resourcesRoot, "node_modules"),
        join(repoRoot, "node_modules"),
        join(dirname(entry), "node_modules"),
        process.env.NODE_PATH || "",
      ]
        .filter(Boolean)
        .join(process.platform === "win32" ? ";" : ":"),
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  child.stdout?.on("data", (buf) => {
    const line = String(buf);
    if (!line.includes("freeflow-") && !line.includes("AUTH_TOKEN")) {
      console.log(`[gateway] ${line.trim()}`);
    }
  });
  child.stderr?.on("data", (buf) => {
    const line = String(buf);
    if (!/api[_-]?key|token|secret|bearer/i.test(line)) {
      console.error(`[gateway] ${line.trim()}`);
    }
  });

  child.on("exit", (code) => {
    gatewayProc = null;
    if (!quitting) {
      dialog.showErrorBox(
        "FreeFlow gateway stopped",
        `The local API gateway exited unexpectedly (code ${code}).`,
      );
    }
  });

  return child;
}

function stopGateway(): void {
  if (!gatewayProc) return;
  const proc = gatewayProc;
  gatewayProc = null;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } else {
      proc.kill("SIGTERM");
    }
  } catch {
    /* ignore */
  }
}

function iconNative(): Electron.NativeImage {
  const candidates = [
    join(__dirname, "..", "build", "icon.png"),
    join(process.resourcesPath || "", "icon.png"),
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) return img;
    }
  }
  return nativeImage.createFromDataURL(
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAPElEQVRYR+3XMQ0AAAgDMO5fNBx8OQEe0gABAgQIECBAgACBzwXs5gECBAgQIECAAAECBN4WoPcECBAg8CsBBrgBBn0X4nQAAAAASUVORK5CYII=",
  );
}

function createTray(): void {
  tray = new Tray(iconNative());
  tray.setToolTip("FreeFlow — local AI gateway");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: "Open FreeFlow",
        click: () => {
          mainWindow?.show();
          mainWindow?.focus();
        },
      },
      { label: `Gateway ${gatewayOrigin}`, enabled: false },
      { type: "separator" },
      {
        label: "Quit FreeFlow",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on("double-click", () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 980,
    minHeight: 660,
    title: "FreeFlow",
    backgroundColor: "#070a0e",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    icon: iconNative(),
  });

  mainWindow.once("ready-to-show", () => mainWindow?.show());

  mainWindow.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      mainWindow?.hide();
    }
  });

  await mainWindow.loadURL(gatewayOrigin);
}

app.whenReady().then(async () => {
  if (!gotLock) return;

  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  try {
    const port = Number(process.env.FREEFLOW_PORT || "8787");
    gatewayOrigin = `http://127.0.0.1:${port}`;

    // Only reuse a leftover gateway if it already exposes the full catalog.
    // Old builds (~15 hardcoded providers) must be replaced, not attached to.
    const existing = await readHealth(gatewayOrigin);
    if (!isCatalogAwareGateway(existing)) {
      if (existing) {
        console.log(
          "[desktop] Replacing stale gateway on port",
          port,
          `(catalogProviders=${String(existing.catalogProviders ?? "missing")})`,
        );
      }
      await freeGatewayPort(port);
      gatewayProc = startGateway();
      await waitForHealth(gatewayOrigin);
    }

    createTray();
    await createWindow();
  } catch (err) {
    stopGateway();
    dialog.showErrorBox(
      "FreeFlow failed to start",
      err instanceof Error ? err.message : String(err),
    );
    quitting = true;
    app.quit();
  }
});

app.on("before-quit", () => {
  quitting = true;
  stopGateway();
});

app.on("window-all-closed", () => {
  if (quitting) app.quit();
});

app.on("web-contents-created", (_e, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
});
