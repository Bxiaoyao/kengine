import type Database from "better-sqlite3";

export function migrateExplore(db: Database.Database): void {
  db.transaction(() => {
    const discoveries = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'discoveries'").get();
    if (discoveries) {
      db.exec(`
        CREATE TABLE discoveries_v2 (
          id TEXT PRIMARY KEY NOT NULL,
          version INTEGER NOT NULL,
          concept_key TEXT NOT NULL,
          origin TEXT NOT NULL CHECK(origin IN ('trial', 'card', 'explore')),
          payload_json TEXT NOT NULL,
          created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );
        INSERT INTO discoveries_v2 (id, version, concept_key, origin, payload_json, created_at)
        SELECT id, version, concept_key, origin, payload_json, created_at FROM discoveries;
        DROP TABLE discoveries;
        ALTER TABLE discoveries_v2 RENAME TO discoveries;
      `);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS explore_runs (
        id TEXT PRIMARY KEY NOT NULL,
        batch_day TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'blocked', 'failed')),
        queries_json TEXT NOT NULL,
        rejections_json TEXT NOT NULL DEFAULT '[]',
        discovery_ids_json TEXT NOT NULL DEFAULT '[]',
        search_calls INTEGER NOT NULL DEFAULT 0,
        fetch_calls INTEGER NOT NULL DEFAULT 0,
        cache_hits INTEGER NOT NULL DEFAULT 0,
        estimated_cost_cny REAL,
        unknown_cost INTEGER NOT NULL DEFAULT 0 CHECK(unknown_cost IN (0, 1)),
        error TEXT,
        created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE INDEX IF NOT EXISTS explore_runs_day ON explore_runs (batch_day, created_at);
      CREATE TABLE IF NOT EXISTS explore_cache (
        cache_key TEXT PRIMARY KEY NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('search', 'body')),
        payload_json TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `);
  }).immediate();
}
