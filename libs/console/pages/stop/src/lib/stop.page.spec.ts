import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AccountStopApi, membershipFixture, stopStatusFixture } from '@console/entities/account-stop';
import { ProjectsStore } from '@console/entities/project';
import { NetworkStatus } from '@console/shared/api';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { AccountMembershipDto } from '@shared/contracts';
import { StopPage } from './stop.page';

const status = stopStatusFixture(new Date());
const stopped = membershipFixture({ stoppedAt: status.stoppedAt });

describe('StopPage', () => {
  let element: HTMLElement;
  let isUp: boolean;

  async function open(
    accounts: readonly AccountMembershipDto[],
    state?: Record<string, unknown>,
  ): Promise<void> {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'stop', component: StopPage },
          { path: '**', children: [] },
        ]),
        provideConsoleI18n(),
        {
          provide: AccountStopApi,
          useValue: {
            accounts: () =>
              Promise.resolve(
                isUp
                  ? { ok: true, value: { accounts, isStopOffered: true } }
                  : { ok: false, failure: 'unknown' },
              ),
            read: () => Promise.resolve({ ok: true, value: status }),
          },
        },
        { provide: NetworkStatus, useValue: { online: signal(true) } },
        { provide: ProjectsStore, useValue: { bySlug: () => undefined, active: () => [] } },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const harness = await RouterTestingHarness.create();
    element = harness.fixture.nativeElement as HTMLElement;
    document.body.append(element);
    await TestBed.inject(Router).navigateByUrl('/stop', state === undefined ? {} : { state });
    await harness.fixture.whenStable();
  }

  beforeEach(() => (isUp = true));
  afterEach(() => element.remove());

  it('puts focus on the heading after the press that led here', async () => {
    await open([stopped], { focusHeading: true });
    expect(element.querySelector('h1')?.textContent).toBe('Работа остановлена');
    expect(document.activeElement).toBe(element.querySelector('h1'));
  });

  it('puts it on the page’s own title when there are several accounts', async () => {
    await open([stopped, membershipFixture({ id: 'second', name: 'Личный' })], { focusHeading: true });
    expect(document.activeElement).toBe(element.querySelector('h1'));
  });

  it('leaves focus alone when the page is opened by its address', async () => {
    await open([stopped]);
    expect(document.activeElement).not.toBe(element.querySelector('h1'));
  });

  it('shows a section per owned account under one title, and none of a member’s', async () => {
    await open([
      stopped,
      membershipFixture({ id: 'second', name: 'Личный' }),
      membershipFixture({ id: 'third', name: 'Чужой', role: 'member' }),
    ]);
    expect(element.querySelectorAll('h1')).toHaveLength(1);
    expect(element.querySelectorAll('tc-stop-panel')).toHaveLength(2);
    expect(element.textContent).not.toContain('Чужой');
  });

  it('tells a member that only owners see it', async () => {
    await open([membershipFixture({ role: 'member' })]);
    expect(element.querySelector('[data-testid="stop-forbidden"]')).not.toBeNull();
    expect(element.querySelector('tc-stop-panel')).toBeNull();
  });

  it('offers a retry when the accounts could not be read', async () => {
    isUp = false;
    await open([stopped]);
    expect(element.querySelector('[data-testid="stop-accounts-error"]')).not.toBeNull();
    isUp = true;
    element.querySelector<HTMLButtonElement>('[data-testid="stop-accounts-error"] button')?.click();
    await vi.waitFor(() => expect(element.querySelector('tc-stop-panel')).not.toBeNull());
  });
});
