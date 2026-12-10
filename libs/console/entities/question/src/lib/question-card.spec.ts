import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { QuestionCard } from './question-card';
import type { QuestionContextDto } from '@shared/contracts';
import { QuestionItem } from './question.model';

const HOSTILE = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>';

function item(overrides: Partial<QuestionItem> = {}): QuestionItem {
  return {
    project: { slug: 'team-console', name: 'Team Console' },
    section: 'question',
    number: 90001,
    title: `${HOSTILE} Please approve my change`,
    url: 'https://github.com/geeera/team-console/issues/90001',
    ask: `/approve ${HOSTILE} (recommended)`,
    body: `**bold** [link](javascript:alert(1))\n${HOSTILE}`,
    authorTrusted: false,
    allowedCommands: ['approve', 'reject'],
    category: null,
    recommendation: null,
    context: null,
    ...overrides,
  };
}

@Component({
  imports: [QuestionCard],
  template: `<tc-question-card
    [item]="item()"
    [showProject]="showProject()"
    [embedOrigins]="origins()"
    [heading]="heading()"
    [readOnly]="readOnly()"
    ><div tc-question-previews data-testid="slot-previews">Screens</div>
    <button tc-question-actions type="button">Act</button></tc-question-card
  >`,
})
class Host {
  readonly item = signal(item());
  readonly showProject = signal(true);
  readonly origins = signal<readonly string[] | null>(null);
  readonly heading = signal<string | null>(null);
  readonly readOnly = signal(false);
}

const CONTEXT_NONE: QuestionContextDto = {
  summary: null,
  question: null,
  why: null,
  ifApproved: null,
  ifRejected: null,
  costAndRisk: null,
  structured: true,
};

const STORYBOOK = 'https://team-console-storybook.pages.dev';
const DESIGN_BODY =
  `Prototype: [editor states](${STORYBOOK}/?path=/story/editor--empty)\n\n` +
  `See also https://github.com/geeera/team-console/pull/9\n\n${HOSTILE}\n\n` +
  '<iframe src="https://evil.pages.dev"></iframe>';

