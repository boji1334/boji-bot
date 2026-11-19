/** Match the pinned runtime without replacing a binary held open by an existing desktop process. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export function desktopRuntime(root = ROOT) {
  const wanted = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).devDependencies.electron;
  for (const directory of [path.join(root, "node_modules", "electron"), path.join(root, "build", "desktop-tools", "node_modules", "electron")]) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
      const version = fs.readFileSync(path.join(directory, "dist", "version"), "utf8").trim();
      const executable = fs.readFileSync(path.join(directory, "path.txt"), "utf8").trim();
      const file = path.resolve(directory, "dist", executable);
      if (meta.version === wanted && version === wanted && fs.existsSync(file)) return file;
    } catch { /* try the isolated, patched runtime */ }
  }
  throw new Error(`Desktop runtime ${wanted} is not ready. Close the desktop app, then run npm ci to install the pinned runtime.`);
}
