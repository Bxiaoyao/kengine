import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { basename } from "node:path";
import { domainToASCII } from "node:url";
import { z } from "zod";
import type { Config } from "../config.js";
import { DEFAULT_LOW_QUALITY_DOMAINS } from "../pipeline/filter.js";
import type { ItemType, RawCandidate } from "../schemas/index.js";
import type { Telemetry } from "../telemetry.js";
import { normalizedDate } from "./article.js";
import { MAX_DOCUMENT_BYTES, publicUrl, serviceJson, serviceText } from "./http.js";

export interface SearchInput {
  query: string;
  limit: number;
  intent?: ItemType;
  after?: string;
  includeDomains?: readonly string[];
  excludeDomains?: readonly string[];
  anyTime?: boolean;
  stage?: string;
}

export interface SearchAdapter {
  name: string;
  search(input: SearchInput): Promise<RawCandidate[]>;
}

const items = z.array(z.unknown());
const resultUrl = z.string().trim().min(1);
const optionalString = z.string().nullish();

function candidateUrl(value: string): string | undefined {
  try {
    return publicUrl(value).href;
  } catch {
    return undefined;
  }
}

function limitResults(limit: number, max: number): number {
  return Number.isFinite(limit) ? Math.max(0, Math.min(max, Math.floor(limit))) : 0;
}

function dateOnly(value: string | undefined): string | undefined {
  return /^\d{4}-\d{2}-\d{2}$/u.test(value ?? "") ? normalizedDate(value)?.slice(0, 10) : undefined;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function searchQuery(query: string): string {
  return query.replace(/(?:^|\s)after:\d{4}-\d{2}-\d{2}(?=\s|$)/gu, " ").trim();
}

const githubStopwords = new Set([
  "a", "an", "and", "case", "for", "from", "how", "in", "of", "on", "open", "or", "result", "results",
  "source", "study", "the", "to", "using", "via", "with",
]);
const githubPriority = ["agent", "benchmark", "evaluation", "reproducibility", "failure", "classification", "harness", "wilson"];

/** GitHub search rejects Chinese exclusion words and returns nothing for a long AND of generic words. */
export function githubSearchQuery(query: string): string {
  const cleaned = searchQuery(query)
    .replace(/(?:^|\s)-?(?:is|visibility|pushed|archived):[^\s]+/giu, " ")
    .replace(/(?:^|\s)-[^\s]*[\u4e00-\u9fff][^\s]*/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const token of cleaned.split(" ")) {
    const key = token.toLowerCase();
    if (githubStopwords.has(key) || /[\u4e00-\u9fff]/u.test(token) || seen.has(key)) continue;
    seen.add(key);
    tokens.push(token);
  }
  if (tokens.length <= 3) return tokens.join(" ");
  const ranked = [
    ...githubPriority.flatMap((term) => tokens.filter((token) => token.toLowerCase() === term)),
    ...tokens.filter((token) => !githubPriority.includes(token.toLowerCase())),
  ];
  return ranked.slice(0, 3).join(" ");
}

function transientSearchFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /timeout|aborted|AbortError|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|socket|HTTP (?:429|5\d\d)\b/iu.test(message);
}

async function serviceJsonWithRetry(endpoint: string, options: RequestInit, timeoutMs: number): Promise<unknown> {
  try {
    return await serviceJson(endpoint, options, timeoutMs);
  } catch (error) {
    if (!transientSearchFailure(error)) throw error;
    return serviceJson(endpoint, options, timeoutMs);
  }
}

/** Default Bocha exclusions for known low-quality SEO aggregates. */
export const BOCHA_DEFAULT_SITE_EXCLUDES = ["php.cn"] as const;

function normalizedSearchDomains(domains: readonly string[] = []): string[] {
  const hosts = new Set<string>();
  for (const domain of domains) {
    const value = domain.trim().replace(/^\.|\.$/gu, "");
    if (!/^[\p{L}\p{M}\p{N}.\u3002\uFF0E\uFF61-]+$/u.test(value)) continue;
    const host = domainToASCII(value).toLowerCase();
    if (host.length > 253 || !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/u.test(host)) continue;
    hosts.add(host);
  }
  return [...hosts];
}

