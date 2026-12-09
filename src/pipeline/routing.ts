import type { CurriculumNode } from "../db/index.js";

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

export function routeClip(nodes: readonly CurriculumNode[], title: string, body: string): CurriculumNode | undefined {
  const text = normalize(`${title}\n${body.slice(0, 8_000)}`);
  const bodyWords = new Set(Array.from(segmenter.segment(text))
    .filter((segment) => segment.isWordLike)
    .map(({ segment }) => segment));
  let closest: CurriculumNode | undefined;
  let best = -1;
  for (const node of nodes) {
    const hints = [node.title, ...node.search_hints].map(normalize).filter((value) => value.length >= 2);
    const terms = new Set(hints.flatMap((hint) => Array.from(segmenter.segment(hint))
      .filter((word) => word.isWordLike && word.segment.length >= 2)
      .map(({ segment }) => segment)));
    const phraseMatches = hints.filter((hint) => text.includes(hint)).length;
    const wordMatches = [...terms].filter((term) => bodyWords.has(term)).length;
    const score = phraseMatches * 4 + wordMatches / Math.max(1, terms.size);
    if (score > best) {
      closest = node;
      best = score;
    }
  }
  return closest;
}
