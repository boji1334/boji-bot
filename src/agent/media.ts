/**
 * 生图 / 生视频：代理的 media_models / media_docs / generate_image / generate_video 工具经内部 bridge 调到这里，
 * 由宿主带着该机器人用的 Key 直连 Modelflare（代理子进程拿不到任何密钥），结果存进机器人工作区的 media/，
 * 再由代理用 present 交付到聊天。生成前要不要先问用户由 AgentManager 决定（manager.ts mediaAsk）：只在预计花费超过上限
 * 或机器人设成每次都问时问。
 * - 模型取自 GET /v1/models?scope=authorized&kind=image|video（这把 Key 真正能用的）；参数范围、是否必须带参考素材、
 *   参考价、推荐顺序取自公开价格目录 /api/pricing。
 * - 每个模型的请求格式都不一样，以 docs.modelflare.dev 上该模型的文档为准：代理先用 media_docs 读文档，按文档写
 *   请求体（body）；宿主只填 model、把 "workspace:路径" 换成文件内容、发请求、保存结果。不带 body 时发最简单的文字请求。
 * - 图片：Gemini 图片模型走 /v1/models/{id}:generateContent，其余走 /v1/images/generations（改图走 /v1/images/edits）。
 * - 视频：POST /v1/videos 建任务 → 轮询 → GET /v1/videos/{id}/content 下载。
 */
import fs from "node:fs";
import path from "node:path";
import { logger, redactText } from "../log.js";
import { t } from "../i18n/index.js";
import { customModel, upstreamCustomModel } from "../custom-providers.js";
import { imageModerationFailure, imagePayload, imageSources } from "./image-response.js";
import { customFetch } from "../custom-fetch.js";
import { readResponseBytes, ResponseTooLargeError } from "../http-body.js";

const log = logger("agent.media");

export type MediaKind = "image" | "video";

export interface MediaOptions {
  /** Modelflare /v1 基址（随线路） */
  baseUrl: () => string;
  /** 该机器人用的 Key：它自己的预算 Key，没有就用共用 Key；未连接时为空 */
  keyFor: (botId: string) => string;
  /** 额外请求头（调用归因） */
  headers: () => Record<string, string>;
  workspace: (botId: string) => string;
  /** 设置里选的默认图片 / 视频模型；空 = 按推荐顺序的第一个 */
  defaults?: () => { image: string; video: string };
  /** 公开价格目录（参数范围、参考价、推荐顺序）；取不到时只是少了这些信息 */
  pricingUrl?: () => string;
  /** 文档全文（每个模型一节） */
  docsUrl?: string;
  fetchImpl?: typeof fetch;
  customConnections?: () => Array<{ id: string; name: string; baseUrl: string; key: string; imageModels: string[] }>;
  imageModelFor?: (botId: string) => string;
  /** 视频轮询间隔与上限（测试用） */
  pollMs?: number;
  videoTimeoutMs?: number;
}

export interface ImageGenerationResult { model: string; files: string[]; text: string }

export interface MediaModel {
  id: string;
  kind: MediaKind;
  /** Nonsecret connection identity; credentials are resolved only in the host. */
  source?: string;
  /** images = OpenAI Images API；gemini = generateContent；videos = /v1/videos */
  route: "images" | "gemini" | "videos";
  /** 价格目录里的 media_options.image / media_options.video */
  options?: Record<string, unknown>;
  /** 必须带参考素材（图生视频之类），只有文字时不能用 */
  requiresReference: boolean;
  /** 一句参考价，如 "$0.03/张"、"$0.09/秒（720p）" */
  price: string;
  /** 单价（美元，已按分组倍率折算），估算花费用；按 token 计费或目录里没有价格时为空 */
  cost?: UnitPrice;
  priority: number;
}

/** 单价：每张 / 每次 / 每秒（视频按分辨率，default 是目录里的默认分辨率） */
export interface UnitPrice {
  per: "image" | "call" | "second";
  usd: number;
  /** 每秒价格，按分辨率 */
  byResolution?: Record<string, number>;
  resolution?: string;
}