export function withBochaSiteExcludes(
  query: string,
  domains: readonly string[] = BOCHA_DEFAULT_SITE_EXCLUDES,
): string {
  return withSiteExcludes(searchQuery(query), normalizedSearchDomains(domains));
}

function withSiteExcludes(query: string, domains: readonly string[]): string {
  if (!query || !domains.length) return query;
  const flags = new Set(query.toLowerCase().split(/\s+/u));
  const exclusions = domains.map((host) => `-site:${host}`).filter((flag) => !flags.has(flag));
  return [query, ...exclusions].join(" ");
}

abstract class WebSearchAdapter implements SearchAdapter {
  abstract readonly name: keyof Config["search"];
  abstract search(input: SearchInput): Promise<RawCandidate[]>;

  constructor(protected readonly config: Config, protected readonly telemetry: Telemetry) {}

  protected async searchService<T>(
    input: SearchInput,
    endpoint: string,
    headers: Record<string, string>,
    body: Record<string, unknown>,
    parse: (value: unknown) => T,
  ): Promise<T> {
    return this.telemetry.track({
      kind: "search",
      provider: this.name,
      stage: input.stage ?? "acquisition",
      cnyPerThousandRequests: this.config.search[this.name].cnyPerThousandRequests,
    }, async () => parse(await serviceJsonWithRetry(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }, this.config.fetchTimeoutMs)));
  }
}

const tavilyResult = z.object({
  url: resultUrl,
  title: optionalString,
  content: optionalString,
  raw_content: optionalString,
  published_date: optionalString,
});
const tavilyResponse = z.object({ results: items });

export class TavilyAdapter extends WebSearchAdapter {
  readonly name = "tavily";

  async search(input: SearchInput): Promise<RawCandidate[]> {
    const limit = limitResults(input.limit, 20);
    const { apiKey } = this.config.search.tavily;
    if (!limit || !apiKey) return [];
    const after = input.anyTime ? undefined : dateOnly(input.after);
    const query = searchQuery(input.query);
    const includeDomains = normalizedSearchDomains(input.includeDomains).slice(0, 300);
    const excludeDomains = normalizedSearchDomains(input.excludeDomains).slice(0, 150);
    if (!query || (input.includeDomains?.length && !includeDomains.length)) return [];
    return this.searchService(input, "https://api.tavily.com/search", { authorization: `Bearer ${apiKey}` }, {
      query,
      search_depth: "basic",
      max_results: limit,
      include_raw_content: "markdown",
      include_published_date: true,
      ...(includeDomains.length ? { include_domains: includeDomains } : {}),
      ...(excludeDomains.length ? { exclude_domains: excludeDomains } : {}),
      ...(after ? { start_date: after } : input.anyTime ? {} : { time_range: "year" }),
    }, (response) => tavilyResponse.parse(response).results.flatMap((value): RawCandidate[] => {
      const result = tavilyResult.safeParse(value);
      if (!result.success) return [];
      const row = result.data;
      const url = candidateUrl(row.url);
      if (!url) return [];
      return [{
        url,
        title: row.title?.trim() || url,
        snippet: row.content?.trim() ?? "",
        source_adapter: this.name,
        raw_content: row.raw_content?.trim() || undefined,
        published_at: normalizedDate(row.published_date),
      }];
    }).slice(0, limit));
  }
}

const bochaResult = z.object({
  url: resultUrl,
  name: optionalString,
  snippet: optionalString,
  summary: optionalString,
  datePublished: optionalString,
});
const bochaResponse = z.object({
  code: z.number(),
  data: z.object({ webPages: z.object({ value: items }).nullish() }).nullish(),
});

export class BochaAdapter extends WebSearchAdapter {
  readonly name = "bocha";

  constructor(config: Config, telemetry: Telemetry, private readonly excludedDomains: readonly string[] = BOCHA_DEFAULT_SITE_EXCLUDES) {
    super(config, telemetry);
  }

