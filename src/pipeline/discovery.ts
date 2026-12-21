import type { CurriculumNode, PipelineRun, Repository, Topic } from "../db/index.js";
import type { RawCandidate } from "../schemas/index.js";
import { adaptersForQuery, type SearchAdapter } from "../search/index.js";
import { minimumBodyLength } from "../search/body.js";
import { errorMessage } from "./collection.js";
import { mapConcurrent } from "./concurrency.js";
import { alignmentFocus } from "./alignment.js";
import { normalizeUrl, selectCandidatesForFetch } from "./filter.js";
import { classifyXiaohongshuOfficialPage, isXiaohongshuOperations, officialSourceForNode, xiaohongshuHelpDomains } from "./official-sources.js";
import { hashQuery, planQueries, type SearchQuery } from "./query-plan.js";
import type { ModelGateway } from "../models/index.js";
import type { Telemetry } from "../telemetry.js";

export interface SearchHit {
  candidate: RawCandidate;
  frontierId: string;
}

interface DiscoveryContext {
  topic: Topic;
  node: CurriculumNode;
  run: PipelineRun;
  repo: Repository;
  adapters: SearchAdapter[];
  models: ModelGateway;
  telemetry: Telemetry;
  log: (message: string) => void;
  blacklist: ReadonlySet<string>;
  maxResultsPerDomain: number;
}

const MAX_SEARCH_CALLS = 6;
const SEARCH_CONCURRENCY = 2;
const outsideXiaohongshuHosts = "未命中本轮指定的小红书官方站点";
const nonXiaohongshuDocument = "小红书官方站点入口或非正文路径";

interface ScheduledSearch {
  entry: SearchQuery;
  adapter: SearchAdapter;
  officialOnly?: boolean;
}

export function usesStarterSources(topic: Topic, node: CurriculumNode, repo: Repository): boolean {
  return isXiaohongshuOperations(topic) && repo.countNodeItems(node.id) === 0;
}

function starterSearches(plan: SearchQuery[], adapters: SearchAdapter[], node: CurriculumNode): ScheduledSearch[] {
  const web = adapters.filter(({ name }) => name !== "github");
  const primary = web.find(({ name }) => name === "bocha") ?? web.find(({ name }) => name === "serper") ?? web[0];
  if (!primary) return [];
  const alternatives = web.filter(({ name }) => name !== primary.name);
  const secondary = alternatives.find(({ name }) => name === "tavily") ?? alternatives[0];
  const officialAngle = plan.find(({ intent_type, query_text }) =>
    intent_type === "TUTORIAL" && /官方|创作者中心|创作服务|电商学习中心/u.test(query_text));
  const withPlatform = (entry: SearchQuery): SearchQuery =>
    entry.query_text.includes("小红书") ? entry : { ...entry, query_text: `小红书 ${entry.query_text}` };
  const official: SearchQuery = {
    intent_type: "TUTORIAL",
    query_text: officialAngle?.query_text ?? `小红书 创作者中心 官方帮助 ${node.title}`,
  };
  const independent = plan.filter(entry => entry !== officialAngle);
  // When the official query needs its own slot, keep the planned blog and case coverage.
  const required = new Set(independent.filter((entry, index) => entry.intent_type !== "TUTORIAL"
    && independent.findIndex(candidate => candidate.intent_type === entry.intent_type) === index));
  const optional = independent.filter(entry => !required.has(entry)).slice(0, MAX_SEARCH_CALLS - 1 - required.size);
  const broad = independent.filter(entry => required.has(entry) || optional.includes(entry));
  const recaps = broad.filter(({ intent_type }) => intent_type === "CASE_STUDY");
  const secondaryAngles = new Set([...recaps, ...broad.filter(entry => entry.intent_type === "BLOG")].slice(0, 2));
  return [
    { entry: withPlatform(official), adapter: primary, officialOnly: true },
    ...broad.map(entry => ({ entry: withPlatform(entry), adapter: secondary && secondaryAngles.has(entry) ? secondary : primary })),
  ];
}

function hasCandidateBody({ candidate }: SearchHit): boolean {
  return (candidate.raw_content?.trim().length ?? 0) >= minimumBodyLength(candidate.source_adapter);
}

