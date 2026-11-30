import { env } from 'cloudflare:test';
import { runnerKeyFingerprintOf, type AccessSource } from '@shared/contracts';
import type { PushNotification } from '@worker/push';
import { FakePushService, type FakeDelivery } from '@worker/push/testing';
import { accountNoticesOf, seedPushDevice } from '../testing/push-kit';
import {
  bindIntent,
  createEnrolmentCode,
  enrolBodyOf,
  generateRunnerKey,
  postEnrol,
} from '../testing/runner-kit';
import {
  seedAccountProject,
  seedMembership,
  seedSessionUser,
  seedUser,
  sendAsSession,
  type SessionUser,
} from '../testing/session-kit';

// #1085 (decision 8a of #793): enrolling an `all`-scope runner, or re-scoping a runner to `all`, tells every owner of
// the account once, listing the existing projects it now serves — through the #793 pipeline: one durable notice per
// event, one push per owner device, a member's or another account's device never.

interface Fixture {
  readonly owner: SessionUser;
  readonly otherOwner: string;
  readonly member: string;
  readonly slugs: readonly string[];
  readonly service: FakePushService;
  readonly devices: { readonly owner: string; readonly otherOwner: string; readonly member: string };
}

/** An account with two owners and a member, each with a device, and `projects` projects (sorted by slug). */
async function fixture(projects = 2): Promise<Fixture> {
  const owner = await seedSessionUser('owner');
  const otherOwner = await seedUser('owner-b');
  const member = await seedUser('member');
  await seedMembership(owner.account.id, otherOwner, 'owner');
  await seedMembership(owner.account.id, member, 'member');
  const slugs: string[] = [];
  for (let i = 0; i < projects; i += 1) {
    slugs.push((await seedAccountProject(owner.account)).slug);
  }
  const service = new FakePushService();
  return {
    owner,
    otherOwner,
    member,
    slugs: slugs.sort(),
    service,
    devices: {
      owner: await seedPushDevice(service, owner.userId, 'ru'),
      otherOwner: await seedPushDevice(service, otherOwner, 'en'),
      member: await seedPushDevice(service, member, 'ru'),
    },
  };
}

// Two owners: a runner that may carry a subscription serves only its enroller's projects (D3). An `api_key` runner
// serves them all, which is the exposure this issue is about.
const API_KEY_ONLY: {
  capabilities: { local: boolean; maxConcurrency: number; accessSources: AccessSource[] };
} = {
  capabilities: { local: true, maxConcurrency: 1, accessSources: ['api_key'] },
};

async function enrolWithCode(f: Fixture, projectScope: 'all' | 'selected', allowedProjects: string[] = []) {
  const { code } = await createEnrolmentCode(f.owner.account.id, { projectScope, allowedProjects }, f.owner);
  const key = await generateRunnerKey();
  const response = await postEnrol(enrolBodyOf(code, key.publicKeyJwk, API_KEY_ONLY), {
    pushFetch: f.service.fetch,
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { runnerId: string }).runnerId;
}

const rescope = (
  f: Fixture,
  runnerId: string,
  projectScope: 'all' | 'selected',
  allowedProjects: string[] = [],
) =>
  sendAsSession(
    f.owner,
    'PATCH',
    `/api/v1/accounts/${f.owner.account.id}/runners/${runnerId}`,
    { projectScope, allowedProjects },
    { pushFetch: f.service.fetch },
  );

const bodyOf = (delivery: FakeDelivery | undefined): PushNotification['notification'] | undefined =>
  (delivery?.payload as PushNotification | null)?.notification;

describe('enrolling an all-scope runner with a code', () => {
  it('writes one notice listing the projects it serves and pushes once to each owner device, never a member’s', async () => {
    const f = await fixture(3);
    const runnerId = await enrolWithCode(f, 'all');

    const notices = await accountNoticesOf(f.owner.account.id);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.dedupe_key).toBe(`enrolled:${runnerId.toLowerCase()}`);
    expect(notices[0]?.payload).toEqual({ trigger: 'enrolled', projectSlugs: f.slugs, projectCount: 3 });
    expect(f.service.deliveriesTo(f.devices.member)).toEqual([]);
    expect(bodyOf(f.service.deliveriesTo(f.devices.owner)[0])).toMatchObject({
      title: '[Local] Раннер получил доступ ко всем проектам',
      body: `Проект «${f.slugs[0] ?? ''}» и ещё 2: подробности в консоли.`,
    });
    expect(bodyOf(f.service.deliveriesTo(f.devices.otherOwner)[0])?.title).toBe(
      '[Local] A runner now has access to all projects',
    );
    // The runner itself never leaves the console in a push.
    expect(JSON.stringify(f.service.deliveries.map((delivery) => delivery.payload))).not.toContain(runnerId);
  });

  it('tells nothing for a runner of selected projects, or an all runner of an account with no project', async () => {
    const f = await fixture(1);
    await enrolWithCode(f, 'selected', [...f.slugs]);
    const empty = await fixture(0);
    await enrolWithCode(empty, 'all');

    expect(await accountNoticesOf(f.owner.account.id)).toEqual([]);
    expect(await accountNoticesOf(empty.owner.account.id)).toEqual([]);
    expect([...f.service.deliveries, ...empty.service.deliveries]).toEqual([]);
  });

  it('lists only what the claim serves: a subscription runner in a two-owner account, its enroller’s projects (D3)', async () => {
    const f = await fixture(2);
    const [mine, theirs] = f.slugs;
    await env.DB.prepare(`UPDATE projects SET created_by = ?2 WHERE slug = ?1`)
      .bind(mine, f.owner.userId)
      .run();
    await env.DB.prepare(`UPDATE projects SET created_by = ?2 WHERE slug = ?1`)
      .bind(theirs, f.otherOwner)
      .run();
    const { code } = await createEnrolmentCode(f.owner.account.id, { projectScope: 'all' }, f.owner);
    const key = await generateRunnerKey();
    expect(
      (await postEnrol(enrolBodyOf(code, key.publicKeyJwk), { pushFetch: f.service.fetch })).status,
    ).toBe(201);

    expect((await accountNoticesOf(f.owner.account.id)).map((notice) => notice.payload)).toEqual([
      { trigger: 'enrolled', projectSlugs: [mine], projectCount: 1 },
    ]);
  });
});