  async search(input: SearchInput): Promise<RawCandidate[]> {
    const limit = limitResults(input.limit, 50);
    const { apiKey } = this.config.search.bocha;
    if (!limit || !apiKey) return [];
    const after = input.anyTime ? undefined : dateOnly(input.after);
    const includeDomains = normalizedSearchDomains(input.includeDomains).slice(0, 100);
    const excludeDomains = normalizedSearchDomains([...this.excludedDomains, ...(input.excludeDomains ?? [])]).slice(0, 100);
    const query = withSiteExcludes(searchQuery(input.query), excludeDomains);
    if (!query || (input.includeDomains?.length && !includeDomains.length)) return [];
    return this.searchService(input, "https://api.bocha.cn/v1/web-search", { authorization: `Bearer ${apiKey}` }, {
      query,
      count: limit,
      summary: true,
      freshness: after ? `${after}..${today()}` : input.anyTime ? "noLimit" : "oneYear",
      ...(includeDomains.length ? { include: includeDomains.join("|") } : {}),
      ...(excludeDomains.length ? { exclude: excludeDomains.join("|") } : {}),
    }, (response) => {
      const { code, data } = bochaResponse.parse(response);
      if (code !== 200) throw new Error(`博查 API 状态码 ${code}`);
      return (data?.webPages?.value ?? []).flatMap((value): RawCandidate[] => {
        const result = bochaResult.safeParse(value);
        if (!result.success) return [];
        const row = result.data;
        const url = candidateUrl(row.url);
        if (!url) return [];
        return [{
          url,
          title: row.name?.trim() || url,
          snippet: row.summary?.trim() || row.snippet?.trim() || "",
          source_adapter: this.name,
          published_at: normalizedDate(row.datePublished),
        }];
      }).slice(0, limit);
    });
  }
}

const serperResult = z.object({
  link: resultUrl,
  title: optionalString,
  snippet: optionalString,
  date: optionalString,
});
const serperResponse = z.object({ organic: items.optional().default([]) });

export class SerperAdapter extends WebSearchAdapter {
  readonly name = "serper";

  async search(input: SearchInput): Promise<RawCandidate[]> {
    const limit = limitResults(input.limit, 20);
    const { apiKey } = this.config.search.serper;
    if (!limit || !apiKey) return [];
    const after = input.anyTime ? undefined : dateOnly(input.after);
    const includeDomains = normalizedSearchDomains(input.includeDomains);
    const excludeDomains = normalizedSearchDomains(input.excludeDomains);
    const baseQuery = withSiteExcludes(searchQuery(input.query), excludeDomains);
    if (!baseQuery || (input.includeDomains?.length && !includeDomains.length)) return [];
    const datedQuery = after ? `${baseQuery} after:${after}` : baseQuery;
    // Repeat the query and exclusions in each branch to keep them in scope without grouping syntax.
    const query = includeDomains.length
      ? includeDomains.map((host) => `${datedQuery} site:${host}`).join(" OR ")
      : datedQuery;
    return this.searchService(input, "https://google.serper.dev/search", { "x-api-key": apiKey }, {
      q: query,
      gl: "cn",
      hl: "zh-cn",
      num: limit,
      ...(!after && !input.anyTime ? { tbs: "qdr:y" } : {}),
    }, (response) => serperResponse.parse(response).organic.flatMap((value): RawCandidate[] => {
      const result = serperResult.safeParse(value);
      if (!result.success) return [];
      const row = result.data;
      const url = candidateUrl(row.link);
      if (!url) return [];
      return [{
        url,
        title: row.title?.trim() || url,
        snippet: row.snippet?.trim() ?? "",
        source_adapter: this.name,
        published_at: normalizedDate(row.date),
      }];
    }).slice(0, limit));
  }
}

const githubRepository = z.object({
  full_name: z.string().regex(/^[\w.-]+\/[\w.-]+$/u),
  html_url: resultUrl,
  private: z.literal(false),
  description: optionalString,
  stargazers_count: z.number().int().nonnegative().optional(),
  updated_at: optionalString,
  created_at: optionalString,
});
const githubResponse = z.object({ items });

export class GitHubAdapter implements SearchAdapter {
  readonly name = "github";

