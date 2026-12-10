import type { ItemEventListDto, ItemLinksDto } from '@shared/contracts';
import {
  jobActor,
  newKey,
  PM,
  seedItem,
  seedTrackerProject,
  send,
  slugOf,
  type SeededProject,
} from '../../testing/tracker-kit';

// #1324: `GET|PUT|DELETE …/items/:key/links[/:kind/:target]`, the console tracker's epic and blocker links.

interface Seeded {
  readonly project: SeededProject;
  /** Items 1..n: their keys and API paths. */
  readonly items: readonly { readonly key: string; readonly path: string }[];
}

async function seed(count = 4): Promise<Seeded> {
  const project = await seedTrackerProject();
  const items: { key: string; path: string }[] = [];
  for (let index = 0; index < count; index += 1) {
    items.push(await seedItem(project, { kind: 'feature' }));
  }
  return { project, items };
}

const at = (seeded: Seeded, index: number) => {
  const item = seeded.items[index];
  if (item === undefined) {
    throw new Error('no such seeded item');
  }
  return item;
};

async function linksOf(path: string): Promise<ItemLinksDto> {
  return (await (await send('GET', `${path}/links`)).json()) as ItemLinksDto;
}

describe('item links', () => {
  it('adds an epic and blockers, answers the links by key, and records one edited event each', async () => {
    const seeded = await seed();
    const [epic, task, a, b] = [at(seeded, 0), at(seeded, 1), at(seeded, 2), at(seeded, 3)];
    expect(await linksOf(task.path)).toEqual({ parent: null, blockedBy: [] });

    const parent = await send('PUT', `${task.path}/links/parent/${epic.key}`);
    expect(parent.status).toBe(200);
    expect(parent.headers.get('Cache-Control')).toBe('no-store');
    expect(await parent.json()).toEqual({ parent: epic.key, blockedBy: [] });

    await send('PUT', `${task.path}/links/blocked-by/${b.key}`, undefined, { job: PM });
    const blocked = await send('PUT', `${task.path}/links/blocked-by/${a.key.split('-').at(-1) ?? ''}`);
    expect(await blocked.json()).toEqual({ parent: epic.key, blockedBy: [a.key, b.key] });

    const removed = await send('DELETE', `${task.path}/links/blocked-by/${b.key}`);
    expect(await removed.json()).toEqual({ parent: epic.key, blockedBy: [a.key] });

    const events = ((await (await send('GET', `${task.path}/events`)).json()) as ItemEventListDto).events;
    const edits = events.filter((event) => event.kind === 'edited');
    expect(edits).toHaveLength(4);
    expect(edits.some((event) => event.actor.kind === 'job')).toBe(true);
  });

  it('writes nothing for a change that changes nothing, and replays a key', async () => {
    const seeded = await seed(2);
    const [epic, task] = [at(seeded, 0), at(seeded, 1)];
    const key = newKey();
    const first = await send('PUT', `${task.path}/links/parent/${epic.key}`, undefined, { key });
    const replay = await send('PUT', `${task.path}/links/parent/${epic.key}`, undefined, { key });
    expect(replay.headers.get('Idempotent-Replayed')).toBe('true');
    expect(await replay.json()).toEqual(await first.json());
    const again = await send('PUT', `${task.path}/links/parent/${epic.key}`);
    expect(again.status).toBe(200);
    const absent = await send('DELETE', `${task.path}/links/blocked-by/${epic.key}`);
    expect(await absent.json()).toEqual({ parent: epic.key, blockedBy: [] });
    const events = ((await (await send('GET', `${task.path}/events`)).json()) as ItemEventListDto).events;
    expect(events.filter((event) => event.kind === 'edited')).toHaveLength(1);
  });

  it('replaces the epic: one parent at most', async () => {
    const seeded = await seed(3);
    const [first, second, task] = [at(seeded, 0), at(seeded, 1), at(seeded, 2)];
    await send('PUT', `${task.path}/links/parent/${first.key}`);
    const moved = await send('PUT', `${task.path}/links/parent/${second.key}`);
    expect(await moved.json()).toEqual({ parent: second.key, blockedBy: [] });
  });

  it('refuses a loop of either kind with 422 item-link-cycle', async () => {
    const seeded = await seed(3);
    const [a, b, c] = [at(seeded, 0), at(seeded, 1), at(seeded, 2)];
    await send('PUT', `${a.path}/links/blocked-by/${b.key}`);
    await send('PUT', `${b.path}/links/blocked-by/${c.key}`);
    const loop = await send('PUT', `${c.path}/links/blocked-by/${a.key}`);
    expect(loop.status).toBe(422);
    expect(await slugOf(loop)).toBe('item-link-cycle');

    await send('PUT', `${b.path}/links/parent/${a.key}`);
    const epicLoop = await send('PUT', `${a.path}/links/parent/${b.key}`);
    expect(await slugOf(epicLoop)).toBe('item-link-cycle');
    // A loop of one kind does not refuse a link of the other.
    expect((await send('PUT', `${c.path}/links/parent/${a.key}`)).status).toBe(200);
  });

  it.each([
    ['kind', (s: Seeded) => `${at(s, 0).path}/links/child/${at(s, 1).key}`, 'item-link-invalid'],
    ['self', (s: Seeded) => `${at(s, 0).path}/links/parent/${at(s, 0).key}`, 'item-link-invalid'],
    ['missing target', (s: Seeded) => `${at(s, 0).path}/links/parent/999`, 'item-link-invalid'],
    ['other prefix', (s: Seeded) => `${at(s, 0).path}/links/parent/ZZ-2`, 'item-link-invalid'],
    ['malformed target', (s: Seeded) => `${at(s, 0).path}/links/parent/x`, 'item-link-invalid'],
  ])('refuses a %s with 422', async (_case, pathOf, slug) => {
    const seeded = await seed(2);
    const response = await send('PUT', pathOf(seeded));
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe(slug);
  });

  it('refuses a link to an item of another project', async () => {
    const seeded = await seed(1);
    const other = await seed(2);
    // The same prefix and number exist in both projects; the target is always read in the item's own project.
    const response = await send('PUT', `${at(seeded, 0).path}/links/parent/${at(other, 1).key}`);
    expect(response.status).toBe(422);
  });

  it('refuses a change on a closed item, and a write without a key', async () => {
    const seeded = await seed(2);
    const [epic, task] = [at(seeded, 0), at(seeded, 1)];
    await send('PATCH', task.path, { status: 'done' }, { ifMatch: '"1"' });
    expect(await slugOf(await send('PUT', `${task.path}/links/parent/${epic.key}`))).toBe('item-closed');
    const keyless = await send('PUT', `${epic.path}/links/blocked-by/${task.key}`, undefined, { key: null });
    expect(await slugOf(keyless)).toBe('idempotency-key');
  });

  it('lets any job role link, as an item write', async () => {
    const seeded = await seed(2);
    const dev = jobActor('dev', 'job-dev-1', []);
    const response = await send(
      'PUT',
      `${at(seeded, 1).path}/links/blocked-by/${at(seeded, 0).key}`,
      undefined,
      {
        job: dev,
      },
    );
    expect(response.status).toBe(200);
  });
});
