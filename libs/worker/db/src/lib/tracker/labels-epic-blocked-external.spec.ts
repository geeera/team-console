import { env } from 'cloudflare:test';
import { seedGitHubProject, seedTrackerProject } from '../../testing/tracker-kit';
import { LABELS_SEED } from './labels-seed';

const NEW_LABELS = ['epic', 'blocked:external'];

// Migration 0067 runs once at deploy over projects that cut over before plugin 0.12.0; here it is replayed over a
// project made to look like one.
async function replayMigration(): Promise<void> {
  const migration = env.TEST_MIGRATIONS.find((m) => m.name.startsWith('0067_'));
  if (!migration) {
    throw new Error('migration 0067 is missing');
  }
  await env.DB.batch(migration.queries.map((query) => env.DB.prepare(query)));
}

const labelsOf = async (slug: string) =>
  (
    await env.DB.prepare(
      'SELECT name, color, description, builtin FROM labels WHERE project_slug = ?1 ORDER BY name',
    )
      .bind(slug)
      .all<{ name: string; color: string; description: string; builtin: number }>()
  ).results;

describe('migration 0067 (epic, blocked:external)', () => {
  it('adds both labels to a console project seeded before them, exactly as LABELS_SEED has them', async () => {
    const { slug } = await seedTrackerProject();
    await env.DB.prepare(
      `DELETE FROM labels WHERE project_slug = ?1 AND name IN ('epic', 'blocked:external')`,
    )
      .bind(slug)
      .run();

    await replayMigration();
    await replayMigration();

    const rows = (await labelsOf(slug)).filter((row) => NEW_LABELS.includes(row.name));
    const seeded = LABELS_SEED.filter((label) => NEW_LABELS.includes(label.name));
    expect(seeded).toHaveLength(2);
    expect(rows).toEqual(
      seeded
        .map((label) => ({
          name: label.name,
          color: label.color,
          description: label.description,
          builtin: 1,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    );
  });

  it('keeps an owner label of the same name and leaves GitHub-tracked projects alone', async () => {
    const { slug } = await seedTrackerProject();
    await env.DB.prepare(
      `UPDATE labels SET color = '000000', description = 'mine', builtin = 0 WHERE project_slug = ?1 AND name = 'epic'`,
    )
      .bind(slug)
      .run();
    const github = await seedGitHubProject();

    await replayMigration();

    expect((await labelsOf(slug)).find((row) => row.name === 'epic')).toEqual({
      name: 'epic',
      color: '000000',
      description: 'mine',
      builtin: 0,
    });
    await expect(labelsOf(github)).resolves.toEqual([]);
  });
});
