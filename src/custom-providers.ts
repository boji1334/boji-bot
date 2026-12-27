/** User-owned OpenAI-compatible connections. Only metadata goes in SQLite; keys stay in the isolated gateway configuration. */
import { createHash, randomUUID } from "node:crypto";
import { customFetch } from "./custom-fetch.js";
import { readResponseBytes, ResponseTooLargeError } from "./http-body.js";
import { registerSecret } from "./log.js";

export type CustomApi = "openai" | "openai-response";
export interface CustomProvider {
  id: string;
  name: string;
  baseUrl: string;
  api: CustomApi;
  models: string[];
  imageModels: string[];
  /** Full discovery catalog, independent of the enabled subset and model capability. */
  catalogModels?: string[];
  /** Image-capability hints for the full catalog, including models not currently enabled. */
  catalogImageModels?: string[];
  manualModels?: string[];
}
export interface CustomProviderView extends CustomProvider { connected: boolean; keyTail: string }
export interface CustomProviderInput {
  id?: string;
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  api?: CustomApi;
  /** Explicit model IDs also support endpoints that omit /models. */
  manualModels?: string[];
  /** Choose a subset; legacy creates enable all, while partial updates preserve existing choices. */
  selectedModels?: string[];
  imageModels?: string[];
}
export interface CustomGateway {
  providerKey(id: string): string;
  connectCustom(provider: CustomProvider, apiKey: string): Promise<void>;
  removeCustom(id: string): Promise<void>;
}
interface KV { getKV(key: string): string | undefined; setKV(key: string, value: string): void }
const STORE_KEY = "custom.providers.v1";
const CODEX_CATALOG_VERSION = "0.177.0";
const FAST_CATALOG_TIMEOUT_MS = 6_000;
const FAST_CATALOG_MAX_STALE_MS = 24 * 60 * 60_000;
export const customModel = (id: string) => /^custom-[a-f0-9]{24}\//.test(id);
export const upstreamCustomModel = (id: string) => customModel(id) ? id.slice(id.indexOf("/") + 1) : id;
const ids = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  if (value.length > 2000) throw new Error("模型数量超过 2000，请减少模型列表");
  return [...new Set(value.map(String).map((v) => v.trim()).filter((v) => v && v.length <= 200 && !/[\x00-\x1f]/.test(v)))];
};
export function normalizeCustomUrl(value: unknown): string {
  let url: URL;
  try { url = new URL(String(value ?? "").trim()); } catch { throw new Error("请填写完整的 API Base URL"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("API 地址需为 HTTP(S) 基址，不含账号、查询参数或片段");
  // Preserve arbitrary version/path prefixes; never append a second /v1.
  return url.toString().replace(/\/+$/, "");
}
export const defaultImageModels = (models: string[]) => models.filter((id) => /(?:^|\/)(?:gpt-image(?:[-.]|$)|dall-e(?:[-.]|$))/i.test(id));

/** Only inspect output capabilities: vision/image input alone does not mean image generation. */
export function discoveredImageModels(rows: unknown[]): string[] {
  return ids(rows.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const row = value as Record<string, any>;
    if (typeof row.id !== "string") return [];
    const outputs = row.output_modalities ?? row.modalities?.output ?? row.architecture?.output_modalities;
    const endpoints = row.supported_endpoint_types;
    const image = (Array.isArray(outputs) && outputs.includes("image")) || row.capabilities?.image_generation === true ||
      (Array.isArray(endpoints) && endpoints.some((v: unknown) => ["images", "image-generation", "image_generation"].includes(String(v)))) ||
      ["image", "image-generation", "image_generation"].includes(row.type);
    return image || defaultImageModels([row.id]).length ? [row.id] : [];
  }));
}