/** 一次生成要确认的内容 */
export interface MediaPlan {
  kind: MediaKind;
  /** 这次要用的模型（代理指定的，或默认） */
  model: MediaModel;
  /** 默认模型（设置里选的，或推荐的） */
  default: MediaModel;
  /** 确认时一并列出的其他选择 */
  candidates: MediaModel[];
  /** 这把 Key 能用的全部同类模型 */
  all: MediaModel[];
  /** 代理按文档写了自己的请求体：换模型后需要按新模型的文档重写 */
  custom: boolean;
  /** 给用户看的说明：提示词摘要、参数、参考素材（按当前语言） */
  summary: string;
  /** 预计花费（美元）；算不出来（按 token 计费、目录里没有价格、视频不知道多长）时为空 */
  estimate?: number;
}

interface CatalogEntry {
  model_name: string;
  display_priority?: number;
  quota_type?: number;
  model_price?: number;
  billing_unit?: string;
  enable_groups?: string[];
  video_resolution_price?: Record<string, number>;
  media_options?: { image?: Record<string, unknown>; video?: Record<string, unknown> };
}

interface Catalog {
  data?: CatalogEntry[];
  group_ratio?: Record<string, number>;
  usable_group?: Record<string, unknown>;
}

const MAX_BYTES = 200 * 1024 * 1024;
/** 参考素材按 data URL / Base64 嵌进请求，单个文件上限 */
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
const CACHE_MS = 3600_000;
const DOCS_URL = "https://docs.modelflare.dev";
/** Catch HTML/error documents masquerading as successful image results; use the actual format for the extension. */
function imageMime(data: Buffer): string {
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && data.toString("ascii", 12, 16) === "IHDR") return "image/png";
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.length >= 12 && data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (data.length >= 10 && /GIF8[79]a/.test(data.toString("ascii", 0, 6))) return "image/gif";
  throw new MediaError("服务返回的内容不是有效的 PNG、JPEG、WebP 或 GIF 图片");
}
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "video/mp4": "mp4", "video/webm": "webm" };
const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};
/** 请求体里的 "workspace:media/a.png"（data URL）或 "workspace-base64:media/a.png"（纯 Base64） */
const FILE_REF = /^workspace(-base64)?:(.+)$/;

export class MediaError extends Error {}

const num = (n: number) => String(+n.toFixed(n < 0.1 ? 4 : 3));

/** 推荐顺序：价格目录的 display_priority 小的在前，必须带参考素材的放后面，其余按名字 */
export function sortModels(list: MediaModel[]): MediaModel[] {
  return [...list].sort((a, b) => a.priority - b.priority || Number(a.requiresReference) - Number(b.requiresReference) || a.id.localeCompare(b.id, "en", { sensitivity: "base" }));
}

/** 设置里的默认模型还能用就用它，否则推荐顺序里第一个不需要参考素材的 */
export function pickDefault(list: MediaModel[], configured: string): MediaModel | undefined {
  return list.find((m) => m.id === configured) ?? list.find((m) => !m.requiresReference) ?? list[0];
}

/** 单价（按分组倍率折算）；按 token 计费或没有价格时为空 */
export function unitPrice(e: CatalogEntry | undefined, catalog: Catalog): UnitPrice | undefined {
  if (!e) return undefined;
  const ratios = (e.enable_groups ?? [])
    .filter((g) => !catalog.usable_group || g in catalog.usable_group)
    .map((g) => catalog.group_ratio?.[g])
    .filter((r): r is number => typeof r === "number" && Number.isFinite(r) && r >= 0);
  const factor = ratios.length ? Math.min(...ratios) : 1;
  const perSecond = Object.entries(e.video_resolution_price ?? {}).filter(([, p]) => typeof p === "number" && p > 0);
  if (perSecond.length) {
    const want = String(e.media_options?.video?.default_resolution ?? "");
    const [res, p] = perSecond.find(([r]) => r === want) ?? [...perSecond].sort((a, b) => a[1] - b[1])[0];
    return { per: "second", usd: p * factor, resolution: res, byResolution: Object.fromEntries(perSecond.map(([r, x]) => [r, x * factor])) };
  }
  if (e.quota_type === 1 && typeof e.model_price === "number" && e.model_price > 0) return { per: e.billing_unit === "per_call" ? "call" : "image", usd: e.model_price * factor };
  return undefined;
}

/** 一句参考价（按当前语言）；复杂计费（按 token）只说明计费方式 */
export function priceNote(e: CatalogEntry | undefined, catalog: Catalog): string {
  const p = unitPrice(e, catalog);
  if (p) return t(p.per === "second" ? "media.pricePerSecond" : p.per === "call" ? "media.pricePerCall" : "media.pricePerImage", { price: `$${num(p.usd)}`, res: p.resolution ?? "" });
  if (e?.billing_unit === "token") return t("media.priceToken");
  return "";
}

