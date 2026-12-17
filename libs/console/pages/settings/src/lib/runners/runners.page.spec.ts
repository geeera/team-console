import { LiveAnnouncer } from '@angular/cdk/a11y';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { PROJECTS_URL } from '@console/entities/project';
import { RUNNER_FIXTURE_IDS, RunnersApi, runnerFixture, type RunnerResult } from '@console/entities/runner';
import { AddRunner, type AddRunnerOutcome } from '@console/features/add-runner';
import { EnrolRunner } from '@console/features/enrol-runner';
import {
  ManageRunner,
  type ClaimEnrollerOutcome,
  type ClearSuspectOutcome,
  type RevokeOutcome,
  type WithdrawOutcome,
} from '@console/features/manage-runner';
import { provideConsoleI18n } from '@console/shared/i18n';
import { pickSelectOption, selectOptionsOf } from '@console/shared/ui/testing';
import {
  OWNER_ACCOUNT_ID,
  type AccountMembershipDto,
  type RunnerDto,
  type RunnerListDto,
} from '@shared/contracts';
import { settingsRoutes } from '../settings.routes';

const OWNER: AccountMembershipDto = { id: OWNER_ACCOUNT_ID, slug: 'owner', name: 'Owner', role: 'owner' };
const RELEASE = { version: '0.3.0', minimumVersion: '0.2.0' };
const PROJECTS = [
  {
    slug: 'team-console',
    repo: 'geeera/team-console',
    displayName: 'Team Console',
    routineId: null,
    addedAt: '2026-10-01T00:00:00.000Z',
    archivedAt: null,
  },
  {
    slug: 'storify',
    repo: 'geeera/storify',
    displayName: 'Storify',
    routineId: null,
    addedAt: '2026-10-01T00:00:00.000Z',
    archivedAt: null,
  },
];

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    TestBed.tick();
  }
}

