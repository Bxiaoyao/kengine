import type Database from "better-sqlite3";

export function migrateDiscoveryP2(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS learning_tracks (
        id TEXT PRIMARY KEY NOT NULL,
        discovery_id TEXT NOT NULL,
        discovery_version INTEGER NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('active', 'stopped', 'completed')),
        topic_id TEXT,
        node_id TEXT,
        outcome TEXT,
        created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE IF NOT EXISTS track_tasks (
        id TEXT PRIMARY KEY NOT NULL,
        track_id TEXT NOT NULL,
        position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 3),
        prompt TEXT NOT NULL,
        criteria_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('open', 'done', 'skipped')),
        first_answer TEXT,
        hint_used INTEGER NOT NULL DEFAULT 0 CHECK(hint_used IN (0, 1)),
        verdict TEXT,
        UNIQUE(track_id, position)
      );
      CREATE TABLE IF NOT EXISTS track_attach_previews (
        id TEXT PRIMARY KEY NOT NULL,
        track_id TEXT NOT NULL,
        topic_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        summary TEXT NOT NULL,
        applied_at TEXT,
        created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `);
  }).immediate();
}
