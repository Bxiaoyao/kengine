import type Database from "better-sqlite3";

export function migrateDiscovery(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS discovery_batches (
        batch_day TEXT PRIMARY KEY NOT NULL,
        discovery_id TEXT NOT NULL,
        discovery_version INTEGER NOT NULL,
        reason TEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE IF NOT EXISTS discovery_events (
        id TEXT PRIMARY KEY NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        batch_day TEXT NOT NULL,
        discovery_id TEXT NOT NULL,
        discovery_version INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        undone_event_id TEXT,
        created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE IF NOT EXISTS practice_attempts (
        id TEXT PRIMARY KEY NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        discovery_id TEXT NOT NULL,
        discovery_version INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('FIRST', 'RETEST')),
        prompt TEXT NOT NULL,
        first_answer TEXT,
        hint_used INTEGER NOT NULL DEFAULT 0 CHECK(hint_used IN (0, 1)),
        revised_answer TEXT,
        verdict TEXT,
        due_at TEXT,
        created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE INDEX IF NOT EXISTS discovery_events_discovery ON discovery_events (discovery_id, created_at);
      CREATE INDEX IF NOT EXISTS practice_attempts_discovery ON practice_attempts (discovery_id, kind, created_at);
    `);
  }).immediate();
}
