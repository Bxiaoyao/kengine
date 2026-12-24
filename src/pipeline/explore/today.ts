import type { Repository } from "../../db/index.js";
import type { DiscoveryRepository, DiscoveryEvent, PracticeAttempt } from "../../db/discovery-repo.js";
import type { Discovery } from "../../schemas/discovery.js";
import { allLocalDiscoveries, collectCardCandidates, type CardCandidate } from "./candidates.js";
import { discoveryById, publicDiscovery, trialDiscoveries } from "./catalog.js";
import { addShanghaiDays, shanghaiDay, shanghaiDayStartIso } from "./day.js";
import { selectDiscoveries } from "./select.js";

export interface TodayDiscovery {
  day: string;
  reason: string | null;
  discovery: ReturnType<typeof publicDiscovery> | null;
  revealed: boolean;
  first_attempt: PracticeAttempt | null;
  retest_attempt: PracticeAttempt | null;
  due_retests: Array<{
    discovery: Discovery;
    due_at: string;
    first_attempt: PracticeAttempt;
  }>;
  due_recalls: Array<{
    discovery: Discovery;
    due_at: string;
    prompt: string;
    first_attempt: PracticeAttempt;
  }>;
  practice_waiting: number;
  last_feedback: DiscoveryEvent | null;
  exhausted: boolean;
  empty_reason: string | null;
  alternates: Array<{ id: string; title: string; reason: string }>;
  continue_reading: { item_id: string; topic_id: string; title: string; heading: string | null } | null;
  open_questions: Array<{ id: string; question: string }>;
}

function cardPool(repo: Repository): CardCandidate[] {
  const topics = repo.listTopics();
  const items = new Map(topics.map((topic) => [topic.id, repo.listTopicItems(topic.id)]));
  return collectCardCandidates(topics, items);
}

export function resolveDiscovery(store: DiscoveryRepository, id: string, version?: number): Discovery | undefined {
  return discoveryById(id, version) ?? store.getStoredDiscovery(id, version);
}

function conceptMaps(discoveries: readonly Discovery[]) {
  return {
    concepts: new Map(discoveries.map((item) => [item.id, item.concept_key])),
    kinds: new Map(discoveries.map((item) => [item.id, item.kind])),
  };
}

function reasonsFor(cards: readonly CardCandidate[], openQuestion: string | undefined, explored: readonly Discovery[]): Map<string, string> {
  const reasons = new Map<string, string>();
  for (const card of cards) {
    reasons.set(card.id, openQuestion
      ? `你留下过「${openQuestion}」。这张卡来自「${card.topic_name}」的《${card.item_title}》，可以先核对该文依据。`
      : `来自你资料库「${card.topic_name}」中的《${card.item_title}》。`);
  }
  for (const item of explored) {
    reasons.set(item.id, "来自一次外部公开检索，已核对该来源中的原句。");
  }
  return reasons;
}

function discoveryOrigin(id: string): "trial" | "card" | "explore" {
  if (id.startsWith("card-")) return "card";
  if (id.startsWith("explore-")) return "explore";
  return "trial";
}

