import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const label = process.argv[2];
const stamp = "node_modules/.god-package-lock.sha256";
const vite = process.platform === "win32" ? "node_modules/.bin/vite.cmd" : "node_modules/.bin/vite";
const hash = createHash("sha256").update(readFileSync("package-lock.json")).digest("hex");

if (process.env.GOD_FORCE_SETUP !== "1" &&
    existsSync(vite) && existsSync(stamp) && readFileSync(stamp, "utf8") === hash) {
  process.exit(0);
}

console.log(`[GOD] Installing ${label} dependencies`);
rmSync(stamp, { force: true });
// npm is a .cmd shim on Windows. Pass only a fixed command to the shell.
const result = spawnSync("npm ci --include=dev --bin-links --no-audit --no-fund --loglevel=error", {
  shell: true, stdio: "inherit",
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
if (!existsSync(vite)) throw new Error("npm finished without installing the local Vite command");
writeFileSync(stamp, hash);
