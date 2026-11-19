// Bundle the server UI; desktop development keeps the original native modules.
import { build } from "esbuild";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync,brotliCompressSync,constants } from "node:zlib";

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
let firstStyle = true;
const bundled = html
  .replace(stylePattern, () => {
    if (!firstStyle) return "";
    firstStyle = false;
    return `<link rel="stylesheet" href="${cssUrl}" />`;
  })
  .replace(/<script type="importmap">[\s\S]*?<\/script>/, "")
  .replace('src="/amb/static/main.js"', `src="${jsUrl}"`)
  .replace("</head>", `${hints}\n</head>`);
await fs.writeFile(path.join(output, "index.html"), bundled);
const allUrls = [...Object.keys(js.metafile.outputs).filter(file => file.endsWith(".js")).map(file => "/amb/static/" + path.relative(output, path.resolve(root, file)).split(path.sep).join("/")), cssUrl];
for (const url of allUrls) {
  const data = await fs.readFile(path.join(output, url.slice("/amb/static/".length)));
  await fs.writeFile(path.join(output,url.slice("/amb/static/".length))+".br",brotliCompressSync(data,{params:{[constants.BROTLI_PARAM_QUALITY]:11}}));
  console.log(`${url}: ${data.length} bytes, ${gzipSync(data).length} bytes gzip`);
}
console.log("Server UI written to build/web-ui; source UI is unchanged.");

await fs.writeFile(path.join(output,"asset-manifest.json"),JSON.stringify([...new Set([...Object.keys(js.metafile.outputs),...Object.keys(css.metafile.outputs),...allUrls.map(url=>path.join(output,url.slice("/amb/static/".length))+".br")])].map(file=>"/amb/static/"+path.relative(output,path.resolve(root,file)).split(path.sep).join("/")),null,2));
