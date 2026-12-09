import type { Config } from "../config.js";
import type { CurriculumNode, PipelineRun, RawDocumentAttempt, Repository, Topic } from "../db/index.js";
import { ModelOutputError, type ModelGateway } from "../models/index.js";
import type { RawCandidate } from "../schemas/index.js";
import { JinaCircuitBreaker, type SearchAdapter, type acquireDocument } from "../search/index.js";
import { minimumBodyLength } from "../search/body.js";
import type { Telemetry } from "../telemetry.js";
import { collectDocument, errorMessage } from "./collection.js";
import { mapConcurrent } from "./concurrency.js";
import { discoverCandidates } from "./discovery.js";
import { extractKnowledge } from "./extraction.js";
import {
  enforceDomainCap, hammingDistance, l0RejectReason, normalizeUrl, prefetchRejectReason, simhash64,
} from "./filter.js";
import { judgeDocument } from "./judge.js";
import { findSimilarDocument, fingerprintL2, type L2Fingerprint } from "./l2-similarity.js";

export interface Target {
  topic: Topic;
  node: CurriculumNode;
}

export interface EngineContext {
  repo: Repository;
  config: Config;
  models: ModelGateway;
  telemetry: Telemetry;
  blacklist: ReadonlySet<string>;
  log: (message: string) => void;
  skipEmbedding?: boolean;
}

export interface RunCandidate {
  candidate: RawCandidate;
  frontierId?: string;
  acquired?: Awaited<ReturnType<typeof acquireDocument>>;
}

type Acquired = RunCandidate & { document: RawDocumentAttempt };
type Embedding = { identity: string; vector: number[] };
type Ready = Acquired & { embedding: Embedding | null };
type Embedded = Ready & { embedding: Embedding };
type Judged = Ready & { judgment: Awaited<ReturnType<typeof judgeDocument>> };

export const embeddingSkippedNotice = "已跳过嵌入和 L2 语义去重（--skip-embedding），继续执行 L0/L1、L3 与抽取。";
const localEmbeddingNotice = "L2 使用本地词法向量，支持近重复折叠，无嵌入 API 调用。";

export function recordFailure(repo: Repository, runId: string, stage: string, error: unknown, document?: RawDocumentAttempt): void {
  const outputError = error instanceof ModelOutputError ? error : undefined;
  const message = errorMessage(error);
  repo.transaction(() => {
    if (document) {
      repo.updateRawAttempt(document.id, {
        funnel_status: stage === "stage4" ? "EXTRACTION_FAILED" : "PROCESSING_FAILED",
        reject_reason: message,
      });
    }
    repo.addDeadLetter({
      run_id: runId,
      raw_doc_id: document?.raw_doc_id,
      raw_attempt_id: document?.id,
      stage,
      error: message,
      attempts: outputError?.attempts,
      response_text: outputError?.responseText,
    });
  });
}

function applyRules(entries: Acquired[], context: EngineContext): Acquired[] {
  const { repo, blacklist } = context;
  const hashes = repo.listSimhashDocuments().filter(({ simhash }) => /^[a-f0-9]{16}$/iu.test(simhash));
  const survivors: Acquired[] = [];
  for (const entry of entries) {
    const { document } = entry;
    if (document.funnel_status !== null) continue;
    const markdown = document.raw_markdown ?? "";
    const reason = l0RejectReason({
      url: document.canonical_url, title: document.title ?? "", markdown, blacklist, sourceAdapter: document.source_adapter,
    });
    if (reason) {
      repo.updateRawAttempt(document.id, { funnel_status: "REJECT_L0_SPAM", reject_reason: reason });
      continue;
    }
    const hash = simhash64(markdown);
    const duplicate = hashes.find((other) => other.attempt_id !== document.id && hammingDistance(hash, other.simhash) <= 3);
    if (duplicate) {
      repo.updateRawAttempt(document.id, {
        simhash: hash,
        funnel_status: "REJECT_L1_DUPLICATE",
        reject_reason: `正文 SimHash 与 ${duplicate.canonical_url} 的海明距离为 ${hammingDistance(hash, duplicate.simhash)}`,
      });
      continue;
    }
    const updated = repo.updateRawAttempt(document.id, { simhash: hash });
    hashes.push({ id: document.raw_doc_id, attempt_id: document.id, canonical_url: document.canonical_url, simhash: hash });
    survivors.push({ ...entry, document: updated });
  }
  return survivors;
}