describe('RunnersPage (/settings/runners, #464)', () => {
  let harness: RouterTestingHarness;

  async function open({
    accounts = { ok: true, value: [OWNER] } as RunnerResult<readonly AccountMembershipDto[]>,
    list = (): RunnerResult<RunnerListDto> => ({
      ok: true,
      value: { runners: [runnerFixture()], pendingEnrolments: [], release: RELEASE },
    }),
    revokeOutcome = { kind: 'cancelled' } as RevokeOutcome,
    edited = null as RunnerDto | null,
    clearOutcome = { kind: 'cancelled' } as ClearSuspectOutcome,
    withdrawOutcome = { kind: 'cancelled' } as WithdrawOutcome,
    claimOutcome = { kind: 'cancelled' } as ClaimEnrollerOutcome,
    wizardOutcome = { kind: 'closed', enrolled: true } as AddRunnerOutcome,
  } = {}) {
    const api = {
      accounts: vi.fn(async () => accounts),
      list: vi.fn(async () => list()),
      policy: vi.fn(async () => ({ ok: true, value: { policy: null, effective: { mode: 'any' } } })),
      setPolicy: vi.fn(),
      dispatch: vi.fn(async () => ({ ok: true, value: { dispatch: 'pull', defaultBranch: null } })),
      setDispatch: vi.fn(),
    };
    const enrol = { open: vi.fn(async () => true) };
    const wizard = { open: vi.fn(async () => wizardOutcome) };
    const manage = {
      revoke: vi.fn(async () => revokeOutcome),
      editProjects: vi.fn(async () => edited),
      clearSuspect: vi.fn(async () => clearOutcome),
      withdrawEnrolment: vi.fn(async () => withdrawOutcome),
      claimEnroller: vi.fn(async () => claimOutcome),
      check: vi.fn(async () => undefined),
    };
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: 'settings', children: settingsRoutes }]),
        { provide: RunnersApi, useValue: api },
        { provide: EnrolRunner, useValue: enrol },
        { provide: AddRunner, useValue: wizard },
        { provide: ManageRunner, useValue: manage },
      ],
    });
    harness = await RouterTestingHarness.create();
    document.body.appendChild(harness.fixture.nativeElement);
    await harness.navigateByUrl('/settings/runners');
    await settle();
    TestBed.inject(HttpTestingController)
      .match(PROJECTS_URL)
      .forEach((request) => request.flush(PROJECTS));
    await settle();
    const root = harness.routeNativeElement as HTMLElement;
    const find = (id: string): HTMLElement | null => root.querySelector(`[data-testid="${id}"]`);
    return { root, find, api, enrol, wizard, manage };
  }

  afterEach(() => {
    harness?.fixture.nativeElement.remove();
  });

  it('shows the runners with their facts, the release, and both placement editors', async () => {
    const { root, find, api } = await open({
      list: () => ({
        ok: true,
        value: {
          runners: [
            runnerFixture({
              id: RUNNER_FIXTURE_IDS.old,
              name: 'Old',
              revokedAt: '2026-11-01T00:00:00.000Z',
              online: false,
            }),
            runnerFixture({ version: '0.1.0', belowMinimum: true }),
          ],
          pendingEnrolments: [],
          release: RELEASE,
        },
      }),
    });
    expect(root.querySelector('h1')?.textContent?.trim()).toBe('Раннеры');
    expect(document.activeElement).toBe(root.querySelector('h1'));
    const cards = [...root.querySelectorAll('[data-testid="runner-card"]')];
    expect(cards.map((card) => card.querySelector('h3')?.textContent?.trim())).toEqual(['Mac', 'Old']);
    expect(cards[0]?.querySelector('[data-testid="runner-behind"]')).not.toBeNull();
    // A revoked runner has no actions left.
    expect(cards[1]?.querySelector('[data-testid="runner-revoke"]')).toBeNull();
    expect(find('runners-release')?.textContent).toContain('0.3.0');
    expect(find('runners-policy-account')?.querySelector('tc-runner-policy-editor')).not.toBeNull();
    expect(api.policy).toHaveBeenCalledWith({ kind: 'account', accountId: OWNER_ACCOUNT_ID });
    expect(api.policy).toHaveBeenCalledWith({ kind: 'project', slug: 'team-console' });
    const picker = find('runners-policy-pick') as HTMLButtonElement;
    expect((await selectOptionsOf(picker)).map((option) => option.label)).toEqual([
      'Team Console',
      'Storify',
    ]);
    await pickSelectOption(picker, 'storify');
    await settle();
    expect(api.policy).toHaveBeenCalledWith({ kind: 'project', slug: 'storify' });
    // #670: the picked project's dispatch, read for the same project.
    expect(find('runners-dispatch')?.querySelector('tc-project-dispatch-editor')).not.toBeNull();
    expect(find('runners-dispatch')?.querySelector('h4')?.textContent?.trim()).toBe('Где выполнять задания');
    expect(api.dispatch).toHaveBeenCalledWith('team-console');
    expect(api.dispatch).toHaveBeenCalledWith('storify');
  });

  it('indexes its sections, says the placement note once for both editors, and jumps to a picked section (#1423 S4b)', async () => {
    const { root, find } = await open();
    const links = [...(find('runners-index')?.querySelectorAll('a') ?? [])];
    expect(links.map((link) => link.textContent?.trim())).toEqual([
      'Машины',
      'По умолчанию для аккаунта',
      'Для проекта',
      'Где выполнять задания',
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '#runners-sec-machines',
      '#runners-sec-account',
      '#runners-sec-project',
      '#runners-sec-dispatch',
    ]);
    for (const link of links) {
      expect(root.querySelector(link.getAttribute('href') ?? '')).not.toBeNull();
    }

    expect(find('runners-policy-note')?.textContent).toContain('Подключать раннеры заново не нужно.');
    expect(root.querySelectorAll('.policy__note')).toHaveLength(0);
    for (const save of root.querySelectorAll('[data-testid="runner-policy-save"]')) {
      expect(save.getAttribute('aria-describedby')).toBe('runners-policy-note');
    }

    links[2]?.click();
    await settle();
    expect(document.activeElement).toBe(find('runners-policy-project')?.querySelector('h3'));
    expect(links[2]?.getAttribute('aria-current')).toBe('location');
  });

  it('shows the empty state with the enrolment call to action, which opens the wizard for the account', async () => {
    const { find, wizard, enrol, api } = await open({
      list: () => ({
        ok: true,
        value: { runners: [], pendingEnrolments: [], release: { version: '0.3.0', minimumVersion: null } },
      }),
    });
    expect(find('runners-empty')?.textContent).toContain('Раннеров пока нет');
    expect(find('runners-release')).toBeNull();
    const reads = api.list.mock.calls.length;
    (find('runners-empty')?.querySelector('[data-testid="runners-enrol"]') as HTMLButtonElement).click();
    await settle();
    expect(wizard.open).toHaveBeenCalledWith({
      accountId: OWNER_ACCOUNT_ID,
      projects: [
        { slug: 'team-console', displayName: 'Team Console' },
        { slug: 'storify', displayName: 'Storify' },
      ],
      releaseVersion: '0.3.0',
    });
    expect(enrol.open).not.toHaveBeenCalled();
    // A runner was approved: the list is read again.
    expect(api.list.mock.calls.length).toBe(reads + 1);
  });

  it('hands a Linux choice to the code dialog with the name and scope the owner typed (#634 decision 1)', async () => {
    const { find, enrol } = await open({
      wizardOutcome: { kind: 'code', name: 'VPS', projectScope: 'selected', allowedProjects: ['storify'] },
    });
    (find('runners-enrol') as HTMLButtonElement).click();
    await settle();
    expect(enrol.open).toHaveBeenCalledWith({
      accountId: OWNER_ACCOUNT_ID,
      projects: [
        { slug: 'team-console', displayName: 'Team Console' },
        { slug: 'storify', displayName: 'Storify' },
      ],
      prefill: { name: 'VPS', projectScope: 'selected', allowedProjects: ['storify'] },
    });
  });

  it('opens the new runner’s scope editor for «Выбрать проекты»', async () => {
    const { find, manage } = await open({
      wizardOutcome: { kind: 'pick-projects', runnerId: runnerFixture().id },
    });
    (find('runners-enrol') as HTMLButtonElement).click();
    await settle();
    expect(manage.editProjects).toHaveBeenCalledWith(expect.objectContaining({ runner: runnerFixture() }));
  });

  it('tells a member of the account that the owner manages runners, and reads nothing else', async () => {
    const { find, api } = await open({
      accounts: { ok: true, value: [{ ...OWNER, role: 'member' }] },
    });
    expect(find('runners-forbidden')?.textContent).toContain('Раннерами управляет владелец аккаунта');
    expect(find('runners-forbidden')?.textContent).toContain('Вы участник этого аккаунта, но не владелец.');
    expect(api.list).not.toHaveBeenCalled();
    expect(find('runners-placement')).toBeNull();
  });

  it('shows a failed read with the reason and Try again', async () => {
    let failing = true;
    const { find } = await open({
      list: () =>
        failing
          ? { ok: false, failure: { kind: 'offline', slug: null, field: null } }
          : { ok: true, value: { runners: [], pendingEnrolments: [], release: RELEASE } },
    });
    expect(find('runners-error')?.textContent).toContain('Не удалось загрузить раннеры');
    expect(find('runners-error')?.textContent).toContain('Нет сети.');
    failing = false;
    (find('runners-error')?.querySelector('button') as HTMLButtonElement).click();
    await settle();
    expect(find('runners-empty')).not.toBeNull();
  });

  it('applies a revoke in place, leaving the runner without actions', async () => {
    const revoked = runnerFixture({ revokedAt: '2026-11-11T10:00:00.000Z', online: false });
    const { root, find, manage } = await open({ revokeOutcome: { kind: 'revoked', runner: revoked } });
    (find('runner-revoke') as HTMLButtonElement).click();
    await settle();
    expect(manage.revoke).toHaveBeenCalledWith({ accountId: OWNER_ACCOUNT_ID, runner: runnerFixture() });
    expect(root.querySelector('[data-testid="runner-presence"]')?.textContent?.trim()).toBe('Отозван');
    expect(find('runner-revoke')).toBeNull();
  });

  // #1062
  it('offers «Проверить» on a live self-hosted runner only, and opens its check', async () => {
    const hosted = runnerFixture({
      id: RUNNER_FIXTURE_IDS.vps,
      name: 'Hosted',
      hosted: true,
      isolation: 'container',
    });
    const actions = runnerFixture({ id: RUNNER_FIXTURE_IDS.old, name: 'CI', isolation: 'actions-ephemeral' });
    const { root, manage } = await open({
      list: () => ({
        ok: true,
        value: { runners: [runnerFixture(), hosted, actions], pendingEnrolments: [], release: RELEASE },
      }),
    });
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('[data-testid="runner-check-open"]')];
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent?.trim()).toBe('Проверить');
    expect(buttons[0]?.getAttribute('aria-label')).toBe('Проверить раннер Mac');
    buttons[0]?.click();
    await settle();
    expect(manage.check).toHaveBeenCalledWith({ accountId: OWNER_ACCOUNT_ID, runner: runnerFixture() });
  });

  it('offers no «Проверить» on a revoked runner', async () => {
    const { find } = await open({
      list: () => ({
        ok: true,
        value: {
          runners: [runnerFixture({ revokedAt: '2026-11-11T10:00:00.000Z', online: false })],
          pendingEnrolments: [],
          release: RELEASE,
        },
      }),
    });
    expect(find('runner-check-open')).toBeNull();
  });

  it('applies a changed allow-list in place', async () => {
    const { find, manage } = await open({ edited: runnerFixture({ allowedProjects: ['storify'] }) });
    expect(find('runner-edit-projects')?.getAttribute('aria-label')).toBe('Изменить проекты раннера Mac');
    (find('runner-edit-projects') as HTMLButtonElement).click();
    await settle();
    expect(manage.editProjects).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: OWNER_ACCOUNT_ID, runner: runnerFixture() }),
    );
    expect(find('runner-projects')?.textContent?.trim()).toBe('storify');
  });

  // #797: the Worker refuses a hosted or Actions runner's scope change (422 `runner-scope-fixed`).
  it.each([
    ['a hosted runner', { hosted: true, isolation: 'container' }],
    ['a GitHub Actions runner', { isolation: 'actions-ephemeral' }],
  ] as const)('shows «Изменить проекты» locked with the reason on %s', async (_, fixed) => {
    const { find, manage } = await open({
      list: () => ({
        ok: true,
        value: { runners: [runnerFixture(fixed)], pendingEnrolments: [], release: RELEASE },
      }),
    });
    const announce = vi.spyOn(TestBed.inject(LiveAnnouncer), 'announce');
    const button = find('runner-edit-projects') as HTMLButtonElement;
    const reason = find('runner-scope-fixed');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.classList).toContain('tc-button--off');
    expect(reason?.textContent?.trim()).toBe(
      'У размещённого у нас раннера и у раннера GitHub Actions проекты задаёт консоль. Изменить их нельзя.',
    );
    expect(button.getAttribute('aria-describedby')).toBe(reason?.id);
    button.click();
    await settle();
    expect(manage.editProjects).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith(reason?.textContent?.trim(), 'polite');
  });

  it('keeps «Изменить проекты» pressable with no reason on a machine runner', async () => {
    const { find } = await open();
    const button = find('runner-edit-projects') as HTMLButtonElement;
    expect(button.getAttribute('aria-disabled')).toBeNull();
    expect(button.getAttribute('aria-describedby')).toBeNull();
    expect(button.classList).not.toContain('tc-button--off');
    expect(find('runner-scope-fixed')).toBeNull();
  });

  it('does not open the scope editor for «Выбрать проекты» when the new runner’s scope is fixed', async () => {
    const { find, manage } = await open({
      list: () => ({
        ok: true,
        value: {
          runners: [runnerFixture({ isolation: 'actions-ephemeral' })],
          pendingEnrolments: [],
          release: RELEASE,
        },
      }),
      wizardOutcome: { kind: 'pick-projects', runnerId: runnerFixture().id },
    });
    (find('runners-enrol') as HTMLButtonElement).click();
    await settle();
    expect(manage.editProjects).not.toHaveBeenCalled();
  });

  // #492
  it('offers Clear mark on a suspect runner only, and applies the cleared runner in place', async () => {
    const calm = await open();
    expect(calm.find('runner-clear-suspect')).toBeNull();
    harness.fixture.nativeElement.remove();
    TestBed.resetTestingModule();

    const suspect = runnerFixture({ suspect: { at: '2026-11-12T09:00:00.000Z', reason: 'new-country' } });
    const { find, manage } = await open({
      list: () => ({ ok: true, value: { runners: [suspect], pendingEnrolments: [], release: RELEASE } }),
      clearOutcome: { kind: 'cleared', runner: runnerFixture({ suspect: null }) },
    });
    expect(find('runner-suspect')).not.toBeNull();
    expect(find('runner-clear-suspect')?.getAttribute('aria-label')).toBe(
      'Снять отметку «подозрительный» с раннера Mac',
    );
    (find('runner-clear-suspect') as HTMLButtonElement).click();
    await settle();
    expect(manage.clearSuspect).toHaveBeenCalledWith({ accountId: OWNER_ACCOUNT_ID, runner: suspect });
    expect(find('runner-suspect')).toBeNull();
    expect(find('runner-clear-suspect')).toBeNull();
  });

  // #827
  it('offers the claim on a claimable runner only, applies the claimed runner and reads a stale claim again', async () => {
    const unrecorded = await open({
      list: () => ({
        ok: true,
        value: {
          runners: [runnerFixture({ enroller: 'unrecorded' })],
          pendingEnrolments: [],
          release: RELEASE,
        },
      }),
    });
    expect(unrecorded.find('runner-enroller')).not.toBeNull();
    expect(unrecorded.find('runner-claim-enroller')).toBeNull();
    harness.fixture.nativeElement.remove();
    TestBed.resetTestingModule();

    const legacy = runnerFixture({ enroller: 'claimable' });
    const { find, manage } = await open({
      list: () => ({ ok: true, value: { runners: [legacy], pendingEnrolments: [], release: RELEASE } }),
      claimOutcome: { kind: 'claimed', runner: runnerFixture({ enroller: 'recorded' }) },
    });
    const button = find('runner-claim-enroller') as HTMLButtonElement;
    expect(button.textContent?.trim()).toBe('Закрепить за мной');
    expect(button.getAttribute('aria-label')).toBe('Закрепить раннер Mac за мной');
    button.click();
    await settle();
    expect(manage.claimEnroller).toHaveBeenCalledWith({ accountId: OWNER_ACCOUNT_ID, runner: legacy });
    expect(find('runner-enroller')).toBeNull();
    expect(find('runner-claim-enroller')).toBeNull();
    harness.fixture.nativeElement.remove();
    TestBed.resetTestingModule();

    const stale = await open({
      list: () => ({ ok: true, value: { runners: [legacy], pendingEnrolments: [], release: RELEASE } }),
      claimOutcome: { kind: 'stale' },
    });
    const reads = stale.api.list.mock.calls.length;
    (stale.find('runner-claim-enroller') as HTMLButtonElement).click();
    await settle();
    expect(stale.api.list.mock.calls.length).toBe(reads + 1);
  });

  it('lists pending codes with their expiry and drops a withdrawn one', async () => {
    const pending = {
      id: 'a1'.repeat(32),
      name: 'Laptop',
      projectScope: 'selected' as const,
      allowedProjects: ['team-console'],
      createdAt: '2026-11-12T10:00:00.000Z',
      expiresAt: '2026-11-12T10:10:00.000Z',
    };
    const { root, find, manage } = await open({
      list: () => ({
        ok: true,
        value: { runners: [runnerFixture()], pendingEnrolments: [pending], release: RELEASE },
      }),
      withdrawOutcome: { kind: 'withdrawn' },
    });
    const row = find('runners-pending-code');
    expect(row?.textContent).toContain('Laptop');
    expect(row?.textContent).toContain('проекты: team-console');
    expect(find('runners-pending-withdraw')?.getAttribute('aria-label')).toBe(
      'Отозвать код подключения для «Laptop»',
    );
    (find('runners-pending-withdraw') as HTMLButtonElement).click();
    await settle();
    expect(manage.withdrawEnrolment).toHaveBeenCalledWith(OWNER_ACCOUNT_ID, pending);
    expect(find('runners-pending')).toBeNull();
    expect(root.querySelectorAll('[data-testid="runner-card"]')).toHaveLength(1);
  });

  it('shows no pending block without pending codes', async () => {
    const { find } = await open();
    expect(find('runners-pending')).toBeNull();
  });
});
