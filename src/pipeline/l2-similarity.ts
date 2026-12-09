import { cosineSimilarity } from "./filter.js";

const cosineThreshold = 0.86;
const numberText = String.raw`[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const metricPattern = new RegExp(String.raw`(?<![a-z0-9.])(${numberText})[\t ]*(%|‰|ms\b|fps\b|mb\b|gb\b|kwh\b|毫秒|百分点|元|万元|亿元|倍)?`, "gu");
const transitionPattern = new RegExp(String.raw`(?<![a-z0-9.])(${numberText})([\t ]*%)?[\t ]*(→|->|(?:提|拉|降|抬|涨|升|提高|上升|下降)?[到至]|\bto\b)[\t ]*(?:约|接近|近)?[\t ]*(${numberText})([\t ]*%)?`, "gu");
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const commonWords = new Set("about after also before both from have into only should than that their then there they this those through were when which will with would your".split(" "));
const commonGrams = new Set("的是 是的 了的 的了 他们 我们 你的 这个 那个 就是 同时 可以 需要 进行 使用 通过 一些 这些 那些 什么 怎么 如何 这个 这次 一次".split(" "));

export interface L2Fingerprint {
  readonly measurements: ReadonlySet<string>;
  readonly transitions: ReadonlySet<string>;
  readonly skeleton: ReadonlySet<string>;
}

interface ComparableEmbedding {
  identity: string;
  vector: readonly number[];
}

interface HybridOverlap {
  sharedMeasurements: string[];
  sharedTransitions: number;
  metricOverlap: number;
  skeletonOverlap: number;
}

interface SimilarDocument<T> {
  item: T;
  cosine: number;
  kind: "cosine" | "hybrid";
  reason: string;
}

function metricValue(raw: string): string {
  return String(Number(raw.replace(/,/gu, "")));
}

export function fingerprintL2(markdown: string): L2Fingerprint {
  // Preserve outcome tables at the end of long documents without scanning unbounded text.
  const excerpt = markdown.length <= 8_000 ? markdown : `${markdown.slice(0, 5_000)}\n${markdown.slice(-3_000)}`;
  const body = excerpt.normalize("NFKC").toLowerCase()
    .replace(/https?:\/\/\S+/gu, " ")
    .replace(/^\s*\d+[.)]\s+/gmu, "")
    .replace(/\b(?:19|20)\d{2}[-/]\d{1,2}(?:[-/]\d{1,2})?\b/gu, " ");
  const measurements = new Set<string>();
  const transitions = new Set<string>();
  const skeleton = new Set<string>();

  for (const [, raw, unit] of body.matchAll(metricPattern)) {
    if (unit || raw.includes(".")) measurements.add(metricValue(raw));
  }
  for (const [, before, beforePercent, connector, after, afterPercent] of body.matchAll(transitionPattern)) {
    const measured = beforePercent || afterPercent || connector === "→" || (before.includes(".") && after.includes("."));
    if (!measured) continue;
    const first = metricValue(before);
    const second = metricValue(after);
    if (first === second) continue;
    measurements.add(first);
    measurements.add(second);
    transitions.add(`${first}→${second}`);
  }
  for (const [chunk] of body.matchAll(cjk)) {
    const chars = [...chunk];
    for (let index = 0; index < chars.length - 1; index++) {
      const gram = chars[index] + chars[index + 1];
      if (!commonGrams.has(gram)) skeleton.add(gram);
    }
  }
  for (const [word] of body.matchAll(/\b[a-z][a-z_]{2,}\b/gu)) {
    if (!commonWords.has(word)) skeleton.add(word);
  }
  return { measurements, transitions, skeleton };
}

function common(a: ReadonlySet<string>, b: ReadonlySet<string>): string[] {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  return [...small].filter((value) => large.has(value));
}

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>, intersection: number): number {
  return intersection ? intersection / (a.size + b.size - intersection) : 0;
}

function matchHybrid(a: L2Fingerprint, b: L2Fingerprint, cosine: number): HybridOverlap | undefined {
  const sharedMeasurements = common(a.measurements, b.measurements);
  const metricOverlap = jaccard(a.measurements, b.measurements, sharedMeasurements.length);
  if (sharedMeasurements.length < 4 || metricOverlap < 0.55) return;

  const sharedSkeleton = common(a.skeleton, b.skeleton).length;
  const skeletonOverlap = jaccard(a.skeleton, b.skeleton, sharedSkeleton);
  if (sharedSkeleton < 18 || skeletonOverlap < 0.12) return;

  const sharedTransitions = common(a.transitions, b.transitions).length;
  // Repeated changes are stronger than values alone. Without them, require corroborating vocabulary or vector similarity.
  if (sharedTransitions < 2 && skeletonOverlap < 0.24 && !(cosine >= 0.5 && sharedTransitions > 0)) return;
  return { sharedMeasurements, sharedTransitions, metricOverlap, skeletonOverlap };
}

export function findSimilarDocument<T>(
  candidate: ComparableEmbedding,
  history: readonly T[],
  embeddingOf: (item: T) => ComparableEmbedding | null,
  fingerprint: () => L2Fingerprint,
  fingerprintOf: (item: T) => L2Fingerprint,
): SimilarDocument<T> | undefined {
  let best: SimilarDocument<T> | undefined;
  let strength = -Infinity;
  for (const item of history) {
    const comparison = embeddingOf(item);
    if (!comparison || comparison.identity !== candidate.identity || !candidate.vector.length ||
        candidate.vector.length !== comparison.vector.length) continue;

    const cosine = cosineSimilarity(candidate.vector, comparison.vector);
    if (cosine + Number.EPSILON >= cosineThreshold) {
      if (best?.kind !== "cosine" || cosine > best.cosine) {
        best = { item, cosine, kind: "cosine", reason: `余弦相似度 ${cosine.toFixed(3)} ≥ ${cosineThreshold}` };
      }
      continue;
    }
    if (best?.kind === "cosine") continue;

    const hybrid = matchHybrid(fingerprint(), fingerprintOf(item), cosine);
    if (!hybrid) continue;
    const { sharedMeasurements, sharedTransitions, metricOverlap, skeletonOverlap } = hybrid;
    const blended = Math.max(0, cosine) * 0.55 + metricOverlap * 0.25 + skeletonOverlap * 0.2;
    if (blended <= strength) continue;
    strength = blended;
    best = {
      item, cosine, kind: "hybrid",
      reason: `量化指纹匹配 ${sharedMeasurements.length} 项（${sharedMeasurements.slice(0, 6).join("、")}），变化对照 ${sharedTransitions} 组，正文骨架重合 ${skeletonOverlap.toFixed(3)}，余弦相似度 ${cosine.toFixed(3)}`,
    };
  }
  return best;
}
