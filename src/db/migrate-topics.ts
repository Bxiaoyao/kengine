import type Database from 'better-sqlite3';

export function migrateTopicManagement(db: Database.Database): void {
  db.transaction(() => {
    const columns = new Set(db.prepare<[], string>("SELECT name FROM pragma_table_info('topics')").pluck().all());
    if (!columns.has('pinned_at')) db.exec('ALTER TABLE topics ADD COLUMN pinned_at DATETIME');
    if (!columns.has('archived_at')) db.exec('ALTER TABLE topics ADD COLUMN archived_at DATETIME');
    if (!columns.has('curriculum_revision')) {
      db.exec('ALTER TABLE topics ADD COLUMN curriculum_revision INTEGER NOT NULL DEFAULT 0');
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS curriculum_previews (
        topic_id TEXT PRIMARY KEY NOT NULL REFERENCES topics(id),
        id TEXT NOT NULL UNIQUE,
        base_revision INTEGER NOT NULL,
        draft_json TEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `);
  }).immediate();
}
