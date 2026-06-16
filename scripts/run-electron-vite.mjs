import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);

if (args.length === 0) {
  console.error("Usage: node scripts/run-electron-vite.mjs <dev|preview|build> [...args]");
  process.exit(1);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const electronViteBin = resolve(root, "node_modules", "electron-vite", "bin", "electron-vite.js");

if (!existsSync(electronViteBin)) {
  console.error("electron-vite is not installed. Run npm install first.");
  process.exit(1);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(process.execPath, [electronViteBin, ...args], {
  cwd: root,
  env,
  stdio: "inherit",
  shell: false
});

child.on("error", (error) => {
  console.error(error.message);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) {
    console.error(`electron-vite exited by signal ${signal}`);
    process.exit(1);
  }

  process.exit(code ?? 0);
});
