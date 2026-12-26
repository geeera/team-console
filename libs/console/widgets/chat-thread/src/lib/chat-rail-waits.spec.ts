import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { QuestionsApi, type QuestionItem } from '@console/entities/question';
import { NetworkStatus } from '@console/shared/api';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { NeedsYouProjectRef } from '@shared/contracts';
import { ChatRailWaits } from './chat-rail-waits';

const TC: NeedsYouProjectRef = { slug: 'team-console', name: 'Team console' };

const question = (number: number, overrides: Partial<QuestionItem> = {}): QuestionItem => ({
  project: TC,
  section: 'question',
  number,
  title: `Question ${String(number)}`,
  url: null,
  ask: null,
  body: null,
  authorTrusted: true,
  allowedCommands: ['approve', 'reject'],
  category: null,
  categories: [],
  recommendation: null,
  context: null,
  ...overrides,
});

@Component({
  imports: [ChatRailWaits],
  template: `<tc-chat-rail-waits [project]="project()" />`,
})
class Host {
  readonly project = signal<NeedsYouProjectRef>(TC);
}

describe('ChatRailWaits (#1643)', () => {
  async function render(answers: Array<QuestionItem[] | Error>) {
    const queue = [...answers];
    const api = {
      projectQuestions: vi.fn(async () => {
        const next = queue.shift();
        if (next instanceof Error) {
          throw next;
        }
        return next ?? [];
      }),
    };
    const online = signal(true);
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        provideConsoleI18n(),
        provideRouter([]),
        { provide: QuestionsApi, useValue: api },
        { provide: NetworkStatus, useValue: { online } },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(Host);
    const root = fixture.nativeElement as HTMLElement;
    const settle = async (): Promise<void> => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settle();
    const text = (testId: string): string =>
      root.querySelector(`[data-testid="${testId}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    return { fixture, root, api, online, settle, text };
  }

  it('names the first three questions with their kind and says how many wait in all', async () => {
    const { root, text, api } = await render([
      [question(412, { key: 'TC-412' }), question(7, { section: 'design' }), question(9), question(10)],
    ]);

    expect(api.projectQuestions).toHaveBeenCalledWith(TC);
    const rows = root.querySelectorAll('[data-testid="chat-rail-question"]');
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent?.replace(/\s+/g, ' ')).toContain('Question 412');
    expect(rows[0]?.textContent?.replace(/\s+/g, ' ')).toContain('Вопрос · #412');
    expect(rows[0]?.querySelector('a')?.getAttribute('href')).toBe('/p/team-console/t/412');
    expect(rows[1]?.textContent).toContain('Согласование дизайна');
    expect(rows[1]?.querySelector('a')?.getAttribute('href')).toBe('/p/team-console/questions');
    expect(text('chat-rail-waits-all')).toBe('Все вопросы: 4');
    expect(root.querySelector('[data-testid="chat-rail-waits"]')?.getAttribute('aria-labelledby')).toBe(
      root.querySelector('h2')?.id,
    );
    expect(root.querySelector('h2')?.textContent).toBe('Ждут вашего решения');
  });

  it('says in one line that nothing waits', async () => {
    const { text, root } = await render([[]]);

    expect(text('chat-rail-waits-empty')).toBe('Ничего не ждёт вашего решения.');
    expect(root.querySelector('[data-testid="chat-rail-waits-all"]')).toBeNull();
  });

  it('shows its own failed state with Retry, and reads again on it', async () => {
    const { root, text, api, settle } = await render([new Error('503'), [question(1)]]);

    expect(text('chat-rail-waits-error')).toContain('Вопросы не загрузились.');
    root.querySelector<HTMLButtonElement>('[data-testid="chat-rail-waits-error"] button')?.click();
    await settle();

    expect(api.projectQuestions).toHaveBeenCalledTimes(2);
    expect(root.querySelectorAll('[data-testid="chat-rail-question"]')).toHaveLength(1);
  });

  it('says the network is gone over what it has, and reads again when it returns after a failure', async () => {
    const { root, text, api, online, settle } = await render([new Error('offline'), [question(1)]]);
    online.set(false);
    await settle();

    expect(text('chat-rail-offline')).toBe('Нет сети. Показано то, что загрузилось раньше.');
    expect(api.projectQuestions).toHaveBeenCalledTimes(1);

    online.set(true);
    await settle();

    expect(api.projectQuestions).toHaveBeenCalledTimes(2);
    expect(root.querySelector('[data-testid="chat-rail-offline"]')).toBeNull();
    expect(root.querySelectorAll('[data-testid="chat-rail-question"]')).toHaveLength(1);
  });

  it('reads the new project’s questions when the project changes', async () => {
    const { fixture, api, settle } = await render([[question(1)], []]);

    fixture.componentInstance.project.set({ slug: 'storify', name: 'Storify' });
    await settle();

    expect(api.projectQuestions).toHaveBeenLastCalledWith({ slug: 'storify', name: 'Storify' });
  });
});
