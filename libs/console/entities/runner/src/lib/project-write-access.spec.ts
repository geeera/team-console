import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { AccountMembershipDto } from '@shared/contracts';
import { injectCanWriteProject } from './project-write-access';
import type { RunnerResult } from './runner-failure';
import { RunnersApi } from './runners.api';
import { RunnersStore } from './runners.store';

const OWNER: AccountMembershipDto = {
  id: '01M6YSNJ0000000000000000A1',
  slug: 'mine',
  name: 'Mine',
  role: 'owner',
};
const MEMBER: AccountMembershipDto = {
  id: '01M6YSNJ0000000000000000A2',
  slug: 'theirs',
  name: 'Theirs',
  role: 'member',
};

describe('injectCanWriteProject', () => {
  function setup(
    accounts: RunnerResult<readonly AccountMembershipDto[]>,
    initial: { readonly accountId?: string } | null,
  ) {
    const api = {
      accounts: vi.fn(async () => accounts),
      list: vi.fn(async () => ({
        ok: true,
        value: { runners: [], pendingEnrolments: [], release: { version: null, minimumVersion: null } },
      })),
    };
    TestBed.configureTestingModule({ providers: [{ provide: RunnersApi, useValue: api }] });
    const project = signal(initial);
    const canWrite = TestBed.runInInjectionContext(() => injectCanWriteProject(project));
    const settle = async (): Promise<void> => {
      TestBed.tick();
      await TestBed.inject(RunnersStore).ready();
    };
    return { api, project, canWrite, settle };
  }

  it('is read-only for a member of the project account and writable for its owner', async () => {
    const { project, canWrite, settle } = setup(
      { ok: true, value: [OWNER, MEMBER] },
      { accountId: MEMBER.id },
    );
    await settle();
    expect(canWrite()).toBe(false);

    project.set({ accountId: OWNER.id });
    expect(canWrite()).toBe(true);
  });

  it('keeps the writes when the memberships cannot be read', async () => {
    const { canWrite, settle } = setup(
      { ok: false, failure: { kind: 'offline', slug: null, field: null } },
      { accountId: MEMBER.id },
    );
    await settle();
    expect(canWrite()).toBe(true);
  });

  it('reads nothing until there is a project, then reads once', async () => {
    const { api, project, canWrite } = setup({ ok: true, value: [MEMBER] }, null);
    TestBed.tick();
    expect(api.accounts).not.toHaveBeenCalled();
    expect(canWrite()).toBe(true);

    project.set({ accountId: MEMBER.id });
    TestBed.tick();
    await TestBed.inject(RunnersStore).ready();
    expect(canWrite()).toBe(false);
    expect(api.accounts).toHaveBeenCalledTimes(1);
  });
});
