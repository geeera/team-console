import { ApplicationInitStatus, Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TeamConfigClient, type TeamConfigSaveResult } from '@console/entities/team-config';
import { teamConfigViewOf } from '@console/entities/team-config/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { TeamConfig } from '@shared/contracts';
import { TeamQuickEditStore } from '../team-quick-edit.store';
import { QuickEditStatus } from './quick-edit-status';

const STORED: TeamConfig = {
  schema: 'team-config/v1',
  roles: { 'dev-heavy': { enabled: true }, pm: { model: 'claude-opus-5-5' } },
};
const OFF: TeamConfig = {
  schema: 'team-config/v1',
  roles: { 'dev-heavy': { enabled: false }, pm: { model: 'claude-opus-5-5' } },
};
const SONNET: TeamConfig = {
  schema: 'team-config/v1',
  roles: { 'dev-heavy': { enabled: true }, pm: { model: 'claude-sonnet-5' } },
};

@Component({
  imports: [QuickEditStatus],
  providers: [TeamQuickEditStore],
  template: `<tc-quick-edit-status [store]="store" />`,
})
class Host {
  readonly store = inject(TeamQuickEditStore);
}

async function render(
  save: () => Promise<TeamConfigSaveResult> = async () => ({
    kind: 'saved',
    view: teamConfigViewOf(OFF, { revision: 8 }),
  }),
) {
  const client = {
    load: vi.fn(async () => ({ ok: true, view: teamConfigViewOf(STORED, { revision: 7 }) })),
    save: vi.fn(save),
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
  return { fixture, root, store, live, client };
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

  it('shows the Receipt worded as the issue’s own example, and Undo restores the previous model (#1547 P1-4)', async () => {
    const { fixture, root, store, client } = await render(async () => ({
      kind: 'saved',
      view: teamConfigViewOf(SONNET, { revision: 8 }),
    }));

    await store.apply({ role: 'pm', key: 'model', value: 'claude-sonnet-5' }, 'Quick edit');
    fixture.detectChanges();
    await fixture.whenStable();

    const receipt = root.querySelector('[data-testid="quick-receipt"]');
    expect(receipt?.querySelector('.tc-receipt__verb')?.textContent?.trim()).toBe(
      'Модель PM: Opus 5.5 → Sonnet 5',
    );

    client.save.mockResolvedValueOnce({ kind: 'saved', view: teamConfigViewOf(STORED, { revision: 9 }) });
    root.querySelector<HTMLButtonElement>('[data-testid="quick-undo"]')?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(store.resolved()?.roles.pm.model).toBe('claude-opus-5-5');
    expect(root.querySelector('[data-testid="quick-receipt"] .tc-receipt__verb')?.textContent?.trim()).toBe(
      'Модель PM: Sonnet 5 → Opus 5.5',
    );
    expect(root.querySelector('[data-testid="quick-undo"]')).toBeNull();
  });

  it('leaves Undo retryable when it fails, and Retry re-sends the same reversed change', async () => {
    const { fixture, root, store, client } = await render(async () => ({
      kind: 'saved',
      view: teamConfigViewOf(SONNET, { revision: 8 }),
    }));

    await store.apply({ role: 'pm', key: 'model', value: 'claude-sonnet-5' }, 'Quick edit');
    fixture.detectChanges();
    await fixture.whenStable();

    client.save.mockResolvedValueOnce({ kind: 'failed' });
    root.querySelector<HTMLButtonElement>('[data-testid="quick-undo"]')?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    await fixture.whenStable();

    // The failed undo changed nothing: the model stays as the first save left it, and Retry replaces the Receipt.
    expect(store.resolved()?.roles.pm.model).toBe('claude-sonnet-5');
    expect(root.querySelector('[data-testid="quick-receipt"]')).toBeNull();
    expect(root.querySelector<HTMLButtonElement>('[data-testid="quick-retry"]')).not.toBeNull();

    client.save.mockResolvedValueOnce({ kind: 'saved', view: teamConfigViewOf(STORED, { revision: 9 }) });
    root.querySelector<HTMLButtonElement>('[data-testid="quick-retry"]')?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(store.resolved()?.roles.pm.model).toBe('claude-opus-5-5');
    expect(root.querySelector('[data-testid="quick-retry"]')).toBeNull();
    expect(root.querySelector('[data-testid="quick-receipt"] .tc-receipt__verb')?.textContent?.trim()).toBe(
      'Модель PM: Sonnet 5 → Opus 5.5',
    );
  });
});
