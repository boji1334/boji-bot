// Bundle the server UI; desktop development keeps the original native modules.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync,brotliCompressSync,constants } from "node:zlib";
import { prepareSenseVoice } from "./prepare-sensevoice.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ui = path.join(root, "ui");
const output = path.join(root, "build/web-ui");
const html = await fs.readFile(path.join(ui, "index.html"), "utf8");
const stylePattern = /<link\s+rel="stylesheet"\s+href="\/amb\/static\/([^"?]+)"\s*\/?>/g;
const styles = [...html.matchAll(stylePattern)].map(match => match[1]);
if (!styles.length || !html.includes('src="/amb/static/main.js"')) throw new Error("UI entry points changed; update the server bundle builder");
const common = {
  absWorkingDir: root,
  bundle: true,
  minify: true,
  platform: "browser",
  target: "es2022",
  legalComments: "eof",
  outdir: path.join(output, "built"),
  metafile: true,
  loader: { ".woff2": "file" },
  assetNames: "fonts/[name]-[hash]",
  logLevel: "warning",
};
const [js, css] = await Promise.all([
  build({ ...common, entryPoints: { app: path.join(ui, "main.js") }, entryNames: "[name]-[hash]", chunkNames: "chunks/[name]-[hash]", splitting: true, format: "esm" }),
  build({ ...common, stdin: { contents: styles.map(file => `@import ${JSON.stringify("./" + file)};`).join("\n"), resolveDir: ui, loader: "css", sourcefile: "styles.css" }, entryNames: "styles-[hash]" }),
]);
function asset(result, extension) {
  const files = Object.keys(result.metafile.outputs).filter(file => file.endsWith(extension) && (extension !== ".js" || result.metafile.outputs[file].entryPoint === "ui/main.js"));
  if (files.length !== 1) throw new Error("Expected a single " + extension + " server bundle");
  return "/amb/static/" + path.relative(output, path.resolve(root, files[0])).split(path.sep).join("/");
}
const jsUrl = asset(js, ".js");
const cssUrl = asset(css, ".css");
// Fetch the entry's static dependency graph before a slow entry download leaves
// old HTTP/1.1 proxy connections idle. Dynamic screens remain on demand.
const outputs = js.metafile.outputs;
const entry = Object.keys(outputs).find(file => outputs[file].entryPoint === "ui/main.js");
const preloaded = new Set();
function preload(file) {
  for (const dep of outputs[file]?.imports ?? []) {
    if (dep.external || dep.kind !== "import-statement" || preloaded.has(dep.path)) continue;
    if (!outputs[dep.path]) throw new Error("Missing static module: " + dep.path);
    preloaded.add(dep.path);
    preload(dep.path);
  }
}
preload(entry);
const hints = [...preloaded].map(file => `<link rel="modulepreload" href="/amb/static/${path.relative(output, path.resolve(root, file)).split(path.sep).join("/")}" />`).join("\n  ");
// Template and unbundled startup changes also need to reach already-open tabs.
const shell = createHash("sha256").update(html.replaceAll("\r\n", "\n"))
  .update(await fs.readFile(path.join(ui, "locales/completion.js")))
  .update(await fs.readFile(path.join(ui, "web-completion/entry.js"))).digest("hex").slice(0, 16);
let firstStyle = true;
const bundled = html
  .replace(stylePattern, () => {
    if (!firstStyle) return "";
    firstStyle = false;
    return `<link rel="stylesheet" href="${cssUrl}" />`;
  })
  .replace(/<script type="importmap">[\s\S]*?<\/script>/, "")
  .replace('src="/amb/static/main.js"', `src="${jsUrl}"`)
  .replace("</head>", `<meta name="amb-web-shell" content="${shell}" />\n  ${hints}\n</head>`);
await fs.cp(path.join(ui, "locales/completion.js"), path.join(output, "locales/completion.js"));
await fs.cp(path.join(ui, "web-completion"), path.join(output, "web-completion"), { recursive: true });
// The standalone notification settings share the source design tokens.
// Production serves a bundled stylesheet without a separate design tree.
await build({
  entryPoints: [path.join(ui, "web-completion/settings.css")],
  bundle: true,
  minify: true,
  outfile: path.join(output, "web-completion/settings.css"),
});
await prepareSenseVoice(root);
await fs.cp(path.join(ui, "voice"), path.join(output, "voice"), { recursive: true });
await fs.writeFile(path.join(output, "index.html"), bundled);
const allUrls = [...Object.keys(js.metafile.outputs).filter(file => file.endsWith(".js")).map(file => "/amb/static/" + path.relative(output, path.resolve(root, file)).split(path.sep).join("/")), cssUrl];
for (const url of allUrls) {
  const data = await fs.readFile(path.join(output, url.slice("/amb/static/".length)));
  await fs.writeFile(path.join(output,url.slice("/amb/static/".length))+".br",brotliCompressSync(data,{params:{[constants.BROTLI_PARAM_QUALITY]:11}}));
  console.log(`${url}: ${data.length} bytes, ${gzipSync(data).length} bytes gzip`);
}
console.log("Server UI written to build/web-ui; source UI is unchanged.");

const voiceAssets = (await fs.readdir(path.join(ui, "voice"), { recursive: true, withFileTypes: true }))
  .filter(file => file.isFile())
  .map(file => path.join(output, path.relative(ui, file.parentPath), file.name))
  .sort();
await fs.writeFile(path.join(output,"asset-manifest.json"),JSON.stringify([...new Set([...Object.keys(js.metafile.outputs),...Object.keys(css.metafile.outputs),...voiceAssets,...allUrls.map(url=>path.join(output,url.slice("/amb/static/".length))+".br")])].map(file=>"/amb/static/"+path.relative(output,path.resolve(root,file)).split(path.sep).join("/")),null,2));