function preferCollectedBodies(candidates: RunCandidate[]): RunCandidate[] {
  const groups = new Map<string, RunCandidate[]>();
  for (const entry of candidates) {
    const url = normalizeUrl(entry.candidate.url);
    const group = groups.get(url);
    if (group) group.push(entry);
    else groups.set(url, [entry]);
  }
  const hasBody = (entry: RunCandidate) => entry.acquired?.ok ||
    (entry.candidate.raw_content?.trim().length ?? 0) >= minimumBodyLength(entry.candidate.source_adapter);
  return [...groups.values()].flatMap((group) => {
    const best = group.findIndex(hasBody);
    return best > 0 ? [group[best], ...group.slice(0, best), ...group.slice(best + 1)] : group;
  });
}

async function judgeAndExtract(
  entries: Ready[], target: Target, context: EngineContext, runId: string, knownClaims: readonly string[],
  foldIntoHistory?: (entry: Acquired, embedding: Embedding) => boolean,
): Promise<number> {
  const { repo, models, telemetry } = context;
  const accepted = await telemetry.stage("stage3_l3", () => mapConcurrent(entries, 4, async (entry): Promise<Judged | null> => {
    try {
      const judgment = await judgeDocument(entry.document, { ...target, knownClaims }, models);
      if (judgment.passed) return { ...entry, judgment };
      repo.updateRawAttempt(entry.document.id, {
        funnel_status: "REJECT_L3_LOW_DELTA",
        reject_reason: judgment.rejectReason,
      });
    } catch (error) {
      recordFailure(repo, runId, "stage3_l3", error, entry.document);
    }
    return null;
  }));
  const results = await telemetry.stage("stage4", () => mapConcurrent(accepted, 4, async (entry) => {
    if (!entry) return false;
    try {
      const envelope = await extractKnowledge(entry.document, { ...target, judgment: entry.judgment }, models);
      return repo.transaction(() => {
        // A separate process may have accepted a similar item during the model calls.
        if (entry.embedding && foldIntoHistory?.(entry, entry.embedding)) return false;
        repo.insertKnowledgeItem({
          topic_id: target.topic.id, node_id: target.node.id,
          raw_doc_id: entry.document.raw_doc_id, raw_attempt_id: entry.document.id,
          source_url: entry.candidate.url, envelope,
          embedding: entry.embedding,
        });
        repo.updateRawAttempt(entry.document.id, { funnel_status: "PASSED" });
        if (entry.frontierId) repo.incrementSearchFrontierPassed(entry.frontierId);
        return true;
      });
    } catch (error) {
      recordFailure(repo, runId, "stage4", error, entry.document);
      return false;
    }
  }));
  return results.filter(Boolean).length;
}

async function refine(entries: Acquired[], target: Target, context: EngineContext, runId: string): Promise<number> {
  const { repo, models, telemetry } = context;
  const screened = await telemetry.stage("stage3_l0_l1", async () => applyRules(entries, context));
  if (!screened.length) return 0;
  const knownClaims = repo.listConfirmedClaims(target.node.id).map(({ claim_text }) => claim_text);
  if (context.skipEmbedding) {
    return judgeAndExtract(screened.map((entry) => ({ ...entry, embedding: null })), target, context, runId, knownClaims);
  }

  const fingerprints = new Map<number, L2Fingerprint>();
  function fingerprintFor(attemptId: number, markdown?: string | null): L2Fingerprint {
    const cached = fingerprints.get(attemptId);
    if (cached) return cached;
    const fingerprint = fingerprintL2(markdown ?? repo.getRawAttempt(attemptId)?.raw_markdown ?? "");
    fingerprints.set(attemptId, fingerprint);
    return fingerprint;
  }

  const fingerprintOf = (entry: Acquired) => fingerprintFor(entry.document.id, entry.document.raw_markdown);
  function foldIntoHistory(entry: Acquired, embedding: Embedding): boolean {
    const history = repo.listEmbeddedItems(target.topic.id, embedding.identity);
    const match = findSimilarDocument(
      embedding, history, (item) => item.embedding, () => fingerprintOf(entry), (item) => fingerprintFor(item.raw_attempt_id),
    );
    if (!match) return false;
    repo.addRelatedUrl(match.item.id, entry.candidate.url);
    repo.updateRawAttempt(entry.document.id, {
      funnel_status: "REJECT_L2_SIMILAR",
      folded_into_item_id: match.item.id,
      reject_reason: `与「${match.item.title}」相似 · ${match.reason}`,
    });
    return true;
  }

  const embeddings = await telemetry.stage("stage3_l2_embedding", () => mapConcurrent(screened, 5, async (entry) => {
    try {
      const identity = models.embeddingIdentity();
      const document = entry.document;
      const prefix = Array.from((document.raw_markdown ?? "").slice(0, 2_000)).slice(0, 1_000).join("");
      const vector = await models.embed(`${document.title ?? ""}\n${prefix}`);
      return { ...entry, embedding: { identity, vector } };
    } catch (error) {
      recordFailure(repo, runId, "stage3_l2", error, entry.document);
      return null;
    }
  }));
  let pending = embeddings.filter((entry): entry is Embedded => entry !== null);
  let passed = 0;

  while (pending.length) {
    // Potential duplicates wait for the earlier item to be accepted before they can fold into it.
    const wave: Embedded[] = [];
    const deferred: Embedded[] = [];
    await telemetry.stage("stage3_l2_fold", async () => {
      for (const entry of pending) {
        if (repo.transaction(() => foldIntoHistory(entry, entry.embedding))) continue;
        if (wave.length >= 4 || findSimilarDocument(
          entry.embedding, wave, (other) => other.embedding, () => fingerprintOf(entry), fingerprintOf,
        )) {
          deferred.push(entry);
        } else {
          wave.push(entry);
        }
      }
    });

    if (wave.length) passed += await judgeAndExtract(wave, target, context, runId, knownClaims, foldIntoHistory);
    pending = deferred;
  }
  return passed;
}