/** 请求里要的时长、分辨率、张数（body 里的常见写法，或不带 body 时的 seconds 参数） */
export function requested(body: Record<string, unknown> | undefined, args: Record<string, unknown>): { seconds?: number; resolution?: string; count?: number } {
  const out: { seconds?: number; resolution?: string; count?: number } = {};
  const walk = (v: unknown, depth: number) => {
    if (!v || typeof v !== "object" || depth > 6) return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const n = Number(x);
      if ((k === "seconds" || k === "duration") && n > 0) out.seconds ??= n;
      else if (k === "resolution" && typeof x === "string") out.resolution ??= x;
      else if (["n", "count", "numberOfImages", "number_of_images", "num_images", "sampleCount", "candidateCount"].includes(k) && n > 0) out.count ??= n;
      else walk(x, depth + 1);
    }
  };
  walk(body, 0);
  if (out.seconds === undefined && Number(args.seconds) > 0) out.seconds = Number(args.seconds);
  return out;
}

/**
 * 这次生成的预计花费（美元）：图片按张数（默认 1 张），视频按秒数和分辨率；没写时长时按模型支持的最长时长算（宁可多问）。
 * 算不出来时为空。
 */
export function estimateUsd(model: MediaModel, body: Record<string, unknown> | undefined, args: Record<string, unknown>): number | undefined {
  const p = model.cost;
  if (!p) return undefined;
  const r = requested(body, args);
  if (p.per !== "second") return p.usd * (r.count ?? 1);
  const listed = Array.isArray(model.options?.seconds) ? (model.options!.seconds as unknown[]).map(Number).filter((n) => n > 0) : [];
  const seconds = r.seconds ?? (listed.length ? Math.max(...listed) : undefined);
  if (!seconds) return undefined;
  const perSecond = (r.resolution && p.byResolution?.[r.resolution]) || p.usd;
  return perSecond * seconds;
}

/** 一行参数范围：尺寸、比例、分辨率、时长、参考素材 */
export function optionsNote(m: MediaModel): string {
  const o = m.options ?? {};
  const list = (k: string) => (Array.isArray(o[k]) ? (o[k] as unknown[]).map(String) : []);
  const parts: string[] = [];
  if (list("sizes").length) parts.push(`尺寸 ${list("sizes").join("/")}`);
  if (list("resolutions").length) parts.push(`分辨率 ${list("resolutions").join("/")}`);
  if (list("ratios").length) parts.push(`比例 ${list("ratios").join("/")}`);
  const secs = list("seconds").map(Number).filter((n) => n > 0);
  if (secs.length) parts.push(`时长 ${Math.min(...secs)}–${Math.max(...secs)} 秒`);
  const refs = list("reference_media");
  if (refs.length) parts.push(`参考素材 ${refs.join("/")}`);
  else if (o.reference_images === true || Number(o.max_references) > 0) parts.push(`参考图${Number(o.max_references) > 0 ? ` 最多 ${o.max_references} 张` : ""}`);
  if (m.requiresReference) parts.push("必须带参考素材");
  return parts.join(" · ");
}

/** 从请求体里挑出给用户看的参数（分辨率、比例、时长……），并数一数参考素材 */
export function describeBody(body: Record<string, unknown> | undefined): string {
  if (!body) return "";
  // true = 时长（数字时带单位"秒"）
  const keys: Record<string, boolean> = { resolution: false, aspect_ratio: false, ratio: false, size: false, imageSize: false, aspectRatio: false, seconds: true, duration: true, quality: false };
  const seen = new Map<string, string>();
  let refs = 0;
  const walk = (v: unknown, depth: number) => {
    if (typeof v === "string") {
      if (FILE_REF.test(v) || /^https?:\/\//i.test(v) || v.startsWith("data:")) refs++;
      return;
    }
    if (!v || typeof v !== "object" || depth > 6) return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (k in keys && (typeof x === "string" || typeof x === "number")) {
        // 时长两种写法只显示一个
        const label = k === "duration" ? "seconds" : k === "aspectRatio" || k === "aspect_ratio" ? "ratio" : k === "imageSize" ? "size" : k;
        if (!seen.has(label)) seen.set(label, keys[k] && Number(x) > 0 ? t("media.seconds", { n: x }) : String(x));
      } else walk(x, depth + 1);
    }
  };
  walk(body, 0);
  const parts = [...seen.values()];
  if (refs) parts.push(t("media.references", { count: refs }));
  return parts.join(" · ");
}

