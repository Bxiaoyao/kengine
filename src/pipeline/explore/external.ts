import { createHash, randomUUID } from "node:crypto";
import type { Config } from "../../config.js";
import type { Repository } from "../../db/index.js";
import type { Discovery, DiscoveryKind } from "../../schemas/discovery.js";
import { discoverySchema } from "../../schemas/discovery.js";
import type { RawCandidate } from "../../schemas/index.js";
import { loadDomainBlacklist } from "../feedback.js";
import { l0RejectReason, mergeDomainBlacklist, normalizeUrl } from "../filter.js";
import { createSearchAdapters } from "../../search/index.js";
import type { SearchInput } from "../../search/adapters.js";
import { acquireDocument } from "../../search/article.js";
import { Telemetry } from "../../telemetry.js";
import { collectCardCandidates } from "./candidates.js";
import { trialDiscoveries } from "./catalog.js";
import { addShanghaiDays, shanghaiDay, shanghaiDayIndex } from "./day.js";
import { selectDiscoveries } from "./select.js";

export const LOCAL_SUPPLY_ENOUGH = 3;
export const EXPLORE_LIMITS = { searches: 3, bodies: 6, perRunCny: 1, dailyCny: 2, cacheDays: 14 } as const;

export interface ExploreAngle {
  id: string;
  discipline: string;
  query: string;
  kind: DiscoveryKind;
}

export const publicAngles: readonly ExploreAngle[] = [
  { id: "astronomy-rotation", discipline: "天文学", query: "synchronous rotation moon same face explanation", kind: "explore" },
  { id: "stats-simpson", discipline: "统计学", query: "Simpson paradox grouped rates reverse overall", kind: "counterexample" },
  { id: "design-affordance", discipline: "设计", query: "affordance mismatch common misunderstanding", kind: "gap" },
  { id: "history-sources", discipline: "历史", query: "primary source versus repeated citation", kind: "gap" },
  { id: "biology-average", discipline: "生物", query: "average hides subgroup reversal example", kind: "counterexample" },
  { id: "physics-frame", discipline: "物理", query: "reference frame changes what looks stationary", kind: "explore" },
  { id: "econ-selection", discipline: "经济", query: "survivorship bias selected sample", kind: "counterexample" },
  { id: "cartography-projection", discipline: "地理", query: "map projection area distortion explanation", kind: "explore" },
];

export interface ExploreEstimate {
  searches: number;
  bodies: number;
  worst_cny: number | null;
  unknown_prices: string[];
}

export interface ExplorePreview {
  allowed: boolean;
  reason: string;
  unused_local: number;
  valuable: boolean;
  configured: boolean;
  estimate: ExploreEstimate;
}

export interface ExploreRejection {
  url: string;
  reason: string;
}

export interface ExploreRunResult {
  status: "completed" | "blocked" | "failed";
  reason: string;
  discoveries: Discovery[];
  rejections: ExploreRejection[];
  search_calls: number;
  fetch_calls: number;
  cache_hits: number;
  estimated_cost_cny: number | null;
  unknown_cost: boolean;
  queries: ExploreAngle[];
}

export interface ExploreTools {
  search: (input: SearchInput) => Promise<RawCandidate[]>;
  acquire: (candidate: RawCandidate) => Promise<{ ok: true; markdown: string } | { ok: false; reason: string }>;
}

function primarySearch(config: Config): { name: string; cnyPerThousandRequests?: number } | undefined {
  const ready = [
    ["tavily", config.search.tavily],
    ["bocha", config.search.bocha],
    ["serper", config.search.serper],
  ] as const;
  const found = ready.find(([, profile]) => profile.apiKey);
  return found ? { name: found[0], cnyPerThousandRequests: found[1].cnyPerThousandRequests } : undefined;
}

export function exploreEstimate(config: Config, limits = EXPLORE_LIMITS): ExploreEstimate {
  const unknown = new Set<string>();
  const search = primarySearch(config);
  let total = 0;
  let known = true;
  if (!search || search.cnyPerThousandRequests === undefined) {
    known = false;
    unknown.add(search?.name ?? "search");
  } else total += limits.searches * search.cnyPerThousandRequests / 1_000;
  if (config.jina.enabled) {
    if (config.jina.cnyPerThousandRequests === undefined) {
      known = false;
      unknown.add("jina");
    } else total += limits.bodies * config.jina.cnyPerThousandRequests / 1_000;
  }
  return {
    searches: limits.searches,
    bodies: limits.bodies,
    worst_cny: known && Number.isFinite(total) ? Number(total.toFixed(4)) : null,
    unknown_prices: [...unknown],
  };
}