export function loadToday(repo: Repository, now: Date): TodayDiscovery {
  const store = repo.discoveries;
  const day = shanghaiDay(now);
  const cards = cardPool(repo);
  for (const card of cards) store.saveDiscovery(card, "card");
  const explored = store.listDiscoveries("explore");
  const catalog = allLocalDiscoveries([...cards, ...explored]);
  const { concepts, kinds } = conceptMaps(catalog);
  const open = store.listQuestions().find((question) => question.status === "open" || question.status === "saved");
  let batch = store.getBatch(day);
  if (!batch) {
    const selected = selectDiscoveries(catalog, {
      knownConceptKeys: store.knownConceptKeys(concepts),
      pausedKinds: store.pausedKinds(kinds),
      assignedIds: new Set(store.listBatches().map((item) => item.discovery_id)),
      shownDays: store.shownDays(concepts),
      reasons: reasonsFor(cards, open?.question, explored),
    }, day, 1)[0];
    if (selected) {
      store.saveDiscovery(selected.discovery, discoveryOrigin(selected.discovery.id));
      batch = store.saveBatch({
        batch_day: day,
        discovery_id: selected.discovery.id,
        discovery_version: selected.discovery.version,
        reason: selected.reason,
      });
    }
  }

  const discovery = batch ? resolveDiscovery(store, batch.discovery_id, batch.discovery_version) : undefined;
  const first = discovery ? store.getAttempt(discovery.id, discovery.version, "FIRST") ?? null : null;
  const retest = discovery ? store.getAttempt(discovery.id, discovery.version, "RETEST") ?? null : null;
  const revealed = Boolean(first) || Boolean(discovery && store.listEvents(discovery.id).some((event) =>
    event.event_type === "opened" && event.payload.reveal === true));
  const dueRecalls = store.listAttempts().flatMap((attempt) => {
    if (attempt.kind !== "FIRST" || !attempt.recall_due_at || attempt.recall_answer || attempt.recall_verdict === "cancelled") return [];
    if (attempt.recall_due_at > now.toISOString()) return [];
    const item = resolveDiscovery(store, attempt.discovery_id, attempt.discovery_version);
    return item ? [{ kind: "recall" as const, discovery: item, due_at: attempt.recall_due_at, prompt: item.prompt, first_attempt: attempt }] : [];
  });
  const dueRetests = store.listAttempts().flatMap((attempt) => {
    if (attempt.kind !== "FIRST" || !attempt.due_at || attempt.followup_status === "cancelled") return [];
    if (store.getAttempt(attempt.discovery_id, attempt.discovery_version, "RETEST")) return [];
    if (attempt.due_at > now.toISOString()) return [];
    const item = resolveDiscovery(store, attempt.discovery_id, attempt.discovery_version);
    return item ? [{ kind: "retest" as const, discovery: item, due_at: attempt.due_at, first_attempt: attempt }] : [];
  });
  const visiblePractice = [...dueRecalls, ...dueRetests].sort((left, right) => left.due_at.localeCompare(right.due_at)).slice(0, 2);
  const due = visiblePractice.flatMap((item) => item.kind === "retest" ? [item] : []);
  const recalls = visiblePractice.flatMap((item) => item.kind === "recall" ? [item] : []);
  const assigned = new Set(store.listBatches().map((item) => item.discovery_id));
  const alternates = selectDiscoveries(catalog.filter((item) => item.id !== discovery?.id), {
    knownConceptKeys: store.knownConceptKeys(concepts),
    pausedKinds: store.pausedKinds(kinds),
    assignedIds: assigned,
    shownDays: store.shownDays(concepts),
    reasons: reasonsFor(cards, open?.question, explored),
  }, day, 2).map((item) => ({ id: item.discovery.id, title: item.discovery.title, reason: item.reason }));

  const reading = repo.listTopics().flatMap((topic) => repo.listTopicItems(topic.id)).flatMap((item) => {
    const progress = store.getReadingProgress(item.id);
    return progress ? [{ item, progress }] : [];
  }).sort((left, right) => right.progress.updated_at.localeCompare(left.progress.updated_at))[0];

  return {
    day,
    reason: batch?.reason ?? null,
    discovery: discovery ? publicDiscovery(discovery, revealed) : null,
    revealed,
    first_attempt: first,
    retest_attempt: retest,
    due_retests: due,
    due_recalls: recalls,
    practice_waiting: dueRecalls.length + dueRetests.length - visiblePractice.length,
    last_feedback: discovery ? store.lastActiveFeedback(discovery.id) ?? null : null,
    exhausted: !discovery && assigned.size >= catalog.length,
    empty_reason: discovery ? null : catalog.length === 0
      ? "还没有可展示的本地问题。"
      : "今天没有可展示的新问题。已知或暂停的方向不会被强行补位。",
    alternates,
    continue_reading: reading ? {
      item_id: reading.item.id,
      topic_id: reading.item.topic_id,
      title: reading.item.title,
      heading: reading.progress.heading,
    } : null,
    open_questions: store.listQuestions().filter((question) => question.status !== "answered").slice(0, 5)
      .map((question) => ({ id: question.id, question: question.question })),
  };
}

export function scheduleRetestAt(now: Date): string {
  return shanghaiDayStartIso(addShanghaiDays(shanghaiDay(now), 7));
}

export function scheduleRecallAt(now: Date): string {
  return shanghaiDayStartIso(addShanghaiDays(shanghaiDay(now), 1));
}

export function deferPracticeAt(currentDue: string, now: Date): string {
  const today = shanghaiDay(now);
  const currentDay = shanghaiDay(new Date(currentDue));
  const base = currentDay > today ? currentDay : today;
  return shanghaiDayStartIso(addShanghaiDays(base, 1));
}
