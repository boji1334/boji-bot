import { beforeAll, afterAll, describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { WebUploads, UploadError, UPLOAD_LIMITS, UPLOAD_CHUNK_BYTES } from "../src/web/uploads.js";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { attachmentContext } from "../src/core/attachment-text.js";
import { createStaticFileHandler } from "../src/web/static-files.js";
import type { InboundEvent } from "../src/core/types.js";

const roots: string[] = [];
function temp() { const r = fs.mkdtempSync(path.join(os.tmpdir(), "boji-uploads-")); roots.push(r); return r; }
afterAll(() => { for (const r of roots) if (path.dirname(r) === fs.realpathSync(os.tmpdir())) fs.rmSync(r, { recursive: true, force: true }); });

describe("bounded attachment staging", () => {
  let uploads: WebUploads, server: http.Server, origin: string, now = Date.now();
  beforeAll(async () => {
    uploads = new WebUploads(temp(), { now: () => now, ttlMs: 10000 });
    server = http.createServer((req, res) => { void uploads.receive(req, "a", "ws:1").then(data => res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify(data))).catch(e => res.writeHead(e instanceof UploadError ? e.status : 500).end(JSON.stringify({ error: e.message }))); });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    origin = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  afterAll(async () => { uploads.close(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); });
  const upload = async (body: Buffer | string, name = "报告.txt") => { const r = await fetch(origin, { method: "POST", headers: { "x-upload-name": encodeURIComponent(name) }, body: typeof body === "string" ? body : new Uint8Array(body) }); return { status: r.status, data: await r.json() as any }; };
  it("streams bytes to an opaque handle, strips path names, and consumes exactly once", async () => {
    const r = await upload("内容 FILE_SECRET_7", "../报告.txt"); expect(r.status).toBe(201); expect(r.data.name).toBe("报告.txt"); expect(r.data.id).toMatch(/^[a-f0-9]{48}$/);
    const taken = await uploads.take([r.data.id], "a", "ws:1"); expect((taken.parts[0] as any).data.toString()).toContain("FILE_SECRET_7");
    await expect(uploads.take([r.data.id], "a", "ws:1")).rejects.toThrow(); await taken.release();
    expect(fs.existsSync(path.join(uploads.root, r.data.id + ".upload"))).toBe(false);
  });
  it("does not trust image MIME or suffix", async () => {
    const forged = await upload("plain text", "picture.png"); const batch = await uploads.take([forged.data.id], "a", "ws:1"); expect(batch.parts[0].type).toBe("file"); await batch.release();
    const actual = await upload(Buffer.from("89504e470d0a1a0a0000", "hex"), "picture.bin"); const b = await uploads.take([actual.data.id], "a", "ws:1"); expect(b.parts[0]).toMatchObject({ type: "image", mime: "image/png" }); await b.release();
  });
  it("rejects cross-bot, changed-workspace, duplicate and malformed handles", async () => {
    const r = await upload("x");
    await expect(uploads.take([r.data.id], "b", "ws:1")).rejects.toThrow(); await expect(uploads.take([r.data.id], "a", "ws:2")).rejects.toThrow();
    await expect(uploads.take([r.data.id,r.data.id], "a", "ws:1")).rejects.toThrow(); await expect(uploads.take(["../ui-token"], "a", "ws:1")).rejects.toThrow();
    const b = await uploads.take([r.data.id], "a", "ws:1"); await b.release();
  });
  it("rejects empty and oversized uploads without retaining partial data", async () => {
    expect((await upload("")).status).toBe(400); expect((await upload(Buffer.alloc(UPLOAD_LIMITS.fileBytes + 1))).status).toBe(413);
    expect(fs.readdirSync(uploads.root).filter(f => f.endsWith(".part"))).toEqual([]);
  });
  it("aborted streaming uploads leave no partial file", async () => {
    await new Promise<void>(resolve => {
      const req = http.request(origin, { method: "POST", headers: { "x-upload-name": "interrupted.txt", "content-length": "100000" } });
      req.on("error", () => resolve());req.write(Buffer.alloc(1000));setTimeout(() => req.destroy(), 30);
    });
    for (let i=0;i<30 && fs.readdirSync(uploads.root).some(f=>f.endsWith(".part"));i++) await new Promise(r=>setTimeout(r,10));
    expect(fs.readdirSync(uploads.root).some(f=>f.endsWith(".part"))).toBe(false);
  });
  it("cleanup removes only expired own files; keeps active/fresh files, unrelated data and symlinks", async () => {
    const old = await upload("old"), fresh = await upload("fresh"), active = await upload("active");
    const b = await uploads.take([active.data.id], "a", "ws:1");
    const stale = new Date(now - 20000);
    for (const r of [old, active]) fs.utimesSync(path.join(uploads.root, r.data.id + ".upload"), stale, stale);
    fs.writeFileSync(path.join(uploads.root, "keep.txt"), "keep"); fs.utimesSync(path.join(uploads.root, "keep.txt"), stale, stale);
    const out = path.join(temp(), "outside.txt"); fs.writeFileSync(out, "not cache"); let link: string | undefined;
    try { link=path.join(uploads.root, "a".repeat(48) + ".upload"); fs.symlinkSync(out, link); } catch { link=undefined; }
    const r = await uploads.cleanup(); expect(r.files).toBe(1); expect(fs.existsSync(path.join(uploads.root, old.data.id + ".upload"))).toBe(false);
    expect(fs.existsSync(path.join(uploads.root, fresh.data.id + ".upload"))).toBe(true); expect(fs.existsSync(path.join(uploads.root, active.data.id + ".upload"))).toBe(true);
    expect(fs.readFileSync(out,"utf8")).toBe("not cache"); expect(fs.existsSync(path.join(uploads.root,"keep.txt"))).toBe(true); if(link) expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    await b.release(); const last=await uploads.take([fresh.data.id],"a","ws:1");await last.release();
  });
  it("stale handles are rejected even before the periodic sweep", async () => {
    const r=await upload("x"); now+=20000; await expect(uploads.take([r.data.id],"a","ws:1")).rejects.toThrow();
  });
});

describe("acknowledged upload ranges and slow transports", () => {
  let uploads: WebUploads, server: http.Server, origin: string;
  let now = Date.now();
  const block = UPLOAD_CHUNK_BYTES, key = () => crypto.randomUUID().replaceAll("-", "");
  beforeAll(async () => {
    uploads = new WebUploads(temp(), { idleMs: 240, maxRequestMs: 1800, now: () => now });
    server = http.createServer((req, res) => { void uploads.receive(req, String(req.headers.bot ?? "a"), String(req.headers.workspace ?? "ws"))
      .then(r => res.writeHead(201, {"content-type":"application/json"}).end(JSON.stringify(r)))
      .catch(e => { if (!res.destroyed) res.writeHead(e.status ?? 500).end(JSON.stringify({error:e.message})); }); });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    origin = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  afterAll(async () => { uploads.close(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); });
  async function put(session: string, start: number, total: number, bytes: Buffer, headers: Record<string,string> = {}) {
    const r = await fetch(origin, { method:"POST", headers: {"x-upload-name":encodeURIComponent("论文.zip"),"x-upload-session":session,"content-range":`bytes ${start}-${start + bytes.length - 1}/${total}`, ...headers}, body:new Uint8Array(bytes) });
    return {status:r.status, data:await r.json() as any};
  }
  const cancel = (session: string) => fetch(origin, {method:"POST",headers:{"x-upload-name":encodeURIComponent("论文.zip"),"x-upload-session":session,"x-upload-cancel":"1"}});
  it("replays lost intermediate/final ACKs without appending twice, preserving filename and original bytes", async () => {
    const session=key(), first=Buffer.alloc(block, 18), last=Buffer.from([0,255,8]), total=first.length+last.length;
    expect((await put(session,block,total,last)).status).toBe(409);
    const a=await put(session,0,total,first); expect(a.data).toEqual({offset:block,complete:false});
    expect((await put(session,0,total,first)).data).toEqual(a.data);
    expect((await put(session,0,total,Buffer.alloc(block,42))).status).toBe(409);
    expect((await put(session,block,total,last,{bot:"other"})).status).toBe(409);
    expect((await put(session,block,total,last,{workspace:"other"})).status).toBe(409);
    expect((await put(session,block,total,last,{"x-upload-name":"different.zip"})).status).toBe(409);
    const done=await put(session,block,total,last); expect(done.data).toMatchObject({complete:true,offset:total,size:total,name:"论文.zip"});
    expect((await put(session,block,total,last)).data).toEqual(done.data);
    const b=await uploads.take([done.data.id],"a","ws"); expect((b.parts[0] as any).data.equals(Buffer.concat([first,last]))).toBe(true); await b.release();
    expect((await put(session,block,total,last)).status).toBe(409);
  });
  it("rejects malformed/oversize ranges and removes cancelled or abandoned partial uploads", async () => {
    const session=key(), buf=Buffer.alloc(block), total=block+1;
    expect((await put(session,0,UPLOAD_LIMITS.fileBytes+1,buf)).status).toBe(413);
    expect((await put(session,0,total,Buffer.alloc(9))).status).toBe(400);
    expect((await put(session,0,total,buf)).status).toBe(201);
    expect((await cancel(session)).status).toBe(201); expect(fs.readdirSync(uploads.root)).toEqual([]);
    expect((await put(session,0,total,buf)).status).toBe(201); now+=16*60_000; await uploads.cleanup();
    expect(fs.readdirSync(uploads.root)).toEqual([]); expect((await put(session,block,total,Buffer.alloc(1))).status).toBe(409);
  });
  it("a broken second request leaves the first acknowledged prefix intact", async () => {
    const session = key(), total = 2*block+1, zero = Buffer.alloc(block), one = Buffer.alloc(block, 1);
    expect((await put(session, 0, total, zero)).status).toBe(201);
    await new Promise<void>(resolve => {
      const r=http.request(origin,{method:"POST",headers:{"x-upload-session":session,"x-upload-name":encodeURIComponent("论文.zip"),"content-range":`bytes ${block}-${2*block-1}/${total}`,"content-length":block}});
      r.on("error",()=>resolve()); r.write(one.subarray(0,2000));setTimeout(()=>r.destroy(),35);
    });
    await expect.poll(async()=> (await put(session,block,total,one)).status).toBe(201);
    const last=await put(session,2*block,total,Buffer.from([9])); const batch=await uploads.take([last.data.id],"a","ws");
    expect((batch.parts[0] as any).data.equals(Buffer.concat([zero,one,Buffer.from([9])]))).toBe(true);await batch.release();
  });
  it("admits the existing 10 MiB ceiling exactly without exposing an intermediate file handle", async () => {
    const session = key(), total = UPLOAD_LIMITS.fileBytes, bytes=Buffer.alloc(block, 67);
    let id;for(let i=0;i<total;i+=block){const r=await put(session,i,total,bytes);expect(r.status).toBe(201);expect(r.data.offset).toBe(i+block);if(i+block===total)id=r.data.id;else expect(r.data.id).toBeUndefined();}
    const batch=await uploads.take([id],"a","ws");expect((batch.parts[0] as any).data.length).toBe(total);await batch.release();
  });
  it("renews an idle timer on transfer; times out silent senders, releases their files and all four slots", async () => {
    const wait=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
    const result = new Promise<number>((resolve,reject) => {
      const req=http.request(origin,{method:"POST", headers:{"content-length":"6"}},res=>{res.resume();resolve(res.statusCode!);});req.on("error",reject);
      void (async()=>{for(let i=0;i<5;i++){req.write("a");await wait(85);}req.end("z");})();
    });
    expect(await result).toBe(201);
    const silent=()=>new Promise<void>((resolve,reject)=>{ const req=http.request(origin,{method:"POST",headers:{"content-length":"200"}},res=>{res.resume();reject(Error("unexpected status "+res.statusCode));}); req.on("error",()=>resolve());req.write("abc"); });
    await Promise.all(Array.from({length:4},silent));
    await expect.poll(()=>fs.readdirSync(uploads.root).filter(f=>f.endsWith(".part")).length).toBe(0);
    expect((await fetch(origin, {method:"POST",body:"new"})).status).toBe(201);
  });
});

describe("real App attachment reading and history", () => {
  let app: App, origin: string; const requests: any[]=[];
  beforeAll(async () => {
    app=new App(loadConfig({dataDir:temp(),env:{AMB_UI_PORT:"0",AMB_AGENT:"off",AMB_DEFAULT_MODEL:"gpt-5-fixture",AMB_UI_TOKEN:"attachment-fixture",AMB_MAGPIE_BASE_URL:"http://127.0.0.1:9/v1",AMB_MAGPIE_API_KEY:"fixture"}}));
    app.models.streamChat=async (req,onDelta)=>{ requests.push(req); const content=JSON.stringify(req.messages); const reply=content.includes("FILE_SECRET_7")?"已读取 FILE_SECRET_7":"已收到图片"; onDelta(reply); return reply; };
    await app.start(); origin=new URL(app.web!.url).origin;
  });
  afterAll(async()=>{await app?.stop();});
  const request=async(url:string,init:RequestInit={})=>{const r=await fetch(origin+"/amb/api"+url,{...init,headers:{"x-amb-token":"attachment-fixture",...init.headers}});return{status:r.status,data:await r.json() as any};};
  const upload=async(name:string,body:Buffer|string)=>request("/bots/default/chat/uploads",{method:"POST",headers:{"x-upload-name":encodeURIComponent(name),"content-type":"application/octet-stream"},body:typeof body==="string"?body:new Uint8Array(body)});
  it("requires authentication for raw attachment upload",async()=>{const r=await fetch(origin+"/amb/api/bots/default/chat/uploads",{method:"POST",body:"x"});expect(r.status).toBe(401);});
  it("model actually receives text content, not only a filename; history retains actual file references",async()=>{
    const u=await upload("测试.txt","文件中的校验词 FILE_SECRET_7");expect(u.status).toBe(201);
    const r=await request("/bots/default/chat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({text:"读取附件里的校验词",uploads:[u.data.id]})});expect(r.status).toBe(200);expect(r.data.reply).toContain("FILE_SECRET_7");
    const saved=app.store.listMessages("default:web:console").find(m=>m.role==="user")!;expect(saved.files).toHaveLength(1);expect(fs.readFileSync(saved.files![0],"utf8")).toContain("FILE_SECRET_7");
    expect(saved.content).not.toContain("文件中的校验词");
    const h=await request("/bots/default/chat");expect(h.data.messages.find((m:any)=>m.role==="user").files[0].gone).toBeFalsy();
    const dl=await fetch(origin+"/amb/api/conversations/default%3Aweb%3Aconsole/file?path="+encodeURIComponent(saved.files![0]),{headers:{"x-amb-token":"attachment-fixture"}});expect(dl.status).toBe(200);expect(await dl.text()).toContain("FILE_SECRET_7");
  });
  it("attachment-only image input reaches vision content and survives persisted history",async()=>{
    const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfOQAAAAASUVORK5CYII=","base64");const u=await upload("截图.png",png);
    // The fixture declares vision support through the same capability surface as real models.
    const r=await request("/bots/default/chat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({text:"",uploads:[u.data.id]})});expect(r.status).toBe(200);
    expect(JSON.stringify(requests.at(-1).messages)).toContain("data:image/png;base64,");
    const last=app.store.listMessages("default:web:console").filter(m=>m.role==="user").at(-1)!;expect(last.files).toHaveLength(1);expect(fs.readFileSync(last.files![0]).equals(png)).toBe(true);
  });
  it("non-vision models explicitly report the limitation rather than pretending to see images", async()=>{
    const calls=requests.length;app.store.setConversationModel("default:web:console","text-only-fixture");
    const u=await upload("image.png",Buffer.from("89504e470d0a1a0a0000","hex"));
    const r=await request("/bots/default/chat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({text:"看图",uploads:[u.data.id]})});
    expect(r.data.reply).toContain("不支持看图");expect(requests.length).toBe(calls);app.store.setConversationModel("default:web:console","");
  });
  it("slash commands do not silently consume attachments",async()=>{const u=await upload("a.txt","x");const r=await request("/bots/default/chat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({text:"/reset",uploads:[u.data.id]})});expect(r.status).toBe(400);expect(app.store.listMessages("default:web:console").length).toBeGreaterThan(1);});
});

it("attachment text reader bounds content and distinguishes binary/unsupported files", async()=>{
  const ev={parts:[{type:"file",name:"note.txt",data:Buffer.from("测".repeat(40000))},{type:"file",name:"raw.bin",data:Buffer.from([0,1,2])}]} as InboundEvent;
  const text=await attachmentContext(ev);expect(text.includes("有界文本预览")).toBe(true);expect(text.length).toBeLessThan(68000);expect(text).not.toContain("�");
});

it("idle static asset cache releases memory and disposal empties it",async()=>{
  const root=temp();fs.writeFileSync(path.join(root,"a.js"),"//fixture".repeat(500));let now=Date.now();const serve=createStaticFileHandler({now:()=>now,ttlMs:100});
  const server=http.createServer((req,res)=>serve(req,res,path.join(root,"a.js")));await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  try{await fetch(`http://127.0.0.1:${(server.address() as any).port}`).then(r=>r.text());expect(serve.stats().bytes).toBeGreaterThan(0);now+=101;serve.prune();expect(serve.stats()).toEqual({entries:0,bytes:0});serve.dispose();expect(serve.stats().entries).toBe(0);}
  finally{serve.dispose();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});