function localSupply(repo: Repository, day: string): { unused: number; valuable: boolean } {
  const topics = repo.listTopics();
  const cards = collectCardCandidates(topics, new Map(topics.map((topic) => [topic.id, repo.listTopicItems(topic.id)])));
  const catalog = [...trialDiscoveries, ...cards];
  const concepts = new Map(catalog.map((item) => [item.id, item.concept_key]));
  const kinds = new Map(catalog.map((item) => [item.id, item.kind]));
  const assigned = new Set(repo.discoveries.listBatches().map((item) => item.discovery_id));
  const eligible = selectDiscoveries(catalog, {
    knownConceptKeys: repo.discoveries.knownConceptKeys(concepts),
    pausedKinds: repo.discoveries.pausedKinds(kinds),
    assignedIds: assigned,
    shownDays: repo.discoveries.shownDays(concepts),
  }, day, catalog.length);
  const valuable = repo.discoveries.listEvents().some((event) => {
    if (event.event_type !== "useful" && event.event_type !== "try") return false;
    return repo.discoveries.lastActiveFeedback(event.discovery_id)?.id === event.id;
  });
  return { unused: eligible.length, valuable };
}

export function describeExplore(repo: Repository, config: Config, now: Date, tools?: ExploreTools): ExplorePreview {
  const day = shanghaiDay(now);
  const supply = localSupply(repo, day);
  const configured = Boolean(tools?.search) || Boolean(primarySearch(config));
  const estimate = exploreEstimate(tools?.search ? { ...config, jina: { ...config.jina, enabled: false } } : config);
  let reason = "本地供给不足，且试学反馈显示值得继续。可以主动检索公开资料。";
  let allowed = configured && supply.valuable && supply.unused < LOCAL_SUPPLY_ENOUGH;
  if (!configured) reason = "还没有可用的网页搜索源。本地发现可以继续使用。";
  else if (!supply.valuable) reason = "试学还没有记下「有用」或「想试试」。先用本地题确认值得，再补充外部资料。";
  else if (supply.unused >= LOCAL_SUPPLY_ENOUGH) reason = `本地还有 ${supply.unused} 道未用题目，先不联网。`;
  const spent = repo.discoveries.listExploreRuns(day)
    .filter((run) => run.status === "completed" && typeof run.estimated_cost_cny === "number")
    .reduce((sum, run) => sum + (run.estimated_cost_cny ?? 0), 0);
  const unknownSpent = repo.discoveries.listExploreRuns(day).some((run) => run.status === "completed" && run.unknown_cost === 1);
  if (allowed && estimate.worst_cny !== null && spent + estimate.worst_cny > EXPLORE_LIMITS.dailyCny) {
    allowed = false;
    reason = `今天的探索费用已接近上限（已记 ¥${spent.toFixed(2)}，单日 ¥${EXPLORE_LIMITS.dailyCny}）。本地发现可以继续使用。`;
  } else if (allowed && unknownSpent) {
    reason = "今天已有单价未知的探索。再次补充需要明确接受未知费用，次数仍受上限约束。";
  }
  return { allowed, reason, unused_local: supply.unused, valuable: supply.valuable, configured, estimate };
}

export function planExploreQueries(day: string, usedIds: ReadonlySet<string>, budget = EXPLORE_LIMITS.searches): ExploreAngle[] {
  if (!publicAngles.length || budget <= 0) return [];
  const start = shanghaiDayIndex(day) % publicAngles.length;
  const ordered = [...publicAngles.slice(start), ...publicAngles.slice(0, start)];
  return ordered.filter((angle) => !usedIds.has(angle.id)).slice(0, budget);
}

function quoteFrom(markdown: string): string | undefined {
  const text = markdown.replace(/```[\s\S]*?```/gu, " ").replace(/\s+/gu, " ").trim();
  return text.split(/(?<=[。！？.!?])/u).map((part) => part.trim()).find((part) => part.length >= 24 && part.length <= 180);
}