export async function executeRun(
  target: Target,
  context: EngineContext,
  source: (run: PipelineRun) => Promise<RunCandidate[]>,
  { sourcePrefiltered = false }: { sourcePrefiltered?: boolean } = {},
): Promise<PipelineRun> {
  const { repo, config, telemetry, blacklist, log } = context;
  const run = repo.startRun({ topic_id: target.topic.id, node_id: target.node.id });
  if (context.skipEmbedding) {
    telemetry.notice(embeddingSkippedNotice);
    log(embeddingSkippedNotice);
  } else if (config.models.embedding.model === "local") {
    telemetry.notice(localEmbeddingNotice);
  }
  let candidates: RunCandidate[];
  try {
    candidates = await source(run);
  } catch (error) {
    recordFailure(repo, run.id, "stage1_discovery", error);
    log(`本轮发现中止 · ${errorMessage(error)}`);
    return repo.finishRun(run.id, telemetry.totals(0, 0));
  }

  let passed = 0;
  let completed: PipelineRun;
  const jinaCircuit = new JinaCircuitBreaker((message) => telemetry.notice(message));
  try {
    const ordered = preferCollectedBodies(candidates);
    const prefetchReasons = new Map<RunCandidate, string>();
    if (!sourcePrefiltered) {
      const eligible: RunCandidate[] = [];
      for (const entry of ordered) {
        const reason = prefetchRejectReason(entry.candidate.url, entry.candidate.title, blacklist);
        if (reason) prefetchReasons.set(entry, reason);
        else eligible.push(entry);
      }
      const { rejected } = enforceDomainCap(
        eligible, (entry) => entry.candidate.url, config.maxResultsPerDomain,
      );
      for (const { item, reason } of rejected) prefetchReasons.set(item, reason);
    }
    const fetchQueue = ordered.map((entry) => ({
      entry,
      rejectBeforeFetch: prefetchReasons.get(entry) ?? null,
    }));

    const entries = await telemetry.stage("stage2_fetch", () => mapConcurrent(fetchQueue, 6, async ({ entry, rejectBeforeFetch }) => ({
      ...entry,
      document: await collectDocument(entry.candidate, { repo, config, telemetry, nodeId: target.node.id, runId: run.id }, {
        canonicalize: normalizeUrl,
        rejectBeforeFetch,
        acquired: rejectBeforeFetch ? undefined : entry.acquired,
        jinaCircuit,
      }),
    })));
    passed = await refine(entries, target, context, run.id);
  } finally {
    completed = repo.finishRun(run.id, telemetry.totals(candidates.length, passed));
  }
  return completed;
}

export function runDiscovery(
  target: Target,
  context: EngineContext,
  adapters: SearchAdapter[],
  options: { limit: number; incremental: boolean },
): Promise<PipelineRun> {
  return executeRun(target, context, (run) => discoverCandidates({
    ...target,
    ...context,
    run,
    adapters,
    blacklist: context.blacklist,
    maxResultsPerDomain: context.config.maxResultsPerDomain,
  }, options), { sourcePrefiltered: true });
}
