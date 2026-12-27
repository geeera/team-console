import { env } from 'cloudflare:test';
import type { ItemEventKind } from '@shared/contracts';
import { AT, JOB_ACTOR, OWNER_ACTOR, seedTrackerItem, seedTrackerProject } from '../../testing/tracker-kit';
import { ItemEventsRepo, itemEventStatement, type TrackerActor } from './item-events.repo';

const events = (): ItemEventsRepo => new ItemEventsRepo(env.DB);
const IMPORT_ACTOR: TrackerActor = { kind: 'import', name: 'import', jobId: null };

/** An item whose only event is this one. */
async function itemWith(
  actor: TrackerActor,
  kind: ItemEventKind,
  before: string | null,
  after: string | null,
): Promise<number> {
  const { slug } = await seedTrackerProject();
  const id = await seedTrackerItem(slug, 1);
  await env.DB.prepare(
    `INSERT INTO item_events (item_id, at, actor_kind, actor, job_id, kind, before, after)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  )
    .bind(id, AT, actor.kind, actor.name, actor.jobId, kind, before, after)
    .run();
  return id;
}

describe('ItemEventsRepo.hasTextByOthers (#1553)', () => {
  it.each<[string, TrackerActor, ItemEventKind, string | null, string | null]>([
    ['a job’s body', JOB_ACTOR, 'edited', '{"body":"a"}', '{"body":"b"}'],
    [
      'a job’s title beside a label',
      JOB_ACTOR,
      'edited',
      '{"title":"a","flags":[]}',
      '{"title":"b","flags":["x"]}',
    ],
    ['an emptied title', JOB_ACTOR, 'edited', '{"title":"a"}', '{"title":null}'],
    ['a member only the old side has', JOB_ACTOR, 'edited', '{"body":"a"}', '{}'],
    ['an import’s text', IMPORT_ACTOR, 'imported', null, '{"title":"a","body":"b"}'],
    ['a job’s own item', JOB_ACTOR, 'created', null, '{"title":"a"}'],
    ['an event without its new side', JOB_ACTOR, 'edited', '{"tier":"light"}', null],
    ['an event of another shape', JOB_ACTOR, 'edited', '["body"]', '{"tier":"light"}'],
  ])('counts %s', async (_name, actor, kind, before, after) => {
    expect(await events().hasTextByOthers(await itemWith(actor, kind, before, after))).toBe(true);
  });

  it.each<[string, TrackerActor, ItemEventKind, string | null, string | null]>([
    ['the owner’s own edit', OWNER_ACTOR, 'edited', '{"title":"a","body":"a"}', '{"title":"b","body":"b"}'],
    ['a job’s labels', JOB_ACTOR, 'labels', '{"flags":[]}', '{"flags":["title"]}'],
    ['a job’s sprint', JOB_ACTOR, 'sprint', '{"sprint":null}', '{"sprint":4}'],
    ['a job’s comment', JOB_ACTOR, 'commented', null, '{"commentId":1,"kind":"note"}'],
  ])('leaves %s out', async (_name, actor, kind, before, after) => {
    expect(await events().hasTextByOthers(await itemWith(actor, kind, before, after))).toBe(false);
  });

  it('still counts a job’s edit the owner masked, and never another item’s', async () => {
    const { slug } = await seedTrackerProject();
    const id = await seedTrackerItem(slug, 1);
    const neighbour = await seedTrackerItem(slug, 2);
    const edit = { kind: 'edited', before: { body: 'a' }, after: { body: 'b' } } as const;
    await itemEventStatement(env.DB, { id }, JOB_ACTOR, edit, AT).run();
    await events().scrub(id, OWNER_ACTOR, AT);
    expect(await events().hasTextByOthers(id)).toBe(true);
    expect(await events().hasTextByOthers(neighbour)).toBe(false);
  });
});
