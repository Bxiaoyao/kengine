import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { Discovery, DiscoveryEventType, DiscoveryKind, PracticeKind, PracticeVerdict } from "../schemas/discovery.js";
import { discoverySchema } from "../schemas/discovery.js";
import { RepositoryConflictError, RepositoryInputError } from "./errors.js";

export interface DiscoveryBatch {
  batch_day: string;
  discovery_id: string;
  discovery_version: number;
  reason: string;
  created_at: string;
}

export interface DiscoveryEvent {
  id: string;
  idempotency_key: string;
  batch_day: string;
  discovery_id: string;
  discovery_version: number;
  event_type: DiscoveryEventType;
  payload: Record<string, unknown>;
  undone_event_id: string | null;
  created_at: string;
}

export interface PracticeAttempt {
  id: string;
  idempotency_key: string;
  discovery_id: string;
  discovery_version: number;
  kind: PracticeKind;
  prompt: string;
  first_answer: string | null;
  hint_used: boolean;
  revised_answer: string | null;
  verdict: PracticeVerdict | null;
  due_at: string | null;
  recall_due_at: string | null;
  recall_answer: string | null;
  recall_verdict: string | null;
  followup_status: string | null;
  created_at: string;
}

interface EventRow extends Omit<DiscoveryEvent, "payload" | "event_type"> {
  event_type: string;
  payload_json: string;
}

interface AttemptRow extends Omit<PracticeAttempt, "hint_used" | "kind" | "verdict" | "recall_due_at" | "recall_answer" | "recall_verdict" | "followup_status"> {
  hint_used: 0 | 1;
  kind: string;
  verdict: string | null;
  recall_due_at?: string | null;
  recall_answer?: string | null;
  recall_verdict?: string | null;
  followup_status?: string | null;
}

const feedbackTypes = new Set<DiscoveryEventType>(["known", "useful", "try", "skip", "pause"]);