  constructor(
    private readonly config: Config,
    private readonly telemetry: Telemetry,
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  async search(input: SearchInput): Promise<RawCandidate[]> {
    const limit = limitResults(input.limit, 20);
    const { apiKey, cnyPerThousandRequests } = this.config.search.github;
    if (!limit || !apiKey || (input.intent && input.intent !== "CASE_STUDY")) return [];
    const query = githubSearchQuery(input.query);
    if (!query) return [];
    const recent = new Date();
    recent.setUTCFullYear(recent.getUTCFullYear() - 1);
    const after = dateOnly(input.after) ?? recent.toISOString().slice(0, 10);
    const url = new URL("https://api.github.com/search/repositories");
    url.searchParams.set("q", `${query} is:public archived:false pushed:>=${after}`);
    url.searchParams.set("sort", "stars");
    url.searchParams.set("order", "desc");
    url.searchParams.set("per_page", String(limit));

    const headers = {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${apiKey}`,
      "x-github-api-version": "2022-11-28",
    };
    const track = { provider: this.name, stage: input.stage ?? "acquisition", cnyPerThousandRequests: cnyPerThousandRequests ?? 0 };
    const repositories = await this.telemetry.track({ kind: "search", ...track }, async () =>
      githubResponse.parse(await serviceJsonWithRetry(url.href, { headers }, this.config.fetchTimeoutMs)).items,
    );
    const results = repositories.flatMap((value) => {
      const repository = githubRepository.safeParse(value);
      if (!repository.success) return [];
      const repo = repository.data;
      const identifier = repo.full_name.split("/");
      if (identifier.some((segment) => segment === "." || segment === "..")) return [];
      const link = candidateUrl(repo.html_url);
      if (!link || new URL(link).origin !== "https://github.com") return [];
      return [{ repo, identifier, link }];
    }).slice(0, limit);

    return Promise.all(results.map(async ({ repo, identifier, link }): Promise<RawCandidate> => {
      const path = identifier.map(encodeURIComponent).join("/");
      let rawContent: string | undefined;
      try {
        rawContent = await this.telemetry.track({ kind: "fetch", ...track }, () =>
          serviceText(`https://api.github.com/repos/${path}/readme`, {
            headers: { ...headers, accept: "application/vnd.github.raw+json" },
          }, this.config.fetchTimeoutMs),
        );
      } catch (error) {
        this.log(`GitHub README ${repo.full_name} 获取失败（${error instanceof Error ? error.message : String(error)}）`);
      }
      return {
        url: link,
        title: repo.full_name,
        snippet: repo.description?.trim() ?? "",
        source_adapter: this.name,
        raw_content: rawContent?.trim() || undefined,
        published_at: normalizedDate(repo.created_at),
        metadata: {
          stars: repo.stargazers_count,
          updated_at: normalizedDate(repo.updated_at),
        },
      };
    }));
  }
}

interface ManualClipInput {
  file?: string;
  text?: string;
  url?: string;
  title?: string;
  publishedAt?: string;
}

export class ManualClipAdapter {
  readonly name = "manual";

