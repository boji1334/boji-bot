import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

interface PendingRequest {
  resolve: (result: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** One ACP connection per model request, backed by the official Grok CLI. */
export class GrokAcp {
  private readonly pending = new Map<number, PendingRequest>();
  private readonly lines;
  private nextId = 0;
  private closed?: Error;
  onUpdate?: (update: { sessionId: string; update?: { sessionUpdate?: string; content?: { type?: string; text?: string } } }) => void;

  constructor(private readonly child: ChildProcessWithoutNullStreams, private readonly signal?: AbortSignal) {
    this.lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.lines.on("line", (line) => this.receive(line));
    child.stderr.resume();
    child.stdin.on("error", () => this.close(new Error("Grok Build disconnected")));
    child.once("error", () => this.close(new Error("Grok Build CLI could not start")));
    child.once("close", () => this.close(new Error("Grok Build disconnected")));
    signal?.addEventListener("abort", this.abort, { once: true });
    if (signal?.aborted) this.abort();
  }

  private readonly abort = () => this.close(new Error("Grok Build request cancelled"));

  request(method: string, params: object, timeoutMs = 15_000): Promise<any> {
    if (this.closed) return Promise.reject(this.closed);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.close(new Error(`Grok Build timed out during ${method}`)), timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  close(error = new Error("Grok Build connection closed")): void {
    if (this.closed) return;
    this.closed = error;
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.pending.clear();
    this.signal?.removeEventListener("abort", this.abort);
    this.lines.close();
    this.child.stdin.destroy();
    this.child.kill();
  }

  private send(message: object): void {
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  private receive(line: string): void {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!message || this.closed) return;
    if (typeof message.method === "string") {
      if (message.id != null) {
        // This connection provides text chat only. The client supplies no file,
        // terminal, or permission-granting capabilities to the CLI.
        const response = message.method === "session/request_permission"
          ? { result: { outcome: { outcome: "cancelled" } } }
          : { error: { code: -32601, message: "Client method unavailable" } };
        this.send({ jsonrpc: "2.0", id: message.id, ...response });
      } else if (message.method === "session/update" && message.params) {
        this.onUpdate?.(message.params);
      }
      return;
    }
    const request = this.pending.get(message.id);
    if (!request) return;
    this.pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) {
      // Upstream messages can include session details. Expose known actionable errors.
      const detail = String(message.error.message ?? "");
      const error = /auth|sign.?in/i.test(detail) ? "Grok Build requires account sign-in"
        : /quota|rate.limit|usage.limit|429/i.test(detail) ? "Grok Build usage or rate limit reached"
        : "Grok Build rejected the request";
      request.reject(new Error(error));
    } else request.resolve(message.result);
  }
}
