import type { Discovery, DiscoveryKind } from "../../schemas/discovery.js";
import { daysBetween, shanghaiDayIndex } from "./day.js";

export interface DiscoverySignals {
  knownConceptKeys: ReadonlySet<string>;
  pausedKinds: ReadonlySet<DiscoveryKind>;
  assignedIds: ReadonlySet<string>;
  shownDays: ReadonlyMap<string, string>;
  cooldownDays?: number;
  reasons?: ReadonlyMap<string, string>;
}

export interface SelectedDiscovery {
  discovery: Discovery;
  reason: string;
}

const kindReason: Record<Discovery["kind"], string> = {
  gap: "今天先看一个身边容易漏掉的前提。",
  counterexample: "今天用一个反例检查原来的直觉。",
  explore: "今天换个领域，来自一次自由探索。",
};

export function selectDiscoveries(
  candidates: readonly Discovery[],
  signals: DiscoverySignals,
  day: string,
  budget: number,
): SelectedDiscovery[] {
  if (budget <= 0 || !candidates.length) return [];
  const cooldownDays = signals.cooldownDays ?? 14;
  const unused = candidates.filter((candidate) => !signals.assignedIds.has(candidate.id));
  if (!unused.length) return [];

  const eligible = unused.filter((candidate) => {
    if (signals.knownConceptKeys.has(candidate.concept_key)) return false;
    if (signals.pausedKinds.has(candidate.kind)) return false;
    const shown = signals.shownDays.get(candidate.concept_key);
    return shown === undefined || daysBetween(shown, day) >= cooldownDays;
  });
  const pool = eligible.length ? eligible : unused.filter((candidate) =>
    !signals.knownConceptKeys.has(candidate.concept_key) && !signals.pausedKinds.has(candidate.kind));
  if (!pool.length) return [];

  const start = shanghaiDayIndex(day) % candidates.length;
  const ordered = [...candidates.slice(start), ...candidates.slice(0, start)];
  const selected: SelectedDiscovery[] = [];
  const usedConcepts = new Set<string>();
  for (const candidate of ordered) {
    if (selected.length >= budget) break;
    if (!pool.some((item) => item.id === candidate.id) || usedConcepts.has(candidate.concept_key)) continue;
    usedConcepts.add(candidate.concept_key);
    selected.push({ discovery: candidate, reason: signals.reasons?.get(candidate.id) ?? kindReason[candidate.kind] });
  }
  return selected;
}