function discoveryFrom(angle: ExploreAngle, candidate: RawCandidate, markdown: string, day: string): Discovery | ExploreRejection {
  const url = normalizeUrl(candidate.url);
  if (!/^https?:\/\//u.test(url)) return { url: candidate.url, reason: "来源不是可公开核对的链接" };
  const quote = quoteFrom(markdown);
  if (!quote || !markdown.includes(quote.trim())) return { url, reason: "正文里没有可定位的原句" };
  const id = `explore-${createHash("sha256").update(url).digest("hex").slice(0, 16)}`;
  const title = candidate.title.trim().slice(0, 80) || angle.discipline;
  const parsed = discoverySchema.safeParse({
    id,
    version: 1,
    concept_key: id,
    aliases: [title, angle.discipline],
    kind: angle.kind,
    title: `「${title}」在什么条件下会失效？`,
    prompt: `先读这段公开依据，再判断它不能直接照搬的条件。概念来自${angle.discipline}，不是当前路线的节点词。`,
    why: `来自一次外部公开检索（${angle.discipline}）。检索词是公开概念，不含私人笔记。`,
    minutes: 4,
    explanation: `原文依据：${quote}`,
    example: `把这段依据换到你正在做的一件事上，写出一个不能照搬的条件。`,
    boundary: "能定位原句只说明句子存在。它是否支持整条判断，还要看上下文和适用条件。",
    sources: [{ title, url, locator: quote.slice(0, 80) }],
    practice: {
      prompt: "合上资料，用自己的话讲清这段依据，并指出一个不能照搬的条件。",
      hint: "先复述原句，再补上它依赖的条件。",
      criteria: ["能指出原文依据", "能说出至少一个不能照搬的条件"],
    },
    retest: {
      prompt: `换一个你本周会遇到的情境，${angle.discipline}里的这个依据会怎样改变下一步？`,
      criteria: ["换情境后仍能说出判断。", "能指出依据或它不成立的条件。"],
    },
    demo_numbers: false,
    checked_by: "外部探索",
    checked_on: day,
  });
  return parsed.success ? parsed.data : { url, reason: "整理后的题目缺少依据或边界" };
}

function recentAngleIds(repo: Repository, day: string): Set<string> {
  const earliest = addShanghaiDays(day, -14);
  const ids = new Set<string>();
  for (const run of repo.discoveries.listExploreRuns()) {
    if (run.batch_day < earliest) continue;
    const parsed: unknown = JSON.parse(run.queries_json);
    if (!Array.isArray(parsed)) continue;
    for (const item of parsed) {
      if (item && typeof item === "object" && "id" in item && typeof item.id === "string") ids.add(item.id);
    }
  }
  return ids;
}

function cacheExpiry(now: Date): string {
  return new Date(now.getTime() + EXPLORE_LIMITS.cacheDays * 86_400_000).toISOString();
}

export async function runExplore(
  repo: Repository,
  config: Config,
  now: Date,
  options: { acceptUnknown?: boolean; tools?: ExploreTools } = {},
): Promise<ExploreRunResult> {
  const preview = describeExplore(repo, config, now, options.tools);
  const day = shanghaiDay(now);
  const queries = planExploreQueries(day, recentAngleIds(repo, day));
  const blocked = (reason: string): ExploreRunResult => {
    const id = randomUUID();
    repo.discoveries.insertExploreRun({ id, batch_day: day, status: "blocked", queries });
    repo.discoveries.finishExploreRun(id, {
      status: "blocked", rejections: [], discovery_ids: [], search_calls: 0, fetch_calls: 0, cache_hits: 0,
      estimated_cost_cny: 0, unknown_cost: false, error: reason,
    });
    return { status: "blocked", reason, discoveries: [], rejections: [], search_calls: 0, fetch_calls: 0, cache_hits: 0, estimated_cost_cny: 0, unknown_cost: false, queries };
  };
  if (!preview.allowed) return blocked(preview.reason);
  if (!queries.length) return blocked("近两周的公开探索角度已经用过。本地发现可以继续使用。");
  if (preview.estimate.worst_cny === null && !options.acceptUnknown) {
    return blocked(`有单价未知的调用（${preview.estimate.unknown_prices.join("、") || "搜索"}）。确认后才会按次数上限检索。`);
  }

  const id = randomUUID();
  repo.discoveries.insertExploreRun({ id, batch_day: day, status: "running", queries });
  const telemetry = new Telemetry();
  const searchProfile = primarySearch(config);
  const tools = options.tools ?? {
    search: async (input) => {
      const adapters = createSearchAdapters(config, telemetry, () => undefined, { allow: searchProfile ? [searchProfile.name] : [] });
      const adapter = adapters[0];
      if (!adapter) return [];
      return adapter.search(input);
    },
    acquire: async (candidate) => {
      const result = await acquireDocument(candidate, config, telemetry);
      return result.ok ? { ok: true, markdown: result.markdown } : result;
    },
  };
  const blacklist = mergeDomainBlacklist(loadDomainBlacklist(config.domainBlacklistPath));
  const discoveries: Discovery[] = [];
  const rejections: ExploreRejection[] = [];
  let searchCalls = 0;
  let fetchCalls = 0;
  let cacheHits = 0;
  let bodies = 0;
  let failed: string | undefined;
  try {
    for (const angle of queries) {
      if (searchCalls + cacheHits >= EXPLORE_LIMITS.searches || bodies >= EXPLORE_LIMITS.bodies) break;
      const cacheKey = `search:${angle.id}`;
      const cached = repo.discoveries.getExploreCache(cacheKey, now.toISOString());
      let candidates: RawCandidate[];
      if (cached) {
        cacheHits += 1;
        candidates = JSON.parse(cached.payload_json) as RawCandidate[];
      } else {
        searchCalls += 1;
        candidates = options.tools
          ? await telemetry.track({
            kind: "search", provider: searchProfile?.name ?? "explore", stage: "explore_search",
            cnyPerThousandRequests: searchProfile?.cnyPerThousandRequests,
          }, () => tools.search({ query: angle.query, limit: 4, anyTime: true, intent: "BLOG" }))
          : await tools.search({ query: angle.query, limit: 4, anyTime: true, intent: "BLOG" });
        repo.discoveries.saveExploreCache(cacheKey, "search", candidates, cacheExpiry(now));
      }
      for (const candidate of candidates) {
        if (bodies >= EXPLORE_LIMITS.bodies) break;
        bodies += 1;
        const url = normalizeUrl(candidate.url);
        const bodyKey = `body:${url}`;
        const cachedBody = repo.discoveries.getExploreCache(bodyKey, now.toISOString());
        let markdown = cachedBody ? String(JSON.parse(cachedBody.payload_json)) : "";
        if (cachedBody) cacheHits += 1;
        else if ((candidate.raw_content ?? "").trim().length >= 300) {
          markdown = candidate.raw_content ?? "";
          repo.discoveries.saveExploreCache(bodyKey, "body", markdown, cacheExpiry(now));
        } else {
          fetchCalls += 1;
          const acquired = await tools.acquire(candidate);
          if (!acquired.ok) {
            rejections.push({ url, reason: acquired.reason });
            continue;
          }
          markdown = acquired.markdown;
          repo.discoveries.saveExploreCache(bodyKey, "body", markdown, cacheExpiry(now));
        }
        const blockedReason = l0RejectReason({ url, title: candidate.title, markdown, blacklist, sourceAdapter: candidate.source_adapter });
        if (blockedReason) {
          rejections.push({ url, reason: blockedReason });
          continue;
        }
        const built = discoveryFrom(angle, candidate, markdown, day);
        if ("prompt" in built) {
          repo.discoveries.saveDiscovery(built, "explore");
          if (!discoveries.some((item) => item.id === built.id)) discoveries.push(built);
        } else rejections.push(built);
      }
    }
  } catch (error) {
    failed = error instanceof Error ? error.message : "外部检索失败";
  }
  const totals = telemetry.totals(fetchCalls, discoveries.length);
  const unknown = totals.estimated_cost_cny === null && (searchCalls > 0 || fetchCalls > 0);
  repo.discoveries.finishExploreRun(id, {
    status: failed ? "failed" : "completed",
    rejections,
    discovery_ids: discoveries.map((item) => item.id),
    search_calls: searchCalls,
    fetch_calls: fetchCalls,
    cache_hits: cacheHits,
    estimated_cost_cny: totals.estimated_cost_cny,
    unknown_cost: unknown,
    error: failed ?? null,
  });
  return {
    status: failed ? "failed" : "completed",
    reason: failed ? `${failed} 已保留本地发现，这次没有改动学习路线。` : discoveries.length
      ? `补充了 ${discoveries.length} 道可核对的外部题。它们不会改今天已经抽出的题目，也不会推进路线检索窗口。`
      : "这次没有找到带可定位原句的合格来源。本地发现可以继续使用。",
    discoveries,
    rejections,
    search_calls: searchCalls,
    fetch_calls: fetchCalls,
    cache_hits: cacheHits,
    estimated_cost_cny: totals.estimated_cost_cny,
    unknown_cost: unknown,
    queries,
  };
}
