export const localEmbeddingIdentity = "local:lexical-1024-v1";

const dimension = 1024;
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

export function embedLocally(text: string): number[] {
  const input = text.normalize("NFKC").toLowerCase().replace(/https?:\/\/\S+/gu, " ");
  const counts = new Map<string, { count: number; weight: number }>();
  function feature(value: string, weight: number): void {
    const existing = counts.get(value);
    if (existing) existing.count++;
    else counts.set(value, { count: 1, weight });
  }

  for (const [word] of input.matchAll(/[a-z][a-z0-9_]+/gu)) feature(`word:${word}`, 1.5);
  for (const [number] of input.matchAll(/\d+(?:[.,]\d+)*%?/gu)) {
    feature(`num:${number.replace(/[,％]/gu, "")}`, 3);
  }
  for (const [chunk] of input.matchAll(cjk)) {
    const chars = Array.from(chunk);
    for (let i = 0; i < chars.length; i++) {
      feature(`char:${chars[i]}`, 0.3);
      if (i + 1 < chars.length) feature(`bigram:${chars[i]}${chars[i + 1]}`, 1);
      if (i + 2 < chars.length) feature(`trigram:${chars[i]}${chars[i + 1]}${chars[i + 2]}`, 1);
    }
  }

  const vector = Array<number>(dimension).fill(0);
  for (const [value, { count, weight }] of counts) {
    let hash = 2166136261;
    for (const char of value) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
    const bucket = (hash >>> 0) % dimension;
    vector[bucket] += (hash < 0 ? -1 : 1) * weight * Math.sqrt(count);
  }
  const magnitude = Math.hypot(...vector);
  return magnitude ? vector.map((value) => value / magnitude) : vector;
}