export async function discoverCandidates(
  context: DiscoveryContext,
  options: { limit: number; incremental: boolean },
): Promise<SearchHit[]> {
  const {
    topic, node, run, repo, adapters, models, telemetry, log, blacklist, maxResultsPerDomain,
  } = context;
  if (!adapters.length) throw new Error("没有可用搜索源，请配置搜索 API Key 或使用 kengine clip");
  const starter = usesStarterSources(topic, node, repo);
  const plan = await telemetry.stage("stage1", () => planQueries({
    topic, node, frontiers: repo.listSearchFrontiers(node.id), incremental: options.incremental,
  }, models));

  const { pages, outOfScope } = await telemetry.stage("stage2_search", async () => {
    const scheduled: ScheduledSearch[] = starter ? starterSearches(plan, adapters, node) : [];
    if (!starter) {
      for (const entry of plan) {
        for (const adapter of adaptersForQuery(adapters, topic.domain_type, entry.intent_type)) {
          if (scheduled.length >= MAX_SEARCH_CALLS) break;
          scheduled.push({ entry, adapter });
        }
        if (scheduled.length >= MAX_SEARCH_CALLS) break;
      }
    }
    if (!scheduled.length) throw new Error("现有搜索源未覆盖此主题的检索意图");
    if (starter) {
      const sources = [...new Set(scheduled.map(({ adapter }) => adapter.name))];
      telemetry.notice(`空节点检索 · 先查小红书官方帮助，再检索实操和复盘 · ${sources.join(" / ")}`);
    }
    // Request enough raw hits for some to be discarded without extra provider calls.
    const perSearch = Math.min(20, Math.max(2, Math.ceil(options.limit / scheduled.length) * 2 + 1));

    async function lookup({ entry, adapter, officialOnly }: ScheduledSearch) {
      let candidates: RawCandidate[] = [];
      let failure: string | null = null;
      const executedAt = new Date().toISOString();
      try {
        candidates = await adapter.search({
          query: entry.query_text,
          intent: entry.intent_type,
          limit: perSearch,
          after: entry.after,
          ...(officialOnly ? { includeDomains: xiaohongshuHelpDomains, anyTime: true } : {}),
          ...(starter ? { excludeDomains: [...blacklist] } : {}),
          stage: "stage2_search",
        });
      } catch (error) {
        failure = `${adapter.name} · ${errorMessage(error)}`;
        log(`搜索失败 · ${failure}`);
      }
      const frontier = repo.addSearchFrontier({
        node_id: node.id, run_id: run.id, query_text: entry.query_text,
        query_hash: hashQuery(entry.query_text, entry.after), intent_type: entry.intent_type,
        adapter_name: adapter.name, results_fetched: candidates.length, executed_at: executedAt, failure_reason: failure,
      });
      const hits: SearchHit[] = [];
      const rejected: Array<{ item: SearchHit; reason: string }> = [];
      for (const candidate of candidates) {
        const hit = { candidate, frontierId: frontier.id };
        const officialPage = starter ? classifyXiaohongshuOfficialPage(candidate.url) : undefined;
        if (officialOnly && officialPage === "outside_host") {
          rejected.push({ item: hit, reason: outsideXiaohongshuHosts });
        } else if (officialPage === "non_document") {
          rejected.push({ item: hit, reason: nonXiaohongshuDocument });
        } else {
          hits.push(hit);
        }
      }
      return { hits, rejected, failure };
    }
    const results = scheduled[0].officialOnly
      ? [await lookup(scheduled[0]), ...await mapConcurrent(scheduled.slice(1), SEARCH_CONCURRENCY, lookup)]
      : await mapConcurrent(scheduled, SEARCH_CONCURRENCY, lookup);

    const failures = results.flatMap(({ failure }) => failure === null ? [] : [failure]);
    const reasons = [...new Set(failures)].join("；");
    if (failures.length === results.length) {
      throw new Error(`所有搜索调用失败 · ${reasons}`);
    }
    if (failures.length) telemetry.notice(`搜索请求失败 ${failures.length}/${results.length} 次 · ${reasons}`);
    const outOfScope = results.flatMap(({ rejected }) => rejected);
    const outsideHosts = outOfScope.filter(({ reason }) => reason === outsideXiaohongshuHosts).length;
    const nonDocuments = outOfScope.length - outsideHosts;
    if (outsideHosts) telemetry.notice(`官方检索返回 ${outsideHosts} 条非指定官方站点的候选，已跳过。`);
    if (nonDocuments) telemetry.notice(`抓取前已跳过 ${nonDocuments} 条小红书官方站点入口或非正文链接。`);
    return { pages: results.map(({ hits }) => hits), outOfScope };
  });

  // Interleave every returned page before spending the fetch budget.
  const pool: SearchHit[] = [];
  const pageLength = Math.max(0, ...pages.map((page) => page.length));
  for (let rank = 0; rank < pageLength; rank++) {
    for (const page of pages) {
      if (rank < page.length) pool.push(page[rank]);
    }
  }

  const { selected, rejected, skippedBlacklist, skippedAlignment, skippedDomainCap } = selectCandidatesForFetch(
    pool,
    (hit) => ({
      url: hit.candidate.url,
      title: hit.candidate.title,
      contextText: [hit.candidate.snippet, hit.candidate.raw_content?.slice(0, 240)].filter(Boolean).join(" "),
    }),
    {
      limit: options.limit, blacklist, maxPerDomain: maxResultsPerDomain,
      officialSource: officialSourceForNode(topic, node),
      alignment: alignmentFocus(topic, node),
      preferCandidate: (hit, previous) => hasCandidateBody(hit) && !hasCandidateBody(previous),
    },
  );
  if (rejected.length || outOfScope.length) {
    repo.transaction(() => {
      for (const { item: { candidate }, reason } of [...outOfScope, ...rejected]) {
        repo.recordRawDocument({
          run_id: run.id, node_id: node.id, canonical_url: normalizeUrl(candidate.url),
          title: candidate.title, source_adapter: candidate.source_adapter, published_at: candidate.published_at,
          funnel_status: "REJECT_L0_SPAM", reject_reason: reason,
        });
      }
    });
  }
  if (rejected.length) {
    const alignmentNote = skippedAlignment ? `，与交付物不对齐 ${skippedAlignment} 条` : "";
    const message = `抓取前过滤 · 黑名单/硬广 ${skippedBlacklist} 条${alignmentNote}，来源配额跳过 ${skippedDomainCap} 条；保留 ${selected.length}/${options.limit} 个抓取名额`;
    log(message);
    telemetry.notice(message);
  }
  return selected;
}
