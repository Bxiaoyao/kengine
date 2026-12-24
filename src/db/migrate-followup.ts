import type Database from "better-sqlite3";

export function migrateFollowup(db: Database.Database): void {
  const columns = new Set(db.prepare("PRAGMA table_info(practice_attempts)").all().map((row) => String((row as { name: string }).name)));
  const add = (name: string, definition: string) => {
    if (!columns.has(name)) db.exec(`ALTER TABLE practice_attempts ADD COLUMN ${name} ${definition}`);
  };
  db.transaction(() => {
    add("recall_due_at", "TEXT");
    add("recall_answer", "TEXT");
    add("recall_verdict", "TEXT");
    add("followup_status", "TEXT");
  }).immediate();
}
