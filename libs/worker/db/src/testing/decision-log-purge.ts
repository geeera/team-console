/**
 * Test-only: the decision log (#1327, migrations 0068 and 0069) is never deleted, and its rows (and their `import_map` rows)
 * reference `projects`, so a spec that resets its projects between cases clears them first. Drops the delete guards,
 * clears the log, its links, its edit markers, its index and its `import_map` rows, and restores the guards byte for byte, in one batch.
 * Never available to Worker code (`@worker/db/testing`, #1297).
 */
const GUARDS = [
  'decision_log_never_deleted',
  'decision_log_links_append_only_delete',
  'decision_log_edits_never_deleted',
  'import_map_append_only_delete',
];

export async function purgeDecisionLog(db: D1Database): Promise<void> {
  const placeholders = GUARDS.map((_, index) => `?${String(index + 1)}`).join(', ');
  const { results } = await db
    .prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name IN (${placeholders})`)
    .bind(...GUARDS)
    .all<{ name: string; sql: string }>();
  if (results.length !== GUARDS.length) {
    throw new Error('purgeDecisionLog: a delete guard of 0068, 0069 or 0015 is missing');
  }
  await db.batch([
    ...results.map((guard) => db.prepare(`DROP TRIGGER ${guard.name}`)),
    db.prepare(`INSERT INTO decision_log_fts (decision_log_fts) VALUES ('delete-all')`),
    db.prepare('DELETE FROM decision_log_links'),
    db.prepare('DELETE FROM decision_log_edits'),
    db.prepare('DELETE FROM decision_log'),
    db.prepare(`DELETE FROM import_map WHERE target_table = 'decision_log'`),
    // Import runs reference projects too (mutable, no guard).
    db.prepare(`DELETE FROM imports WHERE kind = 'decisions'`),
    ...results.map((guard) => db.prepare(guard.sql)),
  ]);
}
