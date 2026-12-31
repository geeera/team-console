import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideConsoleI18n } from '@console/shared/i18n';
import { ImportDecisions } from './import-decisions';
import {
  IMPORT_DONE_STATS,
  importRunFixture,
  importScreenProviders,
  type ImportScreenFixture,
} from './import-decisions.fixtures';

async function render(fixture: ImportScreenFixture = {}): Promise<ComponentFixture<ImportDecisions>> {
  TestBed.configureTestingModule({
    providers: [provideRouter([]), provideConsoleI18n(), ...importScreenProviders(fixture)],
  });
  const component = TestBed.createComponent(ImportDecisions);
  component.autoDetectChanges();
  await settle(component);
  return component;
}

/** The store reads the runs after the owner check, outside Angular's pending tasks: let both land. */
async function settle(component: ComponentFixture<ImportDecisions>): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await component.whenStable();
  }
}

const root = (component: ComponentFixture<ImportDecisions>): HTMLElement =>
  component.nativeElement as HTMLElement;

describe('ImportDecisions', () => {
  it('tells a member the import is the owner’s and reads nothing', async () => {
    const component = await render({ owner: false });
    expect(root(component).querySelector('[data-testid="import-owner-only"]')).not.toBeNull();
    expect(root(component).querySelector('[data-testid="import-start"]')).toBeNull();
  });

  it('starts with the facts, every GitHub project ticked and the console project without a box', async () => {
    const component = await render();
    const page = root(component);
    expect(page.querySelector('[data-testid="import-start"]')?.textContent).toContain('acme-owner');
    expect(page.querySelectorAll('[data-testid="import-project"] input:checked')).toHaveLength(2);
    expect(page.querySelector('.console-row')?.textContent).toContain('Notes');
  });

  it('cannot start with every project unticked', async () => {
    const component = await render();
    const page = root(component);
    page.querySelectorAll<HTMLInputElement>('[data-testid="import-project"] input').forEach((box) => {
      box.click();
    });
    await settle(component);
    expect(page.querySelector<HTMLButtonElement>('[data-testid="import-begin"]')?.disabled).toBe(true);
    expect(page.querySelector('#import-pick-one')).not.toBeNull();
  });

  it('starts the ticked projects and shows their progress', async () => {
    const component = await render();
    const page = root(component);
    page.querySelector<HTMLInputElement>('[data-testid="import-project"] input')?.click();
    page.querySelector<HTMLButtonElement>('[data-testid="import-begin"]')?.click();
    await settle(component);
    const rows = [...page.querySelectorAll('[data-testid="import-row"]')];
    expect(rows.map((row) => row.getAttribute('data-state'))).toEqual(['none', 'none', 'queued']);
    expect(page.querySelector('[data-testid="import-stop"]')).not.toBeNull();
  });

  it('says when a paused run resumes and why a stopped one stopped', async () => {
    const component = await render({
      runs: {
        'team-console': importRunFixture('team-console', { notBefore: '2099-01-01T10:42:00.000Z' }),
        landing: importRunFixture('landing', { state: 'failed', error: 'no-access' }),
      },
    });
    const page = root(component);
    const states = [...page.querySelectorAll('[data-testid="import-row"]')].map((row) =>
      row.getAttribute('data-state'),
    );
    expect(states).toEqual(['stopped', 'none', 'paused']);
    expect(page.textContent).toContain('acme/landing');
    expect(page.querySelector('[data-testid="import-resume"]')).not.toBeNull();
    // Only the no-access reason points at the GitHub connection.
    const check = page.querySelectorAll('[data-testid="import-check-connection"]');
    expect(check).toHaveLength(1);
    expect(check[0]?.getAttribute('href')).toBe('/settings');
  });

  it('sums up with the skipped reasons and links to the comments to re-answer', async () => {
    const component = await render({
      runs: {
        'team-console': importRunFixture('team-console', { state: 'done' }, IMPORT_DONE_STATS),
        landing: importRunFixture('landing', { state: 'done' }),
      },
    });
    const page = root(component);
    expect(page.querySelector('[data-testid="import-done"]')?.textContent).toContain('46');
    expect(page.querySelectorAll('[data-testid="import-skipped"] tbody tr')).toHaveLength(5);
    expect(page.querySelector('[data-testid="import-skipped"] thead')?.textContent).toContain('Сколько');
    const links = [...page.querySelectorAll<HTMLAnchorElement>('.samples a')];
    expect(links.map((link) => link.href)).toContain(
      'https://github.com/acme/team-console/issues/101#issuecomment-9001',
    );
    // «{{key}} · {{date}}» and the kit's external icon (ADR 0017: Plex has no ↗), the date a calendar day in the
    // owner's language.
    expect(links[0]?.textContent?.replace(/\s+/g, ' ').trim()).toBe('#101 · 14 ноября');
    expect(links[0]?.querySelector('tc-icon')?.getAttribute('name')).toBe('external');
    // Only the two reasons worth re-answering disclose their comments.
    expect(page.querySelector('[data-testid="import-samples-edited"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="import-samples-unparsed"]')).not.toBeNull();
    expect(page.querySelectorAll('details.samples')).toHaveLength(2);
    expect(page.querySelector('[data-testid="import-open-log"]')?.getAttribute('href')).toBe('/decisions');
  });
  it('offers a project added after the import from the summary', async () => {
    const component = await render({
      runs: { 'team-console': importRunFixture('team-console', { state: 'done' }) },
    });
    const more = root(component).querySelector('.done__more');
    expect(more?.textContent).toContain('Добавили проект после переноса?');
    expect([...(more?.querySelectorAll('button') ?? [])].map((button) => button.textContent?.trim())).toEqual(
      ['Перенести Landing'],
    );
  });
});
