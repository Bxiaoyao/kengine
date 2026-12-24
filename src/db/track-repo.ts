import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

export interface LearningTrack {
  id: string;
  discovery_id: string;
  discovery_version: number;
  title: string;
  status: "active" | "stopped" | "completed";
  topic_id: string | null;
  node_id: string | null;
  outcome: string | null;
  created_at: string;
  updated_at: string;
}

export interface TrackTask {
  id: string;
  track_id: string;
  position: number;
  prompt: string;
  criteria: string[];
  status: "open" | "done" | "skipped";
  first_answer: string | null;
  hint_used: boolean;
  verdict: string | null;
}

export interface AttachPreview {
  id: string;
  track_id: string;
  topic_id: string;
  node_id: string;
  summary: string;
  applied_at: string | null;
  created_at: string;
}

interface TaskRow extends Omit<TrackTask, "criteria" | "hint_used"> {
  criteria_json: string;
  hint_used: 0 | 1;
}

function toTask(row: TaskRow): TrackTask {
  const parsed: unknown = JSON.parse(row.criteria_json);
  return {
    id: row.id,
    track_id: row.track_id,
    position: row.position,
    prompt: row.prompt,
    criteria: Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [],
    status: row.status,
    first_answer: row.first_answer,
    hint_used: row.hint_used === 1,
    verdict: row.verdict,
  };
}

export class TrackRepository {
  constructor(private readonly db: Database.Database) {}

  getTrack(id: string): LearningTrack | undefined {
    return this.db.prepare<[string], LearningTrack>("SELECT * FROM learning_tracks WHERE id = ?").get(id);
  }

  findActive(discoveryId: string, version: number): LearningTrack | undefined {
    return this.db.prepare<[string, number], LearningTrack>(`
      SELECT * FROM learning_tracks WHERE discovery_id = ? AND discovery_version = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1
    `).get(discoveryId, version);
  }

  findLatest(discoveryId: string, version: number): LearningTrack | undefined {
    return this.db.prepare<[string, number], LearningTrack>(`
      SELECT * FROM learning_tracks WHERE discovery_id = ? AND discovery_version = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1
    `).get(discoveryId, version);
  }

  listTracks(): LearningTrack[] {
    return this.db.prepare<[], LearningTrack>("SELECT * FROM learning_tracks ORDER BY updated_at DESC, rowid DESC").all();
  }

  createTrack(input: {
    discovery_id: string; discovery_version: number; title: string;
    tasks: Array<{ prompt: string; criteria: string[] }>;
  }): LearningTrack {
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO learning_tracks (id, discovery_id, discovery_version, title, status)
      VALUES (?, ?, ?, ?, 'active')
    `).run(id, input.discovery_id, input.discovery_version, input.title);
    const insert = this.db.prepare(`
      INSERT INTO track_tasks (id, track_id, position, prompt, criteria_json, status)
      VALUES (?, ?, ?, ?, ?, 'open')
    `);
    input.tasks.forEach((task, index) => insert.run(randomUUID(), id, index + 1, task.prompt, JSON.stringify(task.criteria)));
    return this.getTrack(id)!;
  }

  listTasks(trackId: string): TrackTask[] {
    return this.db.prepare<[string], TaskRow>("SELECT * FROM track_tasks WHERE track_id = ? ORDER BY position").all(trackId).map(toTask);
  }

  getTask(trackId: string, position: number): TrackTask | undefined {
    const row = this.db.prepare<[string, number], TaskRow>("SELECT * FROM track_tasks WHERE track_id = ? AND position = ?").get(trackId, position);
    return row ? toTask(row) : undefined;
  }

  saveAnswer(trackId: string, position: number, answer: string, hintUsed: boolean): TrackTask {
    const current = this.getTask(trackId, position);
    if (!current) throw new Error("找不到这项短任务");
    if (current.first_answer) return current;
    this.db.prepare(`
      UPDATE track_tasks SET first_answer = ?, hint_used = ? WHERE track_id = ? AND position = ? AND first_answer IS NULL
    `).run(answer, hintUsed ? 1 : 0, trackId, position);
    this.touch(trackId);
    return this.getTask(trackId, position)!;
  }

  finishTask(trackId: string, position: number, status: "done" | "skipped", verdict: string | null): TrackTask {
    this.db.prepare(`
      UPDATE track_tasks SET status = ?, verdict = COALESCE(?, verdict) WHERE track_id = ? AND position = ?
    `).run(status, verdict, trackId, position);
    this.touch(trackId);
    return this.getTask(trackId, position)!;
  }

  setTrackStatus(id: string, status: LearningTrack["status"], outcome?: string | null): LearningTrack {
    this.db.prepare(`
      UPDATE learning_tracks SET status = ?, outcome = COALESCE(?, outcome), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?
    `).run(status, outcome ?? null, id);
    return this.getTrack(id)!;
  }

  attachTrack(id: string, topicId: string, nodeId: string): LearningTrack {
    this.db.prepare(`
      UPDATE learning_tracks SET topic_id = ?, node_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?
    `).run(topicId, nodeId, id);
    return this.getTrack(id)!;
  }

  savePreview(input: { track_id: string; topic_id: string; node_id: string; summary: string }): AttachPreview {
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO track_attach_previews (id, track_id, topic_id, node_id, summary) VALUES (?, ?, ?, ?, ?)
    `).run(id, input.track_id, input.topic_id, input.node_id, input.summary);
    return this.getPreview(id)!;
  }

  getPreview(id: string): AttachPreview | undefined {
    return this.db.prepare<[string], AttachPreview>("SELECT * FROM track_attach_previews WHERE id = ?").get(id);
  }

  markPreviewApplied(id: string): AttachPreview {
    this.db.prepare(`
      UPDATE track_attach_previews SET applied_at = COALESCE(applied_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) WHERE id = ?
    `).run(id);
    return this.getPreview(id)!;
  }

  private touch(trackId: string): void {
    this.db.prepare("UPDATE learning_tracks SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(trackId);
  }
}
