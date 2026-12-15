import entryHidden from '../../fixtures/decision-log/entry.hidden.json';
import entrySupersededHidden from '../../fixtures/decision-log/entry.superseded-hidden.json';
import entryUnverified from '../../fixtures/decision-log/entry.unverified.json';
import listMember from '../../fixtures/decision-log/list.member.json';
import listOtherProject from '../../fixtures/decision-log/list.other-project.json';
import listOwnerOnlyKind from '../../fixtures/decision-log/list.owner-only-kind.json';
import listOwner from '../../fixtures/decision-log/list.owner.json';
import listQueryInvalid from '../../fixtures/decision-log/list.query-invalid.json';
import listSearch from '../../fixtures/decision-log/list.search.json';
import supersedeCreated from '../../fixtures/decision-log/supersede.created.json';
import supersedeExists from '../../fixtures/decision-log/supersede.exists.json';
import supersedeMember from '../../fixtures/decision-log/supersede.member.json';
import { decisionWorld, seedDecision, seedLink, setEpic, type Caller } from '../testing/decision-log-kit';
import { sendAsSession } from '../testing/session-kit';

/*
 * #1327 S2 (architect note §9): the decision log's contract fixtures, one request and its response per file in
 * `apps/api/fixtures/decision-log/`, replayed through the whole app; the console (slice 3) is built against them.
 * Not tracker routes, so the plugin's contract lock does not read them.
 *
 * Every fixture runs against the same seed: four entries of one project (`scope`, `design` with epic 40 replacing
 * `scope`, `money` replacing `design`, and a kindless one whose writer bound no user), an owner, a member and a member
 * of another account (`stranger`). A path's or a body's `{scope}`, `{design}`, `{money}` or `{none}` names that entry.
 * The project reads `tc`, entry ids (and a link's `decisionId`/`supersededBy`), link ids and comment ids are
 * renumbered 1, 2, … in order of appearance, a link's `linkedAt` reads `linked-at`, and a problem's `instance` reads
 * `request-id`. To update a fixture, run this spec and copy the `actual` it prints into the file's `response`.
 */

interface Fixture {
  readonly route: string;
  readonly as: string;
  readonly request: { readonly method: string; readonly path: string; readonly body?: unknown };
  readonly response: { readonly status: number; readonly body: unknown } | null;
}

const FIXTURES: Record<string, Fixture> = {
  'list.owner': listOwner,
  'list.member': listMember,
  'list.search': listSearch,
  'list.owner-only-kind': listOwnerOnlyKind,
  'list.query-invalid': listQueryInvalid,
  'list.other-project': listOtherProject,
  'entry.unverified': entryUnverified,
  'entry.hidden': entryHidden,
  'entry.superseded-hidden': entrySupersededHidden,
  'supersede.created': supersedeCreated,
  'supersede.member': supersedeMember,
  'supersede.exists': supersedeExists,
};

interface Seeded {
  readonly slug: string;
  readonly callers: Readonly<Record<string, Caller>>;
  readonly ids: Readonly<Record<string, number>>;
}

async function seed(): Promise<Seeded> {
  const world = await decisionWorld();
  const stranger = await decisionWorld();
  const at = (day: number) => `2026-12-0${String(day)}T10:00:00Z`;
  const ids = {
    scope: await seedDecision(world.account, world.slug, {
      kind: 'scope',
      ownerSaid: 'Берём R2 для хранилища',
      number: 7,
      decidedAt: at(1),
    }),
    design: await seedDecision(world.account, world.slug, {
      kind: 'design',
      ownerSaid: 'Тёмная тема по умолчанию',
      number: 8,
      decidedAt: at(2),
    }),
    money: await seedDecision(world.account, world.slug, {
      kind: 'money',
      ownerSaid: 'Платный план позже',
      number: 9,
      decidedAt: at(3),
    }),
    none: await seedDecision(world.account, world.slug, {
      kind: null,
      ownerSaid: 'Старое решение без вида',
      number: 10,
      decidedAt: at(4),
      userId: null,
    }),
  };
  await setEpic(ids.design, 40);
  await seedLink(world, ids.scope, ids.design);
  await seedLink(world, ids.design, ids.money);
  return {
    slug: world.slug,
    callers: { owner: world.owner, member: world.member, stranger: stranger.member },
    ids,
  };
}

/** The response with the volatile values fixed, as the comment above lists them. */
function normalised(body: unknown, slug: string): unknown {
  const seen = new Map<string, Map<string, number>>();
  const renumber = (family: string, value: string): number => {
    const ids = seen.get(family) ?? new Map<string, number>();
    seen.set(family, ids);
    const next = ids.get(value) ?? ids.size + 1;
    ids.set(value, next);
    return next;
  };
  const text = (value: string): string =>
    value
      .replaceAll(slug, 'tc')
      .replace(/issuecomment-(\d+)/g, (_, id: string) => `issuecomment-${String(renumber('comment', id))}`);
  const walk = (value: unknown, key: string | null, isLink = false): unknown => {
    if (Array.isArray(value)) {
      return value.map((inner) => walk(inner, null));
    }
    if (typeof value === 'object' && value !== null) {
      const link = 'decisionId' in value;
      return Object.fromEntries(
        Object.entries(value).map(([name, inner]) => [name, walk(inner, name, link)]),
      );
    }
    if (key === 'id' && typeof value === 'number') {
      return renumber(isLink ? 'link' : 'entry', String(value));
    }
    if ((key === 'decisionId' || key === 'supersededBy') && typeof value === 'number') {
      return renumber('entry', String(value));
    }
    if (key === 'linkedAt') {
      return 'linked-at';
    }
    if (key === 'instance') {
      return 'request-id';
    }
    if (key === 'next' && typeof value === 'string') {
      const slash = value.lastIndexOf('/');
      return `${value.slice(0, slash)}/${String(renumber('entry', value.slice(slash + 1)))}`;
    }
    return typeof value === 'string' ? text(value) : value;
  };
  return walk(body, null);
}

describe('decision log contract fixtures', () => {
  it.each(Object.entries(FIXTURES))('%s', async (name, fixture) => {
    const { slug, callers, ids } = await seed();
    const caller = callers[fixture.as];
    if (caller === undefined) {
      throw new Error(`${name}: unknown caller ${fixture.as}`);
    }
    const path = fixture.request.path
      .replaceAll('=tc', `=${slug}`)
      .replace(/\{([a-z]+)\}/g, (_, entry: string) => String(ids[entry] ?? 0));
    const body =
      fixture.request.body === undefined
        ? undefined
        : (JSON.parse(
            JSON.stringify(fixture.request.body).replace(/"\{([a-z]+)\}"/g, (_, entry: string) =>
              String(ids[entry] ?? 0),
            ),
          ) as unknown);
    const response = await sendAsSession(caller, fixture.request.method, path, body);
    const actual = { status: response.status, body: normalised(await response.json(), slug) };
    if (fixture.response === null || JSON.stringify(actual) !== JSON.stringify(fixture.response)) {
      console.log(`${name} actual:\n${JSON.stringify(actual, null, 2)}`);
    }
    expect(actual).toEqual(fixture.response);
  });
});
