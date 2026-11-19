/** App integration tests must never prepare/download a runtime into the user's real profile. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "boji-test-pwsh-"));
process.env.AMB_PWSH_HOME = root;
process.env.AMB_PWSH_AUTO_INSTALL = "0";
afterAll(() => {
  if (path.dirname(root) !== path.resolve(os.tmpdir())) throw new Error("Test runtime cleanup escaped temporary directory");
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});