  async read(input: ManualClipInput): Promise<RawCandidate> {
    if (input.file !== undefined && input.text !== undefined) throw new Error("剪藏文件和粘贴文本只能选择一种");
    const publishedAt = normalizedDate(input.publishedAt);
    if (input.publishedAt !== undefined && (!/^\d{4}-\d{2}-\d{2}$/u.test(input.publishedAt)
      || publishedAt?.slice(0, 10) !== input.publishedAt)) {
      throw new Error("--published-at 需要有效的发布日期，格式为 YYYY-MM-DD");
    }
    const source = input.url === undefined ? undefined : publicUrl(input.url).href;
    let content = input.text;
    if (input.file !== undefined) {
      const file = await open(input.file, "r");
      try {
        const metadata = await file.stat();
        if (!metadata.isFile() || metadata.size > MAX_DOCUMENT_BYTES) throw new Error("剪藏需要不超过 2 MiB 的普通文本文件");
        content = await file.readFile("utf8");
      } finally {
        await file.close();
      }
    }
    if (content !== undefined && Buffer.byteLength(content) > MAX_DOCUMENT_BYTES) {
      throw new Error("剪藏正文超过 2 MiB");
    }
    let url = source;
    if (!url) {
      if (content === undefined) throw new Error("请提供剪藏文件、粘贴文本或 URL");
      const digest = createHash("sha256").update(content.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n").trim()).digest("hex");
      url = `clip:sha256:${digest}`;
    }
    return {
      url,
      title: input.title?.trim() || (input.file ? basename(input.file) : source || "手动剪藏"),
      snippet: content?.trim().slice(0, 200) ?? "",
      raw_content: content,
      published_at: publishedAt,
      source_adapter: this.name,
    };
  }
}

export type SearchAdapterName = "tavily" | "bocha" | "serper" | "github";

export interface CreateSearchAdaptersOptions {
  domainType?: import("../schemas/index.js").DomainType;
  /** Explicit allow-list; when set it overrides domain_type defaults. */
  allow?: readonly string[];
  /** Include all configured web providers permitted by the routing policy. */
  includeSecondaryWeb?: boolean;
}

function defaultAdapterNames(domainType?: import("../schemas/index.js").DomainType): SearchAdapterName[] {
  switch (domainType) {
    case "HIGH_NOISE_OPS":
      return ["bocha", "serper"];
    case "CREATIVE_WORKFLOW":
      return ["bocha", "serper", "tavily"];
    case "OPEN_TECH":
      return ["tavily", "bocha", "serper", "github"];
    default:
      return ["tavily", "bocha", "serper", "github"];
  }
}

export function createSearchAdapters(
  config: Config,
  telemetry: Telemetry,
  log: (message: string) => void,
  options: CreateSearchAdaptersOptions = {},
): SearchAdapter[] {
  const allow = options.allow?.length
    ? new Set(options.allow.map((name) => name.trim().toLowerCase()).filter(Boolean))
    : new Set(defaultAdapterNames(options.domainType));
  if (options.includeSecondaryWeb && !options.allow?.length) allow.add("tavily");

  const adapters: SearchAdapter[] = [];
  const missing: string[] = [];
  const skipped: string[] = [];

  function maybePush(name: SearchAdapterName, ready: boolean, missingKey: string, create: () => SearchAdapter): void {
    if (!allow.has(name)) {
      skipped.push(name);
      return;
    }
    if (ready) adapters.push(create());
    else missing.push(missingKey);
  }

  maybePush("tavily", Boolean(config.search.tavily.apiKey), "TAVILY_API_KEY", () => new TavilyAdapter(config, telemetry));
  const exclusions = options.domainType === "HIGH_NOISE_OPS" ? DEFAULT_LOW_QUALITY_DOMAINS : BOCHA_DEFAULT_SITE_EXCLUDES;
  if (options.includeSecondaryWeb) {
    maybePush("bocha", Boolean(config.search.bocha.apiKey), "BOCHA_API_KEY", () => new BochaAdapter(config, telemetry, exclusions));
    maybePush("serper", Boolean(config.search.serper.apiKey), "SERPER_API_KEY", () => new SerperAdapter(config, telemetry));
  } else if (allow.has("bocha") || allow.has("serper")) {
    if (allow.has("bocha") && config.search.bocha.apiKey) {
      adapters.push(new BochaAdapter(config, telemetry, exclusions));
    } else if (allow.has("serper") && config.search.serper.apiKey) {
      adapters.push(new SerperAdapter(config, telemetry));
    } else {
      missing.push(allow.has("bocha") && allow.has("serper")
        ? "BOCHA_API_KEY / SERPER_API_KEY"
        : allow.has("bocha") ? "BOCHA_API_KEY" : "SERPER_API_KEY");
    }
  } else {
    skipped.push("bocha", "serper");
  }
  maybePush("github", Boolean(config.search.github.apiKey), "GITHUB_TOKEN", () => new GitHubAdapter(config, telemetry, log));

  if (missing.length) log(`跳过未配置密钥的搜索源（${missing.join("、")}）`);
  if (!options.allow?.length && options.domainType && skipped.length) {
    log(`按 ${options.domainType} 默认路由跳过搜索源（${[...new Set(skipped)].join("、")}）`);
  }
  return adapters;
}

/** One primary web adapter per query; OPEN_TECH CASE_STUDY may also hit GitHub. */
export function adaptersForQuery(
  adapters: readonly SearchAdapter[],
  domainType: import("../schemas/index.js").DomainType | undefined,
  intent: string,
): SearchAdapter[] {
  const web = adapters.filter(({ name }) => name.toLowerCase() !== "github");
  const github = adapters.filter(({ name }) => name.toLowerCase() === "github");
  const primary = web[0];
  if (domainType === "OPEN_TECH" && intent === "CASE_STUDY" && github.length) {
    return primary ? [primary, ...github] : [...github];
  }
  return primary ? [primary] : [];
}