describe('approving an enrolment intent for an all-scope runner', () => {
  it('tells every owner once, as the code enrolment does', async () => {
    const f = await fixture(2);
    const bound = await bindIntent(f.owner.account.id, {
      as: f.owner,
      projectScope: 'all',
      start: API_KEY_ONLY,
    });
    const response = await sendAsSession(
      f.owner,
      'POST',
      `/api/v1/accounts/${f.owner.account.id}/runners/enrolment-intents/${bound.intentId}/approve`,
      { fingerprint: await runnerKeyFingerprintOf(bound.publicKeyJwk) },
      { pushFetch: f.service.fetch },
    );
    expect(response.status).toBe(200);

    const notices = await accountNoticesOf(f.owner.account.id);
    expect(notices.map((notice) => notice.payload)).toEqual([
      { trigger: 'enrolled', projectSlugs: f.slugs, projectCount: 2 },
    ]);
    expect(f.service.deliveriesTo(f.devices.owner)).toHaveLength(1);
    expect(f.service.deliveriesTo(f.devices.otherOwner)).toHaveLength(1);
    expect(f.service.deliveriesTo(f.devices.member)).toEqual([]);
  });
});

describe('re-scoping a runner to all', () => {
  it('lists only the projects the change adds, once; a no-op or a narrowing tells nothing', async () => {
    const f = await fixture(3);
    const [kept, ...added] = f.slugs;
    const runnerId = await enrolWithCode(f, 'selected', [kept ?? '']);
    expect(await accountNoticesOf(f.owner.account.id)).toEqual([]);

    expect((await rescope(f, runnerId, 'all')).status).toBe(200);
    const [notice] = await accountNoticesOf(f.owner.account.id);
    expect(notice?.dedupe_key).toMatch(new RegExp(`^rescoped:${runnerId.toLowerCase()}:\\d+$`));
    expect(notice?.payload).toEqual({ trigger: 'rescoped', projectSlugs: added, projectCount: 2 });
    expect(f.service.deliveriesTo(f.devices.owner)).toHaveLength(1);
    expect(f.service.deliveriesTo(f.devices.member)).toEqual([]);

    // all → all writes nothing; all → selected narrows.
    expect((await rescope(f, runnerId, 'all')).status).toBe(200);
    expect((await rescope(f, runnerId, 'selected', [kept ?? ''])).status).toBe(200);
    expect(await accountNoticesOf(f.owner.account.id)).toHaveLength(1);

    // Widened again later: its own event, its own notice.
    expect((await rescope(f, runnerId, 'all')).status).toBe(200);
    expect(await accountNoticesOf(f.owner.account.id)).toHaveLength(2);
  });

  it('tells nothing when the runner already served every project it would serve under all', async () => {
    const f = await fixture(2);
    const runnerId = await enrolWithCode(f, 'selected', [...f.slugs]);
    expect((await rescope(f, runnerId, 'all')).status).toBe(200);
    expect(await accountNoticesOf(f.owner.account.id)).toEqual([]);
    expect(f.service.deliveries).toEqual([]);
  });
});