/** 从文档全文里取出某个模型的那一节（每节以 "# 标题" 开头、下一行是 "Source: <页面地址>"） */
export function docSection(full: string, docsUrl: string, kind: MediaKind, model: string): string {
  const slug = model.toLowerCase().replace(/\./g, "-");
  const marker = `\nSource: ${docsUrl}/models/${kind}/${slug}/\n`;
  const at = full.indexOf(marker);
  if (at < 0) return "";
  const start = full.lastIndexOf("\n# ", at);
  const next = full.indexOf("\n---\n\n# ", at + marker.length);
  return full.slice(start < 0 ? at : start + 1, next < 0 ? undefined : next).trim();
}

export class MediaService {
  private catalogCache: { at: number; data: Catalog } | undefined;
  private docsCache: { at: number; text: string } | undefined;

  constructor(private o: MediaOptions) {}

  private get fetch(): typeof fetch {
    return this.o.fetchImpl ?? fetch;
  }
  private get docsUrl(): string {
    return (this.o.docsUrl ?? DOCS_URL).replace(/\/+$/, "");
  }

  /** 直接生成（不经确认，测试与内部用）：解析模型后执行 */
  async run(botId: string, op: string, args: Record<string, unknown>): Promise<string> {
    const plan = await this.prepare(botId, op, args);
    return this.execute(botId, plan.model, args);
  }

  /** Explicit image selection in the composer: no planner model, default substitution or paid retry. */
  async generateSelected(botId: string, model: string, prompt: string, references: string[] = [], signal?: AbortSignal): Promise<ImageGenerationResult> {
    signal?.throwIfAborted();
    const args: Record<string, unknown> = { model, prompt, ...(references.length ? { endpoint: "edits", body: { image: references, prompt } } : {}) };
    const plan = await this.prepare(botId, "image", args);
    signal?.throwIfAborted();
    return this.image(botId, plan.model, prompt, parseBody(args.body), args, signal);
  }

  private key(botId: string): string {
    const key = this.o.keyFor(botId);
    if (!key) throw new MediaError("还没有连接 Modelflare，无法生成图片或视频");
    return key;
  }

