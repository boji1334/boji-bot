import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { setImmediate as yieldLoop } from "node:timers/promises";
const pending = new Map<string,Promise<string>>();

/** Electron updates independently of DSH's private-Node addon. Packaged agents use pinned Node. */
export function locateAgentNode(appRoot: string, runtimeDir: string): string | undefined {
  if (!process.versions.electron) return undefined;
  const executable = process.platform === "win32" ? "node.exe" : "node";
  const resources = (process as any).resourcesPath as string | undefined;
  const candidates = [
    process.env.AMB_DSH_NODE,
    path.join(path.dirname(runtimeDir), "node", executable),
    resources ? path.join(resources, "dsh", "node", executable) : undefined,
    path.join(appRoot, "build", "node", process.platform + "-" + process.arch, executable),
  ];
  const selected = candidates.find((file): file is string => !!file && path.isAbsolute(file) && fs.existsSync(file));
  if (!selected) throw new Error("Agent Node runtime is missing. Run node scripts/prepare-node.mjs before starting the desktop app.");
  return selected;
}

function files(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return files(file);
    if (entry.isFile()) return [file];
    throw new Error("Unexpected link in bundled agent runtime: " + file);
  });
}

/** Electron reads the archive; plain Node needs real files. Cache once per exact archive/native build. */
export async function materializeDshRuntime(runtimeDir: string, cacheRoot = process.env.AMB_DSH_CACHE || path.join(os.homedir(), ".cache", "boji1334yd-bot", "dsh")): Promise<string> {
  if (!runtimeDir.endsWith(".asar")) return runtimeDir;
  if (!process.versions.electron) throw new Error("Extract the DSH archive from the Electron host before launching Node.");
  const nativeRoot = path.join(path.dirname(runtimeDir), "node_modules");
  const nativeFiles = fs.existsSync(nativeRoot) ? files(nativeRoot) : [];
  const rawFs: typeof fs = createRequire(import.meta.url)("original-fs");
  const digest = createHash("sha256").update(rawFs.readFileSync(runtimeDir));
  for (const file of nativeFiles) digest.update(path.relative(nativeRoot,file)).update(fs.readFileSync(file));
  const key = process.platform + "-" + process.arch + "-" + digest.digest("hex").slice(0,24);
  const cache = path.resolve(cacheRoot);
  const target = path.join(cache,key);
  const marker = path.join(target,".ready");
  if (fs.existsSync(marker) && fs.existsSync(path.join(target,"node_modules","@deepseek-ai","dsh-sdk-client","lib","index.js"))) return target;
  const running = pending.get(target);
  if (running) return running;
  const prepare = (async () => {
    // Yield during the first extraction so the desktop UI and other bots remain responsive.
    await yieldLoop();
    fs.mkdirSync(cache,{recursive:true,mode:0o700});
    const tmp = fs.mkdtempSync(path.join(cache,key+"-prepare-"));
    let copied = 0;
    try {
      const copy = async (source: string,destination: string) => {
        fs.mkdirSync(path.dirname(destination),{recursive:true});
        fs.copyFileSync(source,destination);
        fs.chmodSync(destination,fs.statSync(source).mode & 0o777);
        if (++copied % 24 === 0) await yieldLoop();
      };
      for (const file of files(runtimeDir)) await copy(file,path.join(tmp,path.relative(runtimeDir,file)));
      for (const file of nativeFiles) await copy(file,path.join(tmp,"node_modules",path.relative(nativeRoot,file)));
      fs.writeFileSync(path.join(tmp,".ready"),key+"\n",{mode:0o600});
      try { fs.renameSync(tmp,target); }
      catch(error) { if (!fs.existsSync(marker)) throw error; }
      return target;
    } finally {
      if (path.dirname(path.resolve(tmp)) !== cache) throw new Error("Unexpected agent cache staging path");
      fs.rmSync(tmp,{recursive:true,force:true});
    }
  })();
  pending.set(target,prepare);
  try { return await prepare; } finally { pending.delete(target); }

}

/** Use the SDK's public subprocess-runtime seam while preserving its stdio/cleanup lifecycle. */
export function agentNodeLaunch(runtimeDir: string, command: string, options: Record<string, unknown>) {
  const manifest = JSON.parse(fs.readFileSync(path.join(runtimeDir,"node_modules","@deepseek-ai","dsh","package.json"),"utf8"));
  const client = JSON.parse(fs.readFileSync(path.join(runtimeDir,"node_modules","@deepseek-ai","dsh-sdk-client","package.json"),"utf8"));
  if (manifest.version !== client.version) throw new Error("DSH and SDK versions must match");
  const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.dsh;
  if (typeof bin !== "string" || !bin) throw new Error("DSH executable is missing from its manifest");
  const env: Record<string,string> = { ...(options.env as Record<string,string>), DSH_HOME: String(options.dshHome) };
  // Keep ELECTRON_RUN_AS_NODE for optional MCP servers launched by the Electron parent.
  return {
    command,
    args: [path.resolve(runtimeDir,"node_modules","@deepseek-ai","dsh",bin), "--profile", "sdk", ...(options.patches as string[]).flatMap(p => ["--patch",p])],
    cwd: options.processCwd as string,
    environment: () => ({...env}),
    description: 'dsh profile "sdk" (Node)',
    initializeTimeoutMs: options.initializeTimeoutMs as number,
    shutdownTimeoutMs: options.shutdownTimeoutMs as number,
  };
}
