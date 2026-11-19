import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { RpcPeer } from "../src/workspaces/transport.js";

vi.mock("../src/custom-fetch.js", () => ({ customFetch: (input: Parameters<typeof fetch>[0], init?: RequestInit) => fetch(input, init) }));

const SOURCE = "custom-aaaaaaaaaaaaaaaaaaaaaaaa";
const MODEL = SOURCE + "/gpt-image-2";
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=";
let root: string, app: App, requests: number;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "boji-workspace-media-"));
  app = new App(loadConfig({ dataDir: path.join(root, "server"), env: { AMB_AGENT: "off", AMB_UI_PORT: "0" } }), { printQrToTerminal: false });
  app.store.createBot({ id: "a", name: "A" });
  vi.spyOn(app.customProviders, "mediaConnections").mockReturnValue([{ id: SOURCE, name: "Fixture", baseUrl: "https://fixture.test/v1", key: "fixture-key", imageModels: ["gpt-image-2"] }]);
  requests = 0;
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    expect(String(url)).toBe("https://fixture.test/v1/images/generations");
    expect(JSON.parse(String(init?.body)).model).toBe("gpt-image-2");
    requests++;
    return Response.json({ data: [{ b64_json: PIXEL }] });
  });
});
afterEach(async () => { await app.stop(); vi.restoreAllMocks(); vi.unstubAllGlobals(); fs.rmSync(root, { recursive: true, force: true }); });
const local = async (name: string) => {
  const folder = path.join(root, name); fs.mkdirSync(folder);
  return app.workspaces.create("a", { deviceId: "server", name, root: folder, permission: "full" });
};
describe("App media follows the selected device workspace", () => {
  it("saves images in each selected server folder rather than the legacy default", async () => {
    const legacy = app.workspaces.active("a");
    const first = await local("first"), second = await local("second");
    await app.workspaces.activate("a", first.id);
    const a = await app.agent.media!.generateSelected("a", MODEL, "fixture A");
    expect(fs.readFileSync(path.join(first.root, a.files[0])).toString("base64")).toBe(PIXEL);
    expect(fs.existsSync(path.join(legacy.root, "media"))).toBe(false);
    await app.workspaces.activate("a", second.id);
    const b = await app.agent.media!.generateSelected("a", MODEL, "fixture B");
    expect(fs.readFileSync(path.join(second.root, b.files[0])).toString("base64")).toBe(PIXEL);
    expect(fs.readdirSync(path.join(first.root, "media"))).toHaveLength(1);
    expect(requests).toBe(2);
  });
  it("generates into a remote workspace's delivery cache and transfers only to that device", async () => {
    const credentials = app.workspaces.redeem(app.workspaces.pair("Office").code);
    const calls: { method: string; args: any }[] = [];
    let peer: RpcPeer;
    peer = new RpcPeer(frame => {
      calls.push({ method: frame.method, args: frame.args });
      queueMicrotask(() => peer.receive({ type: "reply", id: frame.id, ok: true, value: frame.method === "validate" ? { path: "/office/project", platform: "linux" } : {} }));
    }, () => {});
    app.workspaces.attach(credentials.id, peer);
    const w = await app.workspaces.create("a", { deviceId: credentials.id, root: "/office/project", permission: "full" });
    await app.workspaces.activate("a", w.id);
    const result = await app.agent.media!.generateSelected("a", MODEL, "remote fixture");
    const files = result.files.map(file => path.join(app.workspaces.directory(w), file));
    await app.workspaces.transferFiles(w, files);
    expect(fs.readFileSync(files[0]).toString("base64")).toBe(PIXEL);
    const opened = calls.find(c => c.method === "files-open")!;
    const written = calls.find(c => c.method === "file")!;
    expect(opened.args.root).toBe("/office/project");
    expect(written.args.launch).toBe(opened.args.id);
    expect(written.args.path).toBe(result.files[0]);
    expect(Buffer.from(written.args.write, "base64").toString("base64")).toBe(PIXEL);
    expect(requests).toBe(1);
  });
  it("rejects stale generated-file delivery after a workspace revision changes", async () => {
    const w = await local("revision"); await app.workspaces.activate("a", w.id);
    await app.workspaces.update("a", w.id, { permission: "ask" });
    expect(() => app.workspaces.assertCurrent(w)).toThrow("变化");
  });
});
