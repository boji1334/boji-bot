// 界面是不经编译的 JS，引用了不存在的名字要到渲染那一行才报错：
// 故障排查页丢了 ProbeRow 之后，测试模型一出结果页面就渲染失败，按钮一直转圈。
// 同时核验界面参数、浏览器 API 和独立 worker 的类型约定。
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");

function runTsc(): string {
  const tsc = path.join(ROOT, "node_modules", "typescript", "bin", "tsc");
  const args = [tsc, "-p", "tsconfig.ui.json", "--pretty", "false", "--listFiles"];
  return execFileSync(process.execPath, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

describe("界面代码", () => {
  it("应用界面和浏览器端工作线程通过类型检查", () => {
    const out = runTsc();
    // tsc 自己没跑起来（配置错了、一个文件都没查）时不能算通过
    expect(out).toContain("ui/screens/troubleshoot.js");
    expect(out).toContain("ui/web-completion/sw.js");
    expect(out).toContain("ui/voice/v1/recognizer.js");
  }, 120_000);
});
