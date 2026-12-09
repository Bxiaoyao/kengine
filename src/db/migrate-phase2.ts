import type Database from 'better-sqlite3';

const additions = {
  curriculum_nodes: {
    pos_x: 'REAL',
    pos_y: 'REAL',
    node_kind: "TEXT NOT NULL DEFAULT 'CURRICULUM' CHECK(node_kind IN ('CURRICULUM', 'NOTE'))",
  },
  knowledge_items: {
    is_read: 'BOOLEAN NOT NULL DEFAULT 0 CHECK(is_read IN (0, 1))',
    read_at: 'DATETIME',
    annotations_json: "TEXT NOT NULL DEFAULT '[]'",
    interactive_exhibit_json: 'TEXT',
    quiz_json: 'TEXT',
  },
} as const;

export function migratePhase2(db: Database.Database): void {
  db.transaction(() => {
    for (const [table, columns] of Object.entries(additions)) {
      const existing = new Set(db.prepare<[string], string>('SELECT name FROM pragma_table_info(?)').pluck().all(table));
      for (const [name, type] of Object.entries(columns)) {
        if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      }
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS user_highlights (
        id TEXT PRIMARY KEY NOT NULL,
        topic_id TEXT NOT NULL REFERENCES topics(id),
        item_id TEXT NOT NULL REFERENCES knowledge_items(id),
        quote_text TEXT NOT NULL,
        note_text TEXT NOT NULL DEFAULT '',
        created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE INDEX IF NOT EXISTS user_highlights_topic_idx ON user_highlights(topic_id, created_at);

      CREATE TABLE IF NOT EXISTS study_chats (
        id TEXT PRIMARY KEY NOT NULL,
        scope_type TEXT NOT NULL CHECK(scope_type IN ('COMPANION', 'SYNTHESIS')),
        topic_id TEXT NOT NULL REFERENCES topics(id),
        item_id TEXT REFERENCES knowledge_items(id),
        source_item_ids_json TEXT NOT NULL DEFAULT '[]',
        role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        citations_json TEXT NOT NULL DEFAULT '[]',
        created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        CHECK((scope_type = 'COMPANION') = (item_id IS NOT NULL))
      );
      CREATE INDEX IF NOT EXISTS study_chats_scope_idx ON study_chats(topic_id, scope_type, item_id);
      CREATE INDEX IF NOT EXISTS pipeline_runs_topic_idx ON pipeline_runs(topic_id, created_at);
    `);
  }).immediate();
}

export function migrateLearningJournal(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS learning_entries (
      id TEXT PRIMARY KEY NOT NULL,
      topic_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('note', 'completed', 'reopened')),
      text TEXT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      FOREIGN KEY(node_id, topic_id) REFERENCES curriculum_nodes(id, topic_id)
    );
    CREATE INDEX IF NOT EXISTS learning_entries_topic_idx ON learning_entries(topic_id, created_at DESC);
  `);
}