function advertisesFast(row: Record<string, unknown>): boolean {
  const tiers = row.service_tiers ?? row.serviceTiers;
  const legacy = row.additional_speed_tiers ?? row.additionalSpeedTiers;
  const fast = (id: unknown) => id === "priority" || id === "fast";
  return Array.isArray(tiers) && tiers.length > 0
    ? tiers.some(tier => fast(tier?.id))
    : Array.isArray(legacy) && legacy.some(fast);
}

export class CustomProviders {
  private providers: CustomProvider[];
  private saving: Promise<unknown> = Promise.resolve();
  private readonly fastCatalogs = new WeakMap<CustomProvider, {
    credentialHash: string; checkedAt: number; models: string[];
  }>();
  constructor(private kv: KV, private gateway: CustomGateway | undefined, private request: typeof fetch = customFetch) {
    this.providers = JSON.parse(kv.getKV(STORE_KEY) || "[]");
    if (!Array.isArray(this.providers)) throw new Error("自定义服务配置格式错误");
  }
  list(): CustomProviderView[] {
    return this.providers.map((p) => {
      const key = this.gateway?.providerKey(p.id) ?? "";
      return { ...p, models: [...p.models], imageModels: [...p.imageModels], ...(p.catalogModels ? { catalogModels: [...p.catalogModels] } : {}), ...(p.catalogImageModels ? { catalogImageModels: [...p.catalogImageModels] } : {}), connected: !!key, keyTail: key.slice(-4) };
    });
  }
  get(id: string): CustomProvider | undefined { return this.providers.find((p) => p.id === id); }
  apiFor(model: string): CustomApi | undefined { return customModel(model) ? this.get(model.split("/")[0])?.api : undefined; }
  isImage(model: string): boolean {
    return customModel(model) && !!this.get(model.split("/")[0])?.imageModels.includes(upstreamCustomModel(model));
  }
  /** All enabled choices, including image-only services; no credential or catalog-only model is exposed. */
  enabledModels(): string[] {
    return this.list().filter((p) => p.connected).flatMap((p) => ids([...p.models, ...p.imageModels]).map((id) => p.id + "/" + id));
  }
  modelKind(model: string): "chat" | "image" | "unavailable" | undefined {
    if (!customModel(model)) return undefined;
    const p = this.get(model.split("/")[0]);
    if (!p || !this.gateway?.providerKey(p.id)) return "unavailable";
    const id = upstreamCustomModel(model);
    return p.imageModels.includes(id) ? "image" : p.models.includes(id) ? "chat" : "unavailable";
  }
  /** Codex asks for a versioned catalog. An ordinary /models listing can omit the tier. */
  async fastModels(): Promise<{ models: string[]; incomplete: boolean }> {
    const version = process.env.AMB_CODEX_BIN?.match(/[\\/]codex-versions[\\/](\d+\.\d+\.\d+)[\\/]/)?.[1] ?? CODEX_CATALOG_VERSION;
    const results = await Promise.all(this.providers.filter(p => p.models.length).flatMap(p => {
      const key = this.gateway?.providerKey(p.id);
      return key ? [this.readFastModels(p, key, version)] : [];
    }));
    return {
      models: results.flatMap(result => result.models),
      incomplete: results.some(result => result.incomplete),
    };
  }
  private async readFastModels(provider: CustomProvider, key: string, version: string) {
    const models = await this.requestFastModels(provider, key, version).catch(() => null);
    if (this.get(provider.id) !== provider || this.gateway?.providerKey(provider.id) !== key) {
      return { models: [], incomplete: true };
    }
    const credentialHash = createHash("sha256").update(key).digest("hex");
    const now = Date.now();
    if (models !== null) {
      this.fastCatalogs.set(provider, { credentialHash, checkedAt: now, models });
      return { models, incomplete: false };
    }
    // A failed refresh leaves the most recent confirmation valid for this connection.
    const previous = this.fastCatalogs.get(provider);
    const valid = previous?.credentialHash === credentialHash && now - previous.checkedAt < FAST_CATALOG_MAX_STALE_MS;
    return { models: valid ? previous.models : [], incomplete: true };
  }
  private async requestFastModels(provider: CustomProvider, key: string, version: string): Promise<string[]> {
    const response = await this.request(provider.baseUrl + "/models?client_version=" + version, {
      headers: { Authorization: "Bearer " + key, Accept: "application/json" },
      redirect: "error", signal: AbortSignal.timeout(FAST_CATALOG_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Codex model catalog HTTP " + response.status);
    }
    const catalog = JSON.parse((await readResponseBytes(response, 2 * 1024 * 1024)).toString("utf8"));
    const rows = catalog?.data ?? catalog?.models;
    if (!Array.isArray(rows)) throw new Error("Invalid Codex model catalog");
    const images = new Set([...provider.imageModels, ...discoveredImageModels(rows)]);
    const enabled = new Set(provider.models.filter(id => !images.has(id)));
    return rows.flatMap(row => {
      const id = row?.id ?? row?.slug;
      return enabled.has(id) && !defaultImageModels([id]).length && advertisesFast(row) ? [provider.id + "/" + id] : [];
    });
  }
  mediaConnections() {
    return this.providers.flatMap((p) => {
      const key = this.gateway?.providerKey(p.id);
      return key && p.imageModels.length ? [{ id: p.id, name: p.name, baseUrl: p.baseUrl, key, imageModels: [...p.imageModels] }] : [];
    });
  }
  private connection(input: CustomProviderInput) {
    if (!this.gateway) throw new Error("请使用内置网关模式管理自定义服务");
    const previous = input.id ? this.get(input.id) : undefined;
    if (input.id && !previous) throw new Error("自定义服务不存在");
    const baseUrl = normalizeCustomUrl(input.baseUrl ?? previous?.baseUrl);
    const provided = String(input.apiKey ?? "").trim();
    if (previous && previous.baseUrl !== baseUrl && !provided) throw new Error("修改 API 地址后，请重新填写 Key");
    const key = provided || (previous ? this.gateway.providerKey(previous.id) : "");
    if (!key || /[\r\n]/.test(key)) throw new Error("请填写有效的 API Key");
    registerSecret(key);
    return { previous, baseUrl, key };
  }
  async discover(input: CustomProviderInput): Promise<{ baseUrl: string; models: string[]; imageModels: string[]; manual: boolean }> {
    const { baseUrl, key, previous } = this.connection(input);
    const manual = ids(input.manualModels ?? previous?.manualModels);
    // Probe the exact URL first. A bare origin can also resolve to the conventional /v1 API.
    const bases = new URL(baseUrl).pathname === "/" ? [baseUrl, baseUrl + "/v1"] : [baseUrl];
    for (const [index, candidate] of bases.entries()) {
      const response = await this.request(candidate + "/models", {
        headers: { Authorization: "Bearer " + key, Accept: "application/json" },
        redirect: "error", signal: AbortSignal.timeout(30_000),
      });
      const absent = [404, 405, 501].includes(response.status);
      if (absent && index < bases.length - 1) { await response.body?.cancel(); continue; }
      if (absent && manual.length) { await response.body?.cancel(); return { baseUrl: candidate, models: manual, imageModels: ids([...defaultImageModels(manual), ...(previous?.catalogImageModels ?? previous?.imageModels ?? [])]).filter((id) => manual.includes(id)), manual: true }; }
      if (!response.ok) { await response.body?.cancel(); throw new Error("读取模型列表失败（HTTP " + response.status + "）"); }
      let text: string;
      try { text = (await readResponseBytes(response, 2 * 1024 * 1024)).toString("utf8"); }
      catch (e) { if (e instanceof ResponseTooLargeError) throw new Error("模型列表响应过大"); throw e; }
      let result: any;
      try { result = JSON.parse(text); } catch {
        if (index < bases.length - 1 && /^\s*</.test(text)) continue;
        throw new Error("模型列表返回的不是 JSON");
      }
      if (!Array.isArray(result?.data)) throw new Error("模型列表需包含 data 数组");
      const models = ids([...result.data.map((m: any) => m?.id).filter((v: unknown) => typeof v === "string"), ...manual]);
      if (!models.length) throw new Error("这个接口尚未列出模型，可填写手动模型 ID");
      const imageModels = ids([...discoveredImageModels(result.data), ...defaultImageModels(manual), ...(previous?.catalogImageModels ?? previous?.imageModels ?? [])]).filter((id) => models.includes(id));
      return { baseUrl: candidate, models, imageModels, manual: false };
    }
    throw new Error("请填写模型 API 的完整基址");
  }
  save(input: CustomProviderInput): Promise<CustomProviderView[]> {
    // Serialize saves/removals so an older request cannot overwrite a newer key or URL.
    const next = this.saving.catch(() => undefined).then(async () => {
      const { previous, key } = this.connection(input);
      const name = String(input.name ?? previous?.name ?? "自定义服务").trim().slice(0, 80);
      if (!name) throw new Error("请填写服务名称");
      const api = input.api ?? previous?.api ?? "openai";
      if (api !== "openai" && api !== "openai-response") throw new Error("请选择 Chat Completions 或 Responses 接口");
      const catalog = await this.discover(input);
      // The gateway rejects duplicate credentials. Keep source identities separate and point
      // the user to the existing connection rather than partially creating a second provider.
      if (this.providers.some((p) => p.id !== previous?.id && p.baseUrl === catalog.baseUrl && this.gateway!.providerKey(p.id) === key)) {
        throw new Error("此 URL 和 Key 已保存，请编辑已有的模型服务");
      }
      const imageCandidates = ids(input.imageModels ?? [...catalog.imageModels, ...(previous?.imageModels ?? [])]);
      const all = ids([...catalog.models, ...imageCandidates]);
      if (input.selectedModels !== undefined && !Array.isArray(input.selectedModels)) throw new Error("请选择有效的模型列表");
      const priorSelection = previous?.catalogModels ? ids([...previous.models, ...previous.imageModels, ...ids(input.imageModels)]) : all;
      const selected = input.selectedModels === undefined ? priorSelection : ids(input.selectedModels);
      if (!selected.length) throw new Error("请至少选择一个模型");
      const available = new Set(all);
      if (selected.some((model) => !available.has(model))) throw new Error("所选模型已不在模型列表中，请重新读取；未列出的模型可先填写手动模型 ID");
      const enabled = new Set(selected);
      const imageModels = imageCandidates.filter((model) => enabled.has(model));
      const images = new Set(imageModels);
      const provider: CustomProvider = {
        id: previous?.id ?? "custom-" + randomUUID().replace(/-/g, "").slice(0, 24), name, baseUrl: catalog.baseUrl, api,
        models: selected.filter((m) => !images.has(m)), imageModels, catalogModels: all, catalogImageModels: ids([...catalog.imageModels, ...imageCandidates]), manualModels: ids(input.manualModels ?? previous?.manualModels),
      };
      await this.gateway!.connectCustom(provider, key);
      const updated = previous ? this.providers.map((p) => p.id === provider.id ? provider : p) : [...this.providers, provider];
      this.kv.setKV(STORE_KEY, JSON.stringify(updated));
      this.providers = updated;
      return this.list();
    });
    this.saving = next;
    return next;
  }
  remove(id: string): Promise<void> {
    const next = this.saving.catch(() => undefined).then(async () => {
      if (!this.get(id)) throw new Error("自定义服务不存在");
      if (!this.gateway) throw new Error("请使用内置网关模式管理自定义服务");
      await this.gateway.removeCustom(id);
      const updated = this.providers.filter((p) => p.id !== id);
      this.kv.setKV(STORE_KEY, JSON.stringify(updated));
      this.providers = updated;
    });
    this.saving = next;
    return next;
  }
}
