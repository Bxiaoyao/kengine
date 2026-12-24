import type Database from "better-sqlite3";

export function migrateDiscoveryP1(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS discoveries (
        id TEXT PRIMARY KEY NOT NULL,
        version INTEGER NOT NULL,
        concept_key TEXT NOT NULL,
        origin TEXT NOT NULL CHECK(origin IN ('trial', 'card')),
        payload_json TEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE IF NOT EXISTS discovery_sources (
        discovery_id TEXT NOT NULL,
        item_id TEXT,
        topic_id TEXT,
        url TEXT,
        title TEXT NOT NULL,
        locator TEXT,
        checked_on TEXT,
        PRIMARY KEY (discovery_id, title, locator)
      );
      CREATE TABLE IF NOT EXISTS learning_questions (
        id TEXT PRIMARY KEY NOT NULL,
        question TEXT NOT NULL,
        topic_id TEXT,
        status TEXT NOT NULL CHECK(status IN ('open', 'answered', 'saved')),
        answer_json TEXT,
        created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE IF NOT EXISTS reading_progress (
        item_id TEXT PRIMARY KEY NOT NULL,
        heading TEXT,
        scroll_ratio REAL,
        draft TEXT,
        updated_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `);
  }).immediate();
}