describe('QuestionCard', () => {
  async function render() {
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [provideConsoleI18n()],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  it('renders every issue text as plain text: no element of it reaches the DOM', async () => {
    const { root } = await render();

    expect(root.querySelector('img, script')).toBeNull();
    expect(root.querySelector('a[href^="javascript"]')).toBeNull();
    expect(root.querySelector('h2')?.textContent).toBe(item().title);
    // The default item is from outside the team: marking its own answer line never makes it the team's advice
    // (#210, #211), hostile or not.
    expect(root.querySelector('tc-recommendation')).toBeNull();
    // The markup is stripped to words (#204); the HTML stays inert text.
    expect(root.querySelector('.question__body')?.textContent).toBe(`bold link\n${HOSTILE}`);
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('keeps hostile text inert even inside "Команда советует" for a trusted item', async () => {
    const { fixture, root } = await render();

    // `override` sits outside the outcome sides (approve/go, reject/no-go), so the outcomes block stays empty and
    // the ask line's own marked option is what "Команда советует" shows (#204's fallback for a trusted item).
    fixture.componentInstance.item.set(
      item({ section: 'release', ask: `/override ${HOSTILE} (рекомендую)`, authorTrusted: true }),
    );
    await fixture.whenStable();
    expect(root.querySelector('img, script')).toBeNull();
    expect(root.querySelector('tc-recommendation')?.textContent).toContain('<img src=x');
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('says what the team recommends in plain words, not command syntax (#204)', async () => {
    const { fixture, root } = await render();
    const recommendation = () => root.querySelector('[data-testid="recommendation"]');

    // A trusted item whose ask marks a recommendation the server did not surface as a structured verdict.
    fixture.componentInstance.item.set(
      item({
        section: 'release',
        ask: '/override — начинаем разработку по плану к демо 16 октября (рекомендую)',
        authorTrusted: true,
      }),
    );
    await fixture.whenStable();
    expect(recommendation()?.textContent).toContain('Команда советует');
    expect(recommendation()?.textContent).toContain('Начинаем разработку по плану к демо 16 октября');
    expect(recommendation()?.textContent).not.toMatch(/\/override|рекомендую/);

    fixture.componentInstance.item.set(item({ ask: '/approve · /reject', authorTrusted: true }));
    await fixture.whenStable();
    expect(recommendation()).toBeNull();

    // A team item says the recommended answer as a verb (#276).
    fixture.componentInstance.item.set(
      item({
        section: 'release',
        ask: '/go (рекомендую) · /no-go',
        recommendation: 'go',
        authorTrusted: true,
      }),
    );
    await fixture.whenStable();
    expect(recommendation()?.textContent).toContain('Выпускать релиз.');
    expect(recommendation()?.textContent).not.toMatch(/\/go|рекомендую/);
  });

  it('never shows "Команда советует" for an item from outside the team, even when it marks a recommendation itself (#210, #211)', async () => {
    const { fixture, root } = await render();

    fixture.componentInstance.item.set(
      item({
        ask: '/approve начинаем (рекомендую) · /reject что поменять',
        recommendation: 'approve',
        authorTrusted: false,
      }),
    );
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="recommendation"]')).toBeNull();
  });

  it('shows a fixed "вы" action line, never the plugin’s answer line, and never under "Команда советует" (#291)', async () => {
    const { fixture, root } = await render();

    fixture.componentInstance.item.set(
      item({
        section: 'owner',
        ask: 'Напиши «сделал», когда заведёшь аккаунты по чеклисту из #7 · /reject причина, если что-то не подходит',
        authorTrusted: true,
        allowedCommands: ['done'],
      }),
    );
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="recommendation"]')).toBeNull();
    const action = root.querySelector('[data-testid="action-text"]');
    expect(action?.textContent).toBe('Нажмите «Готово», когда сделаете.');
    expect(root.textContent).not.toContain('Напиши');
    expect(root.textContent).not.toContain('заведёшь');
    expect(root.textContent).not.toContain('·');
    expect(root.textContent).not.toContain('причина, если что-то не подходит');

    // A local section item gets the same fixed line, whatever its own ask reads; a design item without a
    // recommendation shows no block at all (#210).
    fixture.componentInstance.item.set(
      item({
        section: 'local',
        ask: 'Переключи источник GitHub Pages',
        authorTrusted: true,
        allowedCommands: ['done'],
      }),
    );
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="recommendation"]')).toBeNull();
    expect(root.querySelector('[data-testid="action-text"]')?.textContent).toBe(
      'Нажмите «Готово», когда сделаете.',
    );
    expect(root.textContent).not.toContain('Переключи');

    fixture.componentInstance.item.set(
      item({ section: 'design', ask: '/approve онбординг · /reject что поменять', authorTrusted: false }),
    );
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="recommendation"]')).toBeNull();
    expect(root.querySelector('[data-testid="action-text"]')).toBeNull();
  });

  it('shows the details without the answer line, team markers or markup (#204)', async () => {
    const { fixture, root } = await render();

    fixture.componentInstance.item.set(
      item({
        body: '**Your answer:** /approve (рекомендую) · /reject why\n<!-- pt-ask -->\n\nСегодня **решено**: `dev`.',
        authorTrusted: true,
      }),
    );
    await fixture.whenStable();
    expect(root.querySelector('.question__body')?.textContent).toBe('Сегодня решено: dev.');

    fixture.componentInstance.item.set(item({ body: '**Your answer:** /go\n<!-- pt-ask -->' }));
    await fixture.whenStable();
    expect(root.querySelector('details')).toBeNull();
  });

  it('marks an item whose author is not trusted, and not a trusted one', async () => {
    const { fixture, root } = await render();

    expect(root.querySelector('[data-testid="untrusted"]')?.textContent).toContain('Не от команды');

    fixture.componentInstance.item.set(item({ authorTrusted: true }));
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="untrusted"]')).toBeNull();
  });

  it('isolates the direction of the untrusted title and of the GitHub line (#287)', async () => {
    const { fixture, root } = await render();
    expect(root.querySelector('h2')?.getAttribute('dir')).toBe('auto');

    const summaryOnly: QuestionContextDto = {
      summary: 'Экран дизайна и демо',
      question: null,
      why: null,
      ifApproved: null,
      ifRejected: null,
      costAndRisk: null,
      structured: true,
    };
    fixture.componentInstance.item.set(
      item({ authorTrusted: true, title: 'Дизайн #20: экран дизайна и демо', context: summaryOnly }),
    );
    await fixture.whenStable();
    const githubTitle = root.querySelector('[data-testid="github-title"] [dir="auto"]');
    expect(githubTitle?.textContent).toBe('Дизайн #20: экран дизайна и демо');
  });

  it('is an article named by its title, tagged with its project, with the section and number', async () => {
    const { root } = await render();

    const article = root.querySelector('[role="article"]') as HTMLElement;
    const title = root.querySelector('h2') as HTMLElement;
    expect(article.getAttribute('aria-labelledby')).toBe(title.id);
    expect(root.querySelector('[data-testid="project-tag"]')?.textContent?.trim()).toBe('Team Console');
    expect(root.textContent).toContain('Вопрос');
    expect(root.textContent).toContain('#90001');
    expect(root.querySelector('button')?.textContent).toBe('Act');
  });

  it('reads the given heading instead of the title, which the page already shows (#457)', async () => {
    const { fixture, root } = await render();
    const host = fixture.componentInstance;
    host.item.set(item({ authorTrusted: true, context: { ...CONTEXT_NONE, summary: 'Краткое' } }));
    host.heading.set('Ждёт вашего решения');
    await fixture.whenStable();

    const title = root.querySelector('h2') as HTMLElement;
    expect(title.textContent?.trim()).toBe('Ждёт вашего решения');
    expect(root.querySelector('[role="article"]')?.getAttribute('aria-labelledby')).toBe(title.id);
    expect(root.textContent).not.toContain('Please approve my change');
    expect(root.querySelector('[data-testid="github-title"]')).toBeNull();
  });

  it('links to GitHub in a new tab without an opener, and shows no link without a url', async () => {
    const { fixture, root } = await render();

    const link = root.querySelector('a.question__link') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('https://github.com/geeera/team-console/issues/90001');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.getAttribute('target')).toBe('_blank');
    // The external-link pattern: a decorative icon, and the new tab said in words for a screen reader.
    expect(link.querySelector('tc-icon[data-testid="external-icon"]')?.getAttribute('aria-hidden')).toBe(
      'true',
    );
    expect(link.querySelector('.tc-sr-only')?.textContent?.trim()).toBe('(откроется в новой вкладке)');
    expect(link.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Открыть #90001 на GitHub (откроется в новой вкладке)',
    );

    fixture.componentInstance.item.set(item({ url: null, ask: null, body: null }));
    fixture.componentInstance.showProject.set(false);
    await fixture.whenStable();
    expect(root.querySelector('a.question__link')).toBeNull();
    expect(root.querySelector('tc-recommendation')).toBeNull();
    expect(root.querySelector('details')).toBeNull();
    expect(root.querySelector('[data-testid="project-tag"]')).toBeNull();
  });

  describe('context to decide in the console (#276)', () => {
    const CONTEXT: QuestionContextDto = {
      summary: 'Экран дизайна и демо',
      question: 'Утвердить дизайн экрана «Дизайн и демо»?',
      why: 'Повторяет уже утверждённые карточки.',
      ifApproved: 'Разработчик начнёт #20.',
      ifRejected: 'Дизайнер переделает экран.',
      costAndRisk: 'Бесплатно. Риск низкий.',
      structured: true,
    };
    const TEAM_DESIGN: Partial<QuestionItem> = {
      section: 'design',
      title: 'Дизайн #20: экран дизайна и демо',
      ask: '/approve экран (рекомендую) · /reject что поменять',
      body: '**Your answer:** /approve экран (рекомендую) · /reject что поменять\n<!-- pt-ask -->\n\nТекст.',
      authorTrusted: true,
      recommendation: 'approve',
      context: CONTEXT,
    };
    const text = (root: HTMLElement, testId: string) =>
      root.querySelector(`[data-testid="${testId}"]`)?.textContent?.replace(/\s+/g, ' ').trim();

    it('shows every section in its slot, in the order of the spec', async () => {
      const { fixture, root } = await render();
      fixture.componentInstance.item.set(item(TEAM_DESIGN));
      await fixture.whenStable();

      expect(root.querySelector('h2')?.textContent).toBe('Экран дизайна и демо');
      expect(text(root, 'github-title')).toBe('На GitHub: Дизайн #20: экран дизайна и демо');
      expect(text(root, 'question-text')).toBe(CONTEXT.question);
      expect(text(root, 'recommendation')).toContain('Утвердить. Повторяет уже утверждённые карточки.');
      const outcomes = Array.from(root.querySelectorAll('[data-testid="outcomes"] > div'), (row) => [
        row.querySelector('dt')?.textContent?.trim(),
        row.querySelector('dd')?.textContent?.trim(),
      ]);
      expect(outcomes).toEqual([
        ['Если утвердите', 'Разработчик начнёт #20.'],
        ['Если отклоните', 'Дизайнер переделает экран.'],
      ]);
      expect(text(root, 'cost')).toBe('Цена и риск: Бесплатно. Риск низкий.');

      const order = [
        'h2',
        '[data-testid="github-title"]',
        '[data-testid="question-text"]',
        '[data-testid="recommendation"]',
        '[data-testid="slot-previews"]',
        '[data-testid="outcomes"]',
        '[data-testid="cost"]',
        'button',
        'details',
        'a.question__link',
      ].map((selector) => root.querySelector(selector));
      expect(order.every((node) => node !== null)).toBe(true);
      for (let i = 1; i < order.length; i += 1) {
        const [before, after] = [order[i - 1] as Node, order[i] as Node];
        expect(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    });

    it('never shows the answer line, also not in the details', async () => {
      const { fixture, root } = await render();
      fixture.componentInstance.item.set(item(TEAM_DESIGN));
      await fixture.whenStable();
      expect(root.textContent).not.toMatch(/Your answer|Твой ответ|\/approve|\/reject/);

      fixture.componentInstance.origins.set([STORYBOOK]);
      await fixture.whenStable();
      expect(root.querySelector('[data-testid="markdown"]')?.textContent).not.toMatch(
        /Your answer|\/approve/,
      );
    });

    it('falls back for a body without the sections: the answer line’s options become outcomes', async () => {
      const { fixture, root } = await render();
      fixture.componentInstance.item.set(
        item({
          ...TEAM_DESIGN,
          section: 'question',
          ask: '/approve добавить экспорт в CSV (рекомендую) · /reject почему',
          context: {
            ...CONTEXT,
            summary: null,
            why: null,
            ifApproved: null,
            ifRejected: null,
            costAndRisk: null,
            structured: false,
            question: 'Команда предлагает экспорт.',
          },
        }),
      );
      await fixture.whenStable();

      expect(root.querySelector('h2')?.textContent).toBe('Дизайн #20: экран дизайна и демо');
      expect(root.querySelector('[data-testid="github-title"]')).toBeNull();
      expect(text(root, 'question-text')).toBe('Команда предлагает экспорт.');
      expect(text(root, 'recommendation')).toContain('Одобрить.');
      // The reject side is only the plugin's placeholder prompt ("почему"): dropped, not shown as a bare prompt (#291).
      expect(
        Array.from(root.querySelectorAll('[data-testid="outcomes"] dd'), (dd) => dd.textContent),
      ).toEqual(['Добавить экспорт в CSV']);
      expect(root.querySelector('[data-testid="outcomes"] dt')?.textContent).toBe('Если одобрите');
      expect(root.querySelector('[data-testid="cost"]')).toBeNull();
      expect(root.textContent).not.toMatch(/\/approve|\/reject|рекомендую/);
    });

    it('hides a slot whose section is missing, and asks for the price of a money decision', async () => {
      const { fixture, root } = await render();
      fixture.componentInstance.item.set(
        item({
          ...TEAM_DESIGN,
          section: 'question',
          category: 'money',
          context: { ...CONTEXT, question: null, ifRejected: null, costAndRisk: null },
        }),
      );
      await fixture.whenStable();

      expect(root.querySelector('[data-testid="question-text"]')).toBeNull();
      expect(root.querySelectorAll('[data-testid="outcomes"] > div')).toHaveLength(1);
      expect(text(root, 'cost')).toBe('Цена не указана — спросите PM');
    });

    it('shows the design previews only for the team’s own design question', async () => {
      const { fixture, root } = await render();
      fixture.componentInstance.item.set(item(TEAM_DESIGN));
      await fixture.whenStable();
      expect(root.querySelector('[data-testid="slot-previews"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="previews-untrusted"]')).toBeNull();

      fixture.componentInstance.item.set(item({ ...TEAM_DESIGN, section: 'question' }));
      await fixture.whenStable();
      expect(root.querySelector('[data-testid="slot-previews"]')).toBeNull();

      fixture.componentInstance.item.set(item({ ...TEAM_DESIGN, authorTrusted: false }));
      await fixture.whenStable();
      expect(root.querySelector('[data-testid="slot-previews"]')).toBeNull();
      expect(text(root, 'previews-untrusted')).toBe(
        'Превью скрыто: этот вопрос создала не команда. Откройте его на GitHub, если доверяете автору.',
      );
    });

    it('ignores context on an outsider’s item, even when one arrives', async () => {
      const { fixture, root } = await render();
      fixture.componentInstance.item.set(item({ ...TEAM_DESIGN, authorTrusted: false }));
      await fixture.whenStable();

      expect(root.querySelector('h2')?.textContent).toBe('Дизайн #20: экран дизайна и демо');
      // #210, #211: the item's own marked recommendation does not survive losing the team's trust either.
      for (const testId of ['github-title', 'question-text', 'recommendation', 'outcomes', 'cost']) {
        expect(root.querySelector(`[data-testid="${testId}"]`), testId).toBeNull();
      }
    });

    it('renders hostile context as text, never as elements', async () => {
      const { fixture, root } = await render();
      fixture.componentInstance.item.set(
        item({
          ...TEAM_DESIGN,
          context: { ...CONTEXT, summary: HOSTILE, question: HOSTILE, why: HOSTILE, ifApproved: HOSTILE },
        }),
      );
      await fixture.whenStable();

      expect(root.querySelector('img, script')).toBeNull();
      expect(root.querySelector('h2')?.textContent).toBe(HOSTILE);
      expect(text(root, 'question-text')).toBe(HOSTILE);
      expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    });
  });

  describe('on the Designs and demo screen (embedOrigins set)', () => {
    async function renderRich(overrides: Partial<QuestionItem> = {}) {
      const rendered = await render();
      rendered.fixture.componentInstance.item.set(
        item({ section: 'design', body: DESIGN_BODY, authorTrusted: true, ...overrides }),
      );
      rendered.fixture.componentInstance.origins.set([STORYBOOK]);
      await rendered.fixture.whenStable();
      return rendered;
    }

    it('renders the body as sanitised markdown, open, with nothing executable', async () => {
      const { root } = await renderRich();

      const markdown = root.querySelector('[data-testid="markdown"]') as HTMLElement;
      expect(root.querySelector('details')?.open).toBe(true);
      expect(markdown.querySelector('a')?.textContent).toBe('editor states');
      expect(markdown.querySelector('img, script, iframe')).toBeNull();
      expect(markdown.querySelector('[onerror]')).toBeNull();
      expect(root.querySelector('.question__body')).toBeNull();
      expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    });

    it('previews the first allowed link in the one frame the card builds itself', async () => {
      const { root } = await renderRich();

      const frames = root.querySelectorAll('iframe');
      expect(frames).toHaveLength(1);
      expect(frames[0]?.getAttribute('src')).toBe(`${STORYBOOK}/?path=/story/editor--empty`);
      expect(frames[0]?.getAttribute('title')).toBe('Предпросмотр к #90001');
    });

    it('shows a link off the allow-list as not embeddable, with no frame', async () => {
      const { root } = await renderRich({ body: 'Look: https://another.pages.dev/x' });

      expect(root.querySelector('iframe')).toBeNull();
      expect(root.querySelector('[data-testid="frame-refused"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="frame-open"]')?.getAttribute('href')).toBe(
        'https://another.pages.dev/x',
      );
    });

    it('keeps an item from outside the team as plain text: no markdown, no links, no frame', async () => {
      const { root } = await renderRich({ authorTrusted: false });

      expect(root.querySelector('[data-testid="preview"]')).toBeNull();
      expect(root.querySelector('iframe')).toBeNull();
      expect(root.querySelector('[data-testid="markdown"]')).toBeNull();
      expect(root.querySelector('.question__body')?.textContent).toBe(DESIGN_BODY);
      expect(root.querySelector('details a')).toBeNull();
    });

    it('never shows the raw answer line with its commands: it is the recommendation already (#275)', async () => {
      const { root } = await renderRich({
        body: '**Your answer:** /go (рекомендую) · /no-go что доделать\n<!-- pt-ask -->\n\nДемо: [стенд](https://example.com)',
        ask: '/go (рекомендую) · /no-go что доделать',
      });
      await new Promise((done) => setTimeout(done, 50));

      const details = root.querySelector('details')?.textContent ?? '';
      expect(details).toContain('стенд');
      expect(details).not.toContain('Your answer');
      expect(details).not.toContain('/no-go');
    });

    it('has no preview when the body links only to GitHub', async () => {
      const { root } = await renderRich({ body: 'See https://github.com/geeera/team-console/pull/9' });

      expect(root.querySelector('[data-testid="preview"]')).toBeNull();
    });
  });

  describe('owner questions (#1321)', () => {
    const ownerQuestions = [
      {
        number: 1,
        text: 'Где хранить файлы?',
        options: [
          { letter: 'a', text: 'Cloudflare R2', recommended: true },
          { letter: 'b', text: HOSTILE, recommended: false },
        ],
      },
    ];

    it('lists each question with its options, the recommended one marked, as plain text', async () => {
      const { fixture, root } = await render();
      fixture.componentInstance.item.set(item({ authorTrusted: true, ownerQuestions }));
      await fixture.whenStable();

      const list = root.querySelector('[data-testid="owner-questions"]');
      expect(list?.textContent).toContain('Где хранить файлы?');
      expect(root.querySelector('img, script')).toBeNull();
      const recommended = root.querySelectorAll('[data-recommended]');
      expect(recommended).toHaveLength(1);
      expect(recommended[0]?.textContent).toContain('Cloudflare R2');
      // #1323: the «Отклонить … Q2: b» stop-gap is gone, and the number is read once: no list around the questions.
      expect(root.querySelector('[data-testid="owner-questions-hint"]')).toBeNull();
      expect(list?.querySelector('ol, ul, li')).toBeNull();
    });

    it('leaves an option card\'s questions to the projected answer, and lists them read-only for a member (#1323)', async () => {
      const { fixture, root } = await render();
      fixture.componentInstance.item.set(
        item({ authorTrusted: true, ownerQuestions, ownerQuestionsRevision: 'a'.repeat(64) }),
      );
      await fixture.whenStable();

      expect(root.querySelector('[data-testid="owner-questions"]')).toBeNull();
      expect(root.querySelector('[tc-question-actions]')).not.toBeNull();
      expect(root.querySelector('[data-testid="member-note"]')).toBeNull();

      fixture.componentInstance.readOnly.set(true);
      await fixture.whenStable();

      expect(root.querySelector('[data-testid="owner-questions"]')?.textContent).toContain('Cloudflare R2');
      expect(root.querySelector('[data-testid="member-note"]')?.textContent).toContain(
        'Решает владелец аккаунта.',
      );
      expect(root.querySelector('[tc-question-actions]')).toBeNull();
    });

    it('marks each sensitive category beside the kind line, and no other (#1323)', async () => {
      const { fixture, root } = await render();
      fixture.componentInstance.item.set(
        item({ authorTrusted: true, category: 'money', categories: ['money', 'scope', 'legal'] }),
      );
      await fixture.whenStable();

      const chips = [...root.querySelectorAll('[data-testid="category-chip"]')];
      expect(chips.map((chip) => chip.getAttribute('data-category'))).toEqual(['money', 'legal']);
      expect(chips.map((chip) => chip.textContent?.trim())).toEqual(['деньги', 'юридическое']);
    });

    it('shows no options on a release card', async () => {
      const { fixture, root } = await render();
      fixture.componentInstance.item.set(item({ authorTrusted: true, section: 'release', ownerQuestions }));
      await fixture.whenStable();

      expect(root.querySelector('[data-testid="owner-questions"]')).toBeNull();
    });

    it("never shows an outsider's questions", async () => {
      const { fixture, root } = await render();
      fixture.componentInstance.item.set(item({ authorTrusted: false, ownerQuestions }));
      await fixture.whenStable();

      expect(root.querySelector('[data-testid="owner-questions"]')).toBeNull();
    });
  });
});