function parsePayload(value: string): Record<string, unknown> {
  const parsed = JSON.parse(value) as unknown;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

function toEvent(row: EventRow): DiscoveryEvent {
  return { ...row, event_type: row.event_type as DiscoveryEventType, payload: parsePayload(row.payload_json) };
}

function toAttempt(row: AttemptRow): PracticeAttempt {
  return {
    ...row,
    kind: row.kind as PracticeKind,
    hint_used: row.hint_used === 1,
    verdict: row.verdict as PracticeVerdict | null,
    recall_due_at: row.recall_due_at ?? null,
    recall_answer: row.recall_answer ?? null,
    recall_verdict: row.recall_verdict ?? null,
    followup_status: row.followup_status ?? null,
  };
}

export class DiscoveryRepository {
  constructor(private readonly db: Database.Database) {}

  getBatch(day: string): DiscoveryBatch | undefined {
    return this.db.prepare<[string], DiscoveryBatch>("SELECT * FROM discovery_batches WHERE batch_day = ?").get(day);
  }

  saveBatch(batch: Omit<DiscoveryBatch, "created_at">): DiscoveryBatch {
    this.db.prepare(`
      INSERT INTO discovery_batches (batch_day, discovery_id, discovery_version, reason)
      VALUES (@batch_day, @discovery_id, @discovery_version, @reason)
      ON CONFLICT(batch_day) DO NOTHING
    `).run(batch);
    return this.getBatch(batch.batch_day)!;
  }

  listBatches(): DiscoveryBatch[] {
    return this.db.prepare<[], DiscoveryBatch>("SELECT * FROM discovery_batches ORDER BY batch_day").all();
  }

  getEventByKey(key: string): DiscoveryEvent | undefined {
    const row = this.db.prepare<[string], EventRow>("SELECT * FROM discovery_events WHERE idempotency_key = ?").get(key);
    return row ? toEvent(row) : undefined;
  }

  listEvents(discoveryId?: string): DiscoveryEvent[] {
    const rows = discoveryId
      ? this.db.prepare<[string], EventRow>("SELECT * FROM discovery_events WHERE discovery_id = ? ORDER BY created_at, rowid").all(discoveryId)
      : this.db.prepare<[], EventRow>("SELECT * FROM discovery_events ORDER BY created_at, rowid").all();
    return rows.map(toEvent);
  }

  addEvent(input: {
    idempotency_key: string;
    batch_day: string;
    discovery_id: string;
    discovery_version: number;
    event_type: DiscoveryEventType;
    payload?: Record<string, unknown>;
    undone_event_id?: string | null;
  }): DiscoveryEvent {
    const existing = this.getEventByKey(input.idempotency_key);
    if (existing) {
      if (existing.discovery_id !== input.discovery_id || existing.event_type !== input.event_type) {
        throw new RepositoryConflictError("同一幂等键不能改写为另一次操作");
      }
      return existing;
    }
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO discovery_events (id, idempotency_key, batch_day, discovery_id, discovery_version, event_type, payload_json, undone_event_id)
      VALUES (@id, @idempotency_key, @batch_day, @discovery_id, @discovery_version, @event_type, @payload_json, @undone_event_id)
    `).run({
      id,
      idempotency_key: input.idempotency_key,
      batch_day: input.batch_day,
      discovery_id: input.discovery_id,
      discovery_version: input.discovery_version,
      event_type: input.event_type,
      payload_json: JSON.stringify(input.payload ?? {}),
      undone_event_id: input.undone_event_id ?? null,
    });
    return this.getEventByKey(input.idempotency_key)!;
  }

  lastActiveFeedback(discoveryId: string): DiscoveryEvent | undefined {
    const events = this.listEvents(discoveryId);
    const undone = new Set(events.filter((event) => event.event_type === "undo" && event.undone_event_id).map((event) => event.undone_event_id));
    return [...events].reverse().find((event) => feedbackTypes.has(event.event_type) && !undone.has(event.id));
  }

  knownConceptKeys(conceptByDiscovery: ReadonlyMap<string, string>): Set<string> {
    const keys = new Set<string>();
    for (const discoveryId of new Set(this.listEvents().map((event) => event.discovery_id))) {
      const feedback = this.lastActiveFeedback(discoveryId);
      const concept = conceptByDiscovery.get(discoveryId);
      if (feedback?.event_type === "known" && concept) keys.add(concept);
    }
    return keys;
  }

  pausedKinds(kindByDiscovery: ReadonlyMap<string, DiscoveryKind>): Set<DiscoveryKind> {
    const kinds = new Set<DiscoveryKind>();
    for (const discoveryId of new Set(this.listEvents().map((event) => event.discovery_id))) {
      const feedback = this.lastActiveFeedback(discoveryId);
      const kind = kindByDiscovery.get(discoveryId);
      if (feedback?.event_type === "pause" && kind) kinds.add(kind);
    }
    return kinds;
  }

  shownDays(conceptByDiscovery: ReadonlyMap<string, string>): Map<string, string> {
    const shown = new Map<string, string>();
    for (const batch of this.listBatches()) {
      const concept = conceptByDiscovery.get(batch.discovery_id);
      if (concept) shown.set(concept, batch.batch_day);
    }
    return shown;
  }

  getAttemptByKey(key: string): PracticeAttempt | undefined {
    const row = this.db.prepare<[string], AttemptRow>("SELECT * FROM practice_attempts WHERE idempotency_key = ?").get(key);
    return row ? toAttempt(row) : undefined;
  }

  getAttempt(discoveryId: string, version: number, kind: PracticeKind): PracticeAttempt | undefined {
    const row = this.db.prepare<[string, number, string], AttemptRow>(`
      SELECT * FROM practice_attempts WHERE discovery_id = ? AND discovery_version = ? AND kind = ? ORDER BY created_at LIMIT 1
    `).get(discoveryId, version, kind);
    return row ? toAttempt(row) : undefined;
  }

  listAttempts(): PracticeAttempt[] {
    return this.db.prepare<[], AttemptRow>("SELECT * FROM practice_attempts ORDER BY created_at, rowid").all().map(toAttempt);
  }

  addAttempt(input: {
    idempotency_key: string;
    discovery_id: string;
    discovery_version: number;
    kind: PracticeKind;
    prompt: string;
    first_answer?: string | null;
    hint_used?: boolean;
    revised_answer?: string | null;
    verdict?: PracticeVerdict | null;
    due_at?: string | null;
  }): PracticeAttempt {
    const existing = this.getAttemptByKey(input.idempotency_key);
    if (existing) {
      if (existing.discovery_id !== input.discovery_id || existing.kind !== input.kind) {
        throw new RepositoryConflictError("同一幂等键不能改写为另一次作答");
      }
      return existing;
    }
    const prior = this.getAttempt(input.discovery_id, input.discovery_version, input.kind);
    if (prior) return prior;
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO practice_attempts (
        id, idempotency_key, discovery_id, discovery_version, kind, prompt, first_answer, hint_used, revised_answer, verdict, due_at
      ) VALUES (
        @id, @idempotency_key, @discovery_id, @discovery_version, @kind, @prompt, @first_answer, @hint_used, @revised_answer, @verdict, @due_at
      )
    `).run({
      id,
      idempotency_key: input.idempotency_key,
      discovery_id: input.discovery_id,
      discovery_version: input.discovery_version,
      kind: input.kind,
      prompt: input.prompt,
      first_answer: input.first_answer ?? null,
      hint_used: input.hint_used ? 1 : 0,
      revised_answer: input.revised_answer ?? null,
      verdict: input.verdict ?? null,
      due_at: input.due_at ?? null,
    });
    return this.getAttemptByKey(input.idempotency_key)!;
  }

  scheduleRetest(discoveryId: string, version: number, dueAt: string, recallDueAt?: string): PracticeAttempt {
    const first = this.getAttempt(discoveryId, version, "FIRST");
    if (!first) throw new RepositoryInputError("请先完成首次作答，再安排换题复测");
    this.db.prepare(`
      UPDATE practice_attempts
      SET due_at = COALESCE(due_at, ?), recall_due_at = COALESCE(recall_due_at, ?)
      WHERE id = ?
    `).run(dueAt, recallDueAt ?? null, first.id);
    return this.getAttempt(discoveryId, version, "FIRST")!;
  }

  saveRecall(discoveryId: string, version: number, answer: string): PracticeAttempt {
    const first = this.getAttempt(discoveryId, version, "FIRST");
    if (!first?.recall_due_at) throw new RepositoryInputError("这道题还没有安排次日回忆");
    if (first.recall_verdict === "cancelled") throw new RepositoryConflictError("这次回忆已经取消");
    if (first.recall_answer) return first;
    this.db.prepare("UPDATE practice_attempts SET recall_answer = ? WHERE id = ? AND recall_answer IS NULL").run(answer, first.id);
    return this.getAttempt(discoveryId, version, "FIRST")!;
  }

  deferFollowup(discoveryId: string, version: number, kind: "RECALL" | "RETEST", dueAt: string): PracticeAttempt {
    const first = this.getAttempt(discoveryId, version, "FIRST");
    if (!first) throw new RepositoryInputError("找不到这次练习");
    if (kind === "RECALL") {
      if (!first.recall_due_at || first.recall_answer || first.recall_verdict === "cancelled") {
        throw new RepositoryConflictError("这次回忆不能再延期");
      }
      this.db.prepare("UPDATE practice_attempts SET recall_due_at = ? WHERE id = ?").run(dueAt, first.id);
    } else {
      if (!first.due_at || first.followup_status === "cancelled" || this.getAttempt(discoveryId, version, "RETEST")) {
        throw new RepositoryConflictError("这次换题复测不能再延期");
      }
      this.db.prepare("UPDATE practice_attempts SET due_at = ? WHERE id = ?").run(dueAt, first.id);
    }
    return this.getAttempt(discoveryId, version, "FIRST")!;
  }

  cancelFollowup(discoveryId: string, version: number, kind: "RECALL" | "RETEST"): PracticeAttempt {
    const first = this.getAttempt(discoveryId, version, "FIRST");
    if (!first) throw new RepositoryInputError("找不到这次练习");
    if (kind === "RECALL") {
      if (!first.recall_due_at || first.recall_answer) throw new RepositoryConflictError("这次回忆不能取消");
      this.db.prepare("UPDATE practice_attempts SET recall_verdict = 'cancelled' WHERE id = ?").run(first.id);
    } else {
      if (!first.due_at || this.getAttempt(discoveryId, version, "RETEST")) throw new RepositoryConflictError("这次换题复测不能取消");
      this.db.prepare("UPDATE practice_attempts SET followup_status = 'cancelled' WHERE id = ?").run(first.id);
    }
    return this.getAttempt(discoveryId, version, "FIRST")!;
  }

  markHintUsed(discoveryId: string, version: number, kind: PracticeKind): PracticeAttempt | undefined {
    const attempt = this.getAttempt(discoveryId, version, kind);
    if (!attempt) return undefined;
    this.db.prepare("UPDATE practice_attempts SET hint_used = 1 WHERE id = ?").run(attempt.id);
    return this.getAttempt(discoveryId, version, kind);
  }

  listDiscoveries(origin?: "trial" | "card" | "explore"): Discovery[] {
    const rows = origin
      ? this.db.prepare<[string], { payload_json: string }>("SELECT payload_json FROM discoveries WHERE origin = ? ORDER BY created_at, id").all(origin)
      : this.db.prepare<[], { payload_json: string }>("SELECT payload_json FROM discoveries ORDER BY created_at, id").all();
    return rows.flatMap((row) => {
      const parsed = discoverySchema.safeParse(JSON.parse(row.payload_json));
      return parsed.success ? [parsed.data] : [];
    });
  }

  saveDiscovery(discovery: Discovery, origin: "trial" | "card" | "explore"): Discovery {
    this.db.prepare(`
      INSERT INTO discoveries (id, version, concept_key, origin, payload_json)
      VALUES (@id, @version, @concept_key, @origin, @payload_json)
      ON CONFLICT(id) DO UPDATE SET version = excluded.version, concept_key = excluded.concept_key,
        origin = excluded.origin, payload_json = excluded.payload_json
    `).run({
      id: discovery.id,
      version: discovery.version,
      concept_key: discovery.concept_key,
      origin,
      payload_json: JSON.stringify(discovery),
    });
    this.db.prepare("DELETE FROM discovery_sources WHERE discovery_id = ?").run(discovery.id);
    const insert = this.db.prepare(`
      INSERT INTO discovery_sources (discovery_id, item_id, topic_id, url, title, locator, checked_on)
      VALUES (@discovery_id, @item_id, @topic_id, @url, @title, @locator, @checked_on)
    `);
    for (const source of discovery.sources) {
      insert.run({
        discovery_id: discovery.id,
        item_id: source.item_id ?? null,
        topic_id: source.topic_id ?? null,
        url: source.url ?? null,
        title: source.title,
        locator: source.locator ?? "",
        checked_on: discovery.checked_on,
      });
    }
    return discovery;
  }

  getStoredDiscovery(id: string, version?: number): Discovery | undefined {
    const row = this.db.prepare<[string], { payload_json: string; version: number }>(
      "SELECT payload_json, version FROM discoveries WHERE id = ?",
    ).get(id);
    if (!row || (version !== undefined && row.version !== version)) return undefined;
    return discoverySchema.parse(JSON.parse(row.payload_json));
  }

  saveQuestion(input: { question: string; topic_id?: string | null; status: "open" | "answered" | "saved"; answer?: unknown }): {
    id: string; question: string; topic_id: string | null; status: string; answer_json: string | null; created_at: string;
  } {
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO learning_questions (id, question, topic_id, status, answer_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, input.question, input.topic_id ?? null, input.status, input.answer === undefined ? null : JSON.stringify(input.answer));
    return this.db.prepare<[string], { id: string; question: string; topic_id: string | null; status: string; answer_json: string | null; created_at: string }>(
      "SELECT * FROM learning_questions WHERE id = ?",
    ).get(id)!;
  }

  listQuestions(): Array<{ id: string; question: string; topic_id: string | null; status: string; answer_json: string | null; created_at: string }> {
    return this.db.prepare("SELECT * FROM learning_questions ORDER BY created_at DESC, rowid DESC").all() as Array<{
      id: string; question: string; topic_id: string | null; status: string; answer_json: string | null; created_at: string;
    }>;
  }

  resolveQuestion(id: string): { id: string; question: string; topic_id: string | null; status: string; answer_json: string | null; created_at: string } | undefined {
    this.db.prepare("UPDATE learning_questions SET status = 'answered' WHERE id = ?").run(id);
    return this.db.prepare<[string], { id: string; question: string; topic_id: string | null; status: string; answer_json: string | null; created_at: string }>(
      "SELECT * FROM learning_questions WHERE id = ?",
    ).get(id);
  }

  getReadingProgress(itemId: string): { item_id: string; heading: string | null; scroll_ratio: number | null; draft: string | null; updated_at: string } | undefined {
    return this.db.prepare<[string], { item_id: string; heading: string | null; scroll_ratio: number | null; draft: string | null; updated_at: string }>(
      "SELECT * FROM reading_progress WHERE item_id = ?",
    ).get(itemId);
  }

  saveReadingProgress(itemId: string, patch: { heading?: string | null; scroll_ratio?: number | null; draft?: string | null }) {
    const current = this.getReadingProgress(itemId);
    this.db.prepare(`
      INSERT INTO reading_progress (item_id, heading, scroll_ratio, draft, updated_at)
      VALUES (@item_id, @heading, @scroll_ratio, @draft, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(item_id) DO UPDATE SET heading = excluded.heading, scroll_ratio = excluded.scroll_ratio,
        draft = excluded.draft, updated_at = excluded.updated_at
    `).run({
      item_id: itemId,
      heading: patch.heading === undefined ? current?.heading ?? null : patch.heading,
      scroll_ratio: patch.scroll_ratio === undefined ? current?.scroll_ratio ?? null : patch.scroll_ratio,
      draft: patch.draft === undefined ? current?.draft ?? null : patch.draft,
    });
    return this.getReadingProgress(itemId)!;
  }

  insertExploreRun(input: {
    id: string; batch_day: string; status: "running" | "completed" | "blocked" | "failed"; queries: unknown;
  }): void {
    this.db.prepare(`
      INSERT INTO explore_runs (id, batch_day, status, queries_json) VALUES (?, ?, ?, ?)
    `).run(input.id, input.batch_day, input.status, JSON.stringify(input.queries));
  }

  finishExploreRun(id: string, patch: {
    status: "completed" | "blocked" | "failed";
    rejections: unknown;
    discovery_ids: readonly string[];
    search_calls: number;
    fetch_calls: number;
    cache_hits: number;
    estimated_cost_cny: number | null;
    unknown_cost: boolean;
    error?: string | null;
  }): void {
    this.db.prepare(`
      UPDATE explore_runs SET status = @status, rejections_json = @rejections_json, discovery_ids_json = @discovery_ids_json,
        search_calls = @search_calls, fetch_calls = @fetch_calls, cache_hits = @cache_hits,
        estimated_cost_cny = @estimated_cost_cny, unknown_cost = @unknown_cost, error = @error
      WHERE id = @id
    `).run({
      id,
      status: patch.status,
      rejections_json: JSON.stringify(patch.rejections),
      discovery_ids_json: JSON.stringify(patch.discovery_ids),
      search_calls: patch.search_calls,
      fetch_calls: patch.fetch_calls,
      cache_hits: patch.cache_hits,
      estimated_cost_cny: patch.estimated_cost_cny,
      unknown_cost: patch.unknown_cost ? 1 : 0,
      error: patch.error ?? null,
    });
  }

  listExploreRuns(day?: string): Array<{
    id: string; batch_day: string; status: string; queries_json: string; search_calls: number; fetch_calls: number;
    cache_hits: number; estimated_cost_cny: number | null; unknown_cost: number; error: string | null; created_at: string;
  }> {
    return (day
      ? this.db.prepare("SELECT * FROM explore_runs WHERE batch_day = ? ORDER BY created_at, rowid").all(day)
      : this.db.prepare("SELECT * FROM explore_runs ORDER BY created_at, rowid").all()) as Array<{
      id: string; batch_day: string; status: string; queries_json: string; search_calls: number; fetch_calls: number;
      cache_hits: number; estimated_cost_cny: number | null; unknown_cost: number; error: string | null; created_at: string;
    }>;
  }

  getExploreCache(key: string, nowIso: string): { payload_json: string } | undefined {
    return this.db.prepare<[string, string], { payload_json: string }>(`
      SELECT payload_json FROM explore_cache WHERE cache_key = ? AND expires_at > ?
    `).get(key, nowIso);
  }

  saveExploreCache(key: string, kind: "search" | "body", payload: unknown, expiresAt: string): void {
    this.db.prepare(`
      INSERT INTO explore_cache (cache_key, kind, payload_json, expires_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET kind = excluded.kind, payload_json = excluded.payload_json, expires_at = excluded.expires_at
    `).run(key, kind, JSON.stringify(payload), expiresAt);
  }
}
