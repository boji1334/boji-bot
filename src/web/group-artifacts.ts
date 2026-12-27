import fs from "node:fs";
import path from "node:path";
import type { WorkspaceService } from "../workspaces/service.js";
import type { CollaborationRow, CollaborationStep } from "../store/collaboration.js";
import type { TaskReport, TaskRow } from "../store/db.js";
import { artifactName, collaborationFolder } from "../core/collaboration-protocol.js";
import { resolveGroupAttachment, removeGroupAttachments } from "./group-attachments.js";

const MAX_FILE = 50 * 1024 * 1024;
const MAX_INPUT_BYTES = 200 * 1024 * 1024;

function dir(base: string, parts: string[]): string {
  let root = fs.realpathSync(base);
  for (const part of parts) {
    root = path.join(root, part);
    try { fs.mkdirSync(root, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    if (!fs.lstatSync(root).isDirectory() || fs.realpathSync(root) !== root) throw new Error("Attachment directory is not a real directory");
  }
  return root;
}

function taskFile(root: string, relative: string) {
  const candidate = path.join(root, ...relative.split("/"));
  if (fs.realpathSync(candidate) !== candidate) throw new Error("Attachment is a symbolic link");
  const stat = fs.lstatSync(candidate);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE) throw new Error("Attachment is not an eligible task file");
  return candidate;
}

export function collaborationArtifacts(workspaces: WorkspaceService, dataDir: string) {
  return {
    async prepare(job: CollaborationRow, step: CollaborationStep, files: string[], signal: AbortSignal): Promise<string[]> {
      if (!files.length) return [];
      if (files.length > 64) throw new Error("Too many handoff attachments");
      const w = workspaces.preflight(step.botId);
      const input = dir(workspaces.directory(w), [...collaborationFolder(step.taskId).split("/"), "inputs"]);
      let bytes = 0;
      const manifest = files.map((file, i) => {
        signal.throwIfAborted();
        const src = resolveGroupAttachment(dataDir, job.groupId, file);
        if (!src || src.size > MAX_FILE || (bytes += src.size) > MAX_INPUT_BYTES) throw new Error("Handoff attachment missing or too large");
        const name = `${String(i + 1).padStart(2, "0")}-${path.basename(src.path).slice(-150)}`;
        const local = path.join(input, name);
        // Only preparatory input files can exist on retry, before the durable task is queued.
        if (fs.existsSync(local)) { taskFile(input, name); fs.unlinkSync(local); }
        fs.copyFileSync(src.path, local, fs.constants.COPYFILE_EXCL);
        return { local, given: `./inputs/${name}` };
      });
      await workspaces.transferFiles(w, manifest.map(m => m.local), signal);
      workspaces.assertCurrent(w);
      return manifest.map(m => m.given);
    },
    async collect(job: CollaborationRow, step: CollaborationStep, task: TaskRow, report: TaskReport, signal: AbortSignal): Promise<string[]> {
      const names = [...new Set((report.files ?? []).map(artifactName))];
      if (!names.length) return [];
      if (names.some(n => !n) || names.length > 8 || task.folder !== collaborationFolder(step.taskId)) throw new Error("Invalid stage artifact path");
      const w = workspaces.preflight(task.botId);
      const expected = job.participants.find(p => p.botId === task.botId)?.binding;
      if (expected && !expected.startsWith(`${w.id}:${w.revision}:`)) throw new Error("Execution workspace changed");
      const workspace = workspaces.directory(w);
      if (w.device.kind !== "local") {
        const found = await workspaces.collect(w, names.map(name => `${task.folder}/${name}`), { exact: true });
        if (found.length !== names.length) throw new Error("Not all files were collected from the active device");
      }
      signal.throwIfAborted();
      workspaces.assertCurrent(w);
      const root = path.join(fs.realpathSync(workspace), ...task.folder.split("/"));
      if (fs.realpathSync(root) !== root) throw new Error("Task folder changed");
      const verified = names.map(name => taskFile(root, name!));
      const vault = dir(dataDir, ["group-attachments", job.groupId]);
      const snapshots: string[] = [];
      try {
        for (const file of verified) {
          signal.throwIfAborted();
          const folder = fs.mkdtempSync(path.join(vault, "file-"));
          const dest = path.join(folder, path.basename(file));
          snapshots.push(dest);
          fs.copyFileSync(file, dest, fs.constants.COPYFILE_EXCL);
        }
        return snapshots;
      } catch (e) { removeGroupAttachments(snapshots); throw e; }
    },
  };
}