  private async call(key: string, method: string, p: string, body?: unknown, timeoutMs = 300_000, customBase?: string, signal?: AbortSignal): Promise<Response> {
    const multipart = body instanceof FormData;
    const send = customBase ? this.o.fetchImpl ?? customFetch : this.fetch;
    const res = await send((customBase ?? this.o.baseUrl()) + p, {
      method,
      headers: { Authorization: "Bearer " + key, ...(customBase ? {} : this.o.headers()), ...(body !== undefined && !multipart ? { "content-type": "application/json" } : {}) },
      body: multipart ? body : body !== undefined ? JSON.stringify(body) : undefined,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs), ...(customBase ? { redirect: "error" as const } : {}),
    });
    if (!res.ok) {
      const detail = await readResponseBytes(res, 64 * 1024).then((b) => JSON.parse(b.toString("utf8"))).catch(() => ({})) as { error?: { message?: string; code?: string } };
      const blocked = p.startsWith("/images/") ? imageModerationFailure(detail, res.headers.get("x-request-id")) : undefined;
      log.warn("media request rejected", { endpoint: p, status: res.status, code: detail.error?.code, requestId: blocked?.requestId ?? res.headers.get("x-request-id"), moderationStage: blocked?.stage });
      const msg = redactText(blocked?.message ?? String(detail.error?.message || `HTTP ${res.status}`)).split(key).join("***");
      throw new MediaError(blocked ? msg : detail.error?.code === "model_not_found" ? `这把 Key 不能用这个模型：${msg}` : `模型服务返回错误：${msg}`);
    }
    return res;
  }

  private async catalog(): Promise<Catalog> {
    if (this.catalogCache && Date.now() - this.catalogCache.at < CACHE_MS) return this.catalogCache.data;
    let data: Catalog = {};
    const url = this.o.pricingUrl?.();
    if (url) {
      try {
        const res = await this.fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
        if (res.ok) data = (await res.json()) as Catalog;
      } catch (e) {
        log.warn("pricing catalog unavailable", { message: (e as Error).message.slice(0, 200) });
      }
    }
    this.catalogCache = { at: Date.now(), data };
    return data;
  }

  /** 这把 Key 能用的图片 / 视频模型，按推荐顺序 */
  async available(key: string, kind: MediaKind): Promise<MediaModel[]> {
    const [res, catalog] = await Promise.all([this.call(key, "GET", `/models?scope=authorized&kind=${kind}`, undefined, 20_000), this.catalog()]);
    const body = (await res.json()) as { data?: Array<{ id?: string; kind?: string; image_route?: string }> };
    const entries = new Map((catalog.data ?? []).map((e) => [e.model_name, e]));
    const out: MediaModel[] = [];
    for (const m of body.data ?? []) {
      if (!m.id || (m.kind && m.kind !== kind)) continue;
      const route = kind === "video" ? "videos" : m.image_route === "gemini-generate-content" ? "gemini" : m.image_route === "images" ? "images" : undefined;
      if (!route) continue;
      const e = entries.get(m.id);
      const options = e?.media_options?.[kind];
      out.push({
        id: m.id,
        kind,
        route,
        options,
        requiresReference: options?.requires_reference === true,
        price: priceNote(e, catalog),
        cost: unitPrice(e, catalog),
        priority: typeof e?.display_priority === "number" ? e.display_priority : 1e9,
      });
    }
    return sortModels(out);
  }

  async models(botId: string, kind: MediaKind): Promise<MediaModel[]> {
    const custom: MediaModel[] = kind === "image" ? (this.o.customConnections?.() ?? []).flatMap((p) => p.imageModels.map((id) => ({
      id: p.id + "/" + id, source: p.id, kind: "image" as const, route: "images" as const,
      requiresReference: false, price: "", priority: 1e9,
    }))) : [];
    const key = this.o.keyFor(botId);
    if (!key) return custom;
    try { return [...await this.available(key, kind), ...custom]; }
    catch (e) { if (!custom.length) throw e; return custom; }
  }

  defaultId(kind: MediaKind, botId = ""): string {
    return (kind === "image" && botId ? this.o.imageModelFor?.(botId) : "") || this.o.defaults?.()[kind] || "";
  }

  /** media_models 工具：列出可用模型、默认模型、参数范围与参考价 */
  async listText(botId: string, kind: unknown): Promise<string> {
    const kinds: MediaKind[] = kind === "image" || kind === "video" ? [kind] : ["image", "video"];
    const blocks: string[] = [];
    for (const k of kinds) {
      const list = await this.models(botId, k);
      const name = k === "image" ? "图片" : "视频";
      if (!list.length) {
        blocks.push(`这把 Key 没有可用的${name}模型。`);
        continue;
      }
      const def = pickDefault(list, this.defaultId(k, botId));
      const lines = list.map((m) => `- ${m.id}${m === def ? "（默认）" : ""}${[m.price, optionsNote(m)].filter(Boolean).map((s) => ` — ${s}`).join("")}`);
      blocks.push(`可用的${name}模型（按推荐顺序）：\n${lines.join("\n")}`);
    }
    blocks.push("调用后直接生成；只在预计花费较高或机器人设成每次都问时，程序会先问用户。要用参考图、比例、分辨率、时长等参数时，先用 media_docs 读该模型的文档，按文档写 body。");
    return blocks.join("\n\n");
  }

  /** media_docs 工具：该模型在 docs.modelflare.dev 上的那一页（Markdown） */
  async docs(model: unknown): Promise<string> {
    const id = String(model ?? "").trim();
    if (!id) throw new MediaError("缺少 model");
    if (customModel(id)) {
      const connection = this.o.customConnections?.().find((p) => p.id === id.split("/")[0]);
      if (!connection?.imageModels.includes(upstreamCustomModel(id))) throw new MediaError("这个自定义生图模型已移除，请重新选择");
      return "自定义服务 " + connection.name + " 的 Images API：使用 generate_image，model 填 " + id +
        "。默认发送 POST /images/generations；body 可填 prompt、size、quality、n、output_format 等该服务支持的参数。不要填写 Key 或自行调用接口。" +
        "需要改图时 endpoint 填 edits，body.image 使用 workspace:相对路径，可用 body.mask；宿主按 multipart/form-data 上传。" +
        "参数能力与价格由服务决定，当前没有可靠的价格估算。返回的图片会保存到当前 Bot 工作区，再用 present 交付。";
    }
    if (!this.docsCache || Date.now() - this.docsCache.at > CACHE_MS) {
      const res = await this.fetch(`${this.docsUrl}/llms-full.txt`, { signal: AbortSignal.timeout(30_000) }).catch((e: Error) => {
        throw new MediaError(`读取文档失败：${e.message}`);
      });
      if (!res.ok) throw new MediaError(`读取文档失败（HTTP ${res.status}）`);
      this.docsCache = { at: Date.now(), text: await res.text() };
    }
    const text = docSection(this.docsCache.text, this.docsUrl, "image", id) || docSection(this.docsCache.text, this.docsUrl, "video", id);
    if (!text) throw new MediaError(`文档里没有 ${id} 的页面，模型列表见 ${this.docsUrl}/models/`);
    const cap = 24_000;
    return `${text.length > cap ? `${text.slice(0, cap)}\n…（已截断）` : text}\n\n---\n按上面的请求格式写 generate_* 工具的 body（不用写 model，也不要自己用 curl 调接口：你没有 Key，程序会代发）。本地文件写成 "workspace:相对路径"（换成 data URL）或 "workspace-base64:相对路径"（换成纯 Base64，例如 Gemini 的 inline_data.data）。`;
  }

  /** 解析这次要用的模型与确认时列出的其他选择 */
  async prepare(botId: string, op: string, args: Record<string, unknown>): Promise<MediaPlan> {
    if (op !== "image" && op !== "video") throw new MediaError(`未知操作 ${op}`);
    const kind: MediaKind = op;
    const prompt = String(args.prompt ?? "").trim();
    if (!prompt) throw new MediaError("缺少 prompt");
    const body = parseBody(args.body);
    const all = await this.models(botId, kind);
    const name = String(args.model ?? "").trim();
    const configured = this.defaultId(kind, botId);
    const selected = name || configured;
    if (customModel(selected) && !all.some((m) => m.id === selected)) throw new MediaError("已选的自定义生图模型不可用，请重新选择服务和模型");
    if (!all.length && !this.o.keyFor(botId)) throw new MediaError("还没有连接模型服务，请先添加 API 地址和 Key");
    if (!all.length) throw new MediaError(kind === "image" ? "这把 Key 没有可用的图片模型" : "这把 Key 没有可用的视频模型");
    const def = pickDefault(all, configured)!;
    const model = name ? all.find((m) => m.id === name) : def;
    if (!model) throw new MediaError(`没有这个模型：${name}。可用：${all.map((m) => m.id).join("、")}`);
    const hasRefs = /"workspace(-base64)?:|"https?:\/\/|"data:/.test(JSON.stringify(body ?? {}));
    const candidates = [def, ...all].filter((m, i, a) => m !== model && a.indexOf(m) === i && (hasRefs || !m.requiresReference)).slice(0, 3);
    const params = describeBody(body) || [typeof args.size === "string" ? args.size : "", Number(args.seconds) > 0 ? t("media.seconds", { n: String(args.seconds) }) : ""].filter(Boolean).join(" · ");
    const summary = [
      t("media.summaryPrompt", { prompt: prompt.length > 120 ? `${prompt.slice(0, 120)}…` : prompt }),
      params && t("media.summaryParams", { params }),
      model.price && t("media.summaryPrice", { price: model.price }),
    ]
      .filter(Boolean)
      .join("\n");
    return { kind, model, default: def, candidates, all, custom: !!body, summary, estimate: estimateUsd(model, body, args) };
  }

  /** 用确定下来的模型生成，返回给模型的一段文字 */
  async execute(botId: string, model: MediaModel, args: Record<string, unknown>): Promise<string> {
    const prompt = String(args.prompt ?? "").trim();
    const body = parseBody(args.body);
    const resolved = body ? (this.inline(botId, body) as Record<string, unknown>) : undefined;
    return model.kind === "image" ? (await this.image(botId, model, prompt, resolved, args)).text : this.video(botId, model, prompt, resolved, args);
  }

  /** 把请求体里的 "workspace:路径" 换成 data URL、"workspace-base64:路径" 换成纯 Base64；只认工作区里的文件 */
  private inline(botId: string, v: unknown): unknown {
    if (typeof v === "string") {
      const m = FILE_REF.exec(v);
      if (!m) return v;
      const file = this.workspaceFile(botId, m[2].trim());
      const data = fs.readFileSync(file);
      const mime = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
      return m[1] ? data.toString("base64") : `data:${mime};base64,${data.toString("base64")}`;
    }
    if (Array.isArray(v)) return v.map((x) => this.inline(botId, x));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.inline(botId, x)]));
    return v;
  }

  private workspaceFile(botId: string, rel: string): string {
    const root = fs.realpathSync(this.o.workspace(botId));
    let real: string;
    try {
      real = fs.realpathSync(path.resolve(root, rel));
    } catch {
      throw new MediaError(`工作区里没有这个文件：${rel}`);
    }
    if (real !== root && !real.startsWith(root + path.sep)) throw new MediaError(`只能引用工作区里的文件：${rel}`);
    const st = fs.statSync(real);
    if (!st.isFile()) throw new MediaError(`不是文件：${rel}`);
    if (st.size > MAX_REFERENCE_BYTES) throw new MediaError(`参考素材太大（${rel}，上限 20 MB）`);
    return real;
  }

  private save(botId: string, kind: MediaKind, data: Buffer, mime: string): string {
    const dir = path.join(this.o.workspace(botId), "media");
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
    const ext = EXT[mime.split(";")[0].trim()] ?? (kind === "image" ? "png" : "mp4");
    let name = `${kind}-${stamp}.${ext}`;
    for (let i = 2; fs.existsSync(path.join(dir, name)); i++) name = `${kind}-${stamp}-${i}.${ext}`;
    fs.writeFileSync(path.join(dir, name), data);
    return `media/${name}`;
  }

  /** 结果地址不带我们的 Key 去取（通常是对象存储的签名地址） */
  private async download(url: string, signal?: AbortSignal): Promise<{ data: Buffer; mime: string }> {
    if (!/^https:\/\//i.test(url)) throw new MediaError("结果地址无效");
    const res = await this.fetch(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(300_000)]) : AbortSignal.timeout(300_000) });
    if (!res.ok) throw new MediaError(`下载结果失败（HTTP ${res.status}）`);
    return this.readBody(res);
  }

  private async readBody(res: Response): Promise<{ data: Buffer; mime: string }> {
    try {
      const data = await readResponseBytes(res, MAX_BYTES);
      return { data, mime: res.headers.get("content-type") || "" };
    } catch (e) {
      if (e instanceof ResponseTooLargeError) throw new MediaError("结果文件过大");
      throw e;
    }
  }

  private async image(botId: string, model: MediaModel, prompt: string, body: Record<string, unknown> | undefined, args: Record<string, unknown>, signal?: AbortSignal): Promise<ImageGenerationResult> {
    signal?.throwIfAborted();
    const connection = model.source ? this.o.customConnections?.().find((p) => p.id === model.source) : undefined;
    if (model.source && !connection) throw new MediaError("已选的自定义服务已断开，请重新连接");
    const key = connection?.key ?? this.key(botId);
    const upstream = connection ? upstreamCustomModel(model.id) : model.id;
    const files: string[] = [];
    let res: Response;
    if (model.route === "gemini") {
      const req = body ? withoutModel(body) : { contents: [{ role: "user", parts: [{ text: prompt }] }] };
      res = await this.call(key, "POST", "/models/" + encodeURIComponent(upstream) + ":generateContent", req, 300_000, undefined, signal);
    } else {
      const size = typeof args.size === "string" && /^\d{2,5}x\d{2,5}$/.test(args.size) ? args.size : undefined;
      const req = body ? { ...body, model: upstream, prompt: body.prompt ?? prompt } : { model: upstream, prompt, ...(size ? { size } : {}) };
      const edits = args.endpoint === "edits";
      let payload: unknown = req;
      if (edits && connection) {
        const form = new FormData();
        for (const [name, value] of Object.entries(req)) {
          if ((name === "image" || name === "mask") && value) {
            const images = Array.isArray(value) ? value : [value];
            for (const [index, image] of images.entries()) {
              const match = typeof image === "string" ? /^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(image) : null;
              if (!match) throw new MediaError("改图素材请使用 workspace:工作区相对路径");
              const data = Buffer.from(match[2], "base64");
              form.append(name === "image" && images.length > 1 ? "image[]" : name, new Blob([data], { type: match[1] }), name + index + "." + (EXT[match[1]] ?? "png"));
            }
          } else if (value !== undefined) form.append(name, typeof value === "object" ? JSON.stringify(value) : String(value));
        }
        if (!form.has("image") && !form.has("image[]")) throw new MediaError("改图需要 body.image 参考图");
        payload = form;
      }
      res = await this.call(key, "POST", edits ? "/images/edits" : "/images/generations", payload, 300_000, connection?.baseUrl, signal);
    }
    // One paid request only. Decode JSON, SSE, base64, data URLs and signed image URLs.
    let output: unknown;
    try { output = imagePayload((await this.readBody(res)).data.toString("utf8"), res.headers.get("x-request-id")); }
    catch (e) { throw new MediaError(redactText((e as Error).message).split(key).join("***")); }
    signal?.throwIfAborted();
    for (const source of imageSources(output)) {
      const inline = /^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(source);
      if (inline) {
        const data = Buffer.from(inline[2], "base64");
        if (!data.length || data.length > MAX_BYTES) throw new MediaError("图片结果大小无效");
        files.push(this.save(botId, "image", data, imageMime(data)));
      } else {
        const data = await this.download(source, signal);
        files.push(this.save(botId, "image", data.data, imageMime(data.data)));
      }
    }
    if (!files.length) throw new MediaError(model.id + " 没有返回图片");
    log.info("image generated", { bot: botId, model: model.id, files: files.length });
    return { model: model.id, files, text: "已用 " + model.id + " 生成 " + files.length + " 张图片，保存在工作区：" + files.join("、") + "。要发给用户，请用 present 工具交付这些文件。" };
  }

  private async video(botId: string, model: MediaModel, prompt: string, body: Record<string, unknown> | undefined, args: Record<string, unknown>): Promise<string> {
    const key = this.key(botId);
    const seconds = Number(args.seconds);
    const size = typeof args.size === "string" && /^\d{2,5}x\d{2,5}$/.test(args.size) ? args.size : undefined;
    const req = body
      ? { ...body, model: model.id }
      : { model: model.id, prompt, ...(Number.isFinite(seconds) && seconds > 0 ? { seconds: String(Math.round(seconds)) } : {}), ...(size ? { size } : {}) };
    const created = (await (await this.call(key, "POST", "/videos", req)).json()) as { id?: string; task_id?: string };
    const id = created.id || created.task_id;
    if (!id) throw new MediaError("Modelflare 没有返回视频任务编号");
    const deadline = Date.now() + (this.o.videoTimeoutMs ?? 20 * 60_000);
    for (;;) {
      const t = (await (await this.call(key, "GET", `/videos/${encodeURIComponent(id)}`, undefined, 30_000)).json()) as {
        status?: string;
        error?: { message?: string } | null;
        error_message?: string;
      };
      if (t.status === "completed") break;
      if (t.status === "failed") throw new MediaError(`视频生成失败：${t.error?.message || t.error_message || "未知原因"}`);
      if (Date.now() > deadline) throw new MediaError(`视频任务 ${id} 超时还没完成，可以稍后再试`);
      await new Promise((r) => setTimeout(r, this.o.pollMs ?? 5000));
    }
    const content = await this.call(key, "GET", `/videos/${encodeURIComponent(id)}/content`, undefined, 600_000);
    const d = await this.readBody(content);
    const file = this.save(botId, "video", d.data, d.mime || "video/mp4");
    log.info("video generated", { bot: botId, model: model.id });
    return `已用 ${model.id} 生成视频，保存在工作区：${file}。要发给用户，请用 present 工具交付这个文件。`;
  }
}

/** body 可以是对象，也可以是 JSON 文本（有的模型会把它写成字符串） */
function parseBody(v: unknown): Record<string, unknown> | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  let o = v;
  if (typeof v === "string") {
    try {
      o = JSON.parse(v);
    } catch {
      throw new MediaError("body 不是合法的 JSON");
    }
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) throw new MediaError("body 必须是 JSON 对象");
  return o as Record<string, unknown>;
}

function withoutModel(body: Record<string, unknown>): Record<string, unknown> {
  const { model: _model, ...rest } = body;
  return rest;
}
