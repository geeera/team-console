import { ApplicationInitStatus, Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TeamConfigClient, type TeamConfigSaveResult } from '@console/entities/team-config';
import { teamConfigViewOf } from '@console/entities/team-config/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { TeamConfig } from '@shared/contracts';
import { TeamQuickEditStore } from '../team-quick-edit.store';
import { QuickEditStatus } from './quick-edit-status';

const STORED: TeamConfig = { schema: 'team-config/v1', roles: { 'dev-heavy': { enabled: true } } };
const OFF: TeamConfig = { schema: 'team-config/v1', roles: { 'dev-heavy': { enabled: false } } };

@Component({
  imports: [QuickEditStatus],
  providers: [TeamQuickEditStore],
  template: `<tc-quick-edit-status [store]="store" />`,
})
class Host {
  readonly store = inject(TeamQuickEditStore);
}

async function render() {
  const client = {
    load: vi.fn(async () => ({ ok: true, view: teamConfigViewOf(STORED, { revision: 7 }) })),
    save: vi.fn(async (): Promise<TeamConfigSaveResult> => ({
      kind: 'saved',
      view: teamConfigViewOf(OFF, { revision: 8 }),
    })),
  };
  TestBed.configureTestingModule({
    imports: [Host],
    providers: [provideConsoleI18n(), { provide: TeamConfigClient, useValue: client }],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(Host);
  const root = fixture.nativeElement as HTMLElement;
  document.body.appendChild(root);
  const store = fixture.componentInstance.store;
  await store.load('acme');
  fixture.detectChanges();
  await fixture.whenStable();
  const live = root.querySelector<HTMLElement>('[data-testid="quick-status"]');
  return { fixture, root, store, live };
}

describe('QuickEditStatus', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('does not take focus when it first appears and nothing has focus', async () => {
    const { live } = await render();

    expect(live).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it('moves focus to the line once an outcome arrives and the control that had focus is gone', async () => {
    const { fixture, store, live } = await render();

    await store.apply({ role: 'dev-heavy', key: 'enabled', value: false }, 'Quick edit');
    fixture.detectChanges();
    await fixture.whenStable();

    expect(live?.textContent).toContain('8');
    expect(document.activeElement).toBe(live);
  });

  it('leaves focus where it is when something still holds it', async () => {
    const { fixture, root, store } = await render();
    const outside = document.createElement('button');
    root.appendChild(outside);
    outside.focus();

    await store.apply({ role: 'dev-heavy', key: 'enabled', value: false }, 'Quick edit');
    fixture.detectChanges();
    await fixture.whenStable();

    expect(document.activeElement).toBe(outside);
  });
});
