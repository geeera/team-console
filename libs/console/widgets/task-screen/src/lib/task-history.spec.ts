import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { HistoryEntry } from '@console/entities/item';
import { provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import { TaskHistory } from './task-history';
import { TaskNames } from './task-names';

const entry = (line: HistoryEntry['line']): HistoryEntry => ({
  id: 'e1',
  at: '2026-11-01T10:00:00.000Z',
  actor: { kind: 'owner', name: 'owner' },
  isOwner: true,
  line,
});

describe('TaskHistory', () => {
  async function render(line: HistoryEntry['line'], slug: string | null): Promise<HTMLElement> {
    TestBed.configureTestingModule({ providers: [provideConsoleI18n(), provideRouter([])] });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(TaskHistory);
    fixture.componentRef.setInput('history', [entry(line)]);
    fixture.componentRef.setInput('names', new TaskNames(TestBed.inject(TranslocoService), () => []));
    fixture.componentRef.setInput('slug', slug);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it('links a linked pull request to its console page (#1106)', async () => {
    const root = await render({ kind: 'pr-linked', number: 61 }, 'team-console');
    const link = root.querySelector<HTMLAnchorElement>('[data-testid="task-history-pr"]');
    expect(link?.getAttribute('href')).toBe('/p/team-console/prs/61');
    expect(link?.textContent?.trim()).toBe('PR #61');
  });

  it('shows the line alone without a number or a project', async () => {
    expect((await render({ kind: 'pr-linked', number: null }, 'team-console')).querySelector('a')).toBeNull();
    TestBed.resetTestingModule();
    expect((await render({ kind: 'pr-linked', number: 61 }, null)).querySelector('a')).toBeNull();
  });

  it('never draws the stored constant of a comment without text (#1555)', async () => {
    const root = await render({ kind: 'comment', text: '[files]' }, 'team-console');
    expect(root.textContent).not.toContain('[files]');
    expect(root.textContent).toContain('Приложены файлы');
  });
});
