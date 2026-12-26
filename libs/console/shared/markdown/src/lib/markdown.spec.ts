import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Markdown } from './markdown';
import type { RenderedMarkdown } from './rendered-markdown';

@Component({
  imports: [Markdown],
  template: `<tc-markdown [text]="text()" [reply]="reply()" (rendered)="last = $event" />`,
})
class Host {
  readonly text = signal('Prototype: [states](https://a.pages.dev/x) <img src=x onerror="window.__pwned=1">');
  readonly reply = signal(false);
  last: RenderedMarkdown | null = null;
}

/** Nine link items with a note each, as a PM lists the places it read. */
const NINE_LINKS = Array.from(
  { length: 9 },
  (_, i) => `- [Ссылка ${String(i + 1)}](https://example.org/${String(i + 1)}) — описание ${String(i + 1)}`,
).join('\n');

describe('Markdown', () => {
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

  it('renders sanitised prose once the renderer has loaded, and reports its links', async () => {
    const { fixture, root } = await render();

    expect(root.querySelector('.tc-markdown a')?.getAttribute('href')).toBe('https://a.pages.dev/x');
    expect(root.querySelector('img, script, [onerror]')).toBeNull();
    expect(root.querySelector('.tc-markdown--plain')).toBeNull();
    expect(fixture.componentInstance.last?.links).toEqual(['https://a.pages.dev/x']);
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('names a refused image in the interface language (#189)', async () => {
    const { root } = await render();

    expect(root.textContent).toContain('изображение');
    expect(root.textContent).not.toContain('image');
  });

  it('re-renders when the text changes', async () => {
    const { fixture, root } = await render();
    fixture.componentInstance.text.set('**bold**');
    await fixture.whenStable();

    expect(root.querySelector('.tc-markdown strong')?.textContent).toBe('bold');
    expect(fixture.componentInstance.last?.links).toEqual([]);
  });

  describe('as a reply (#1643)', () => {
    async function renderReply(text: string) {
      const rendered = await render();
      rendered.fixture.componentInstance.reply.set(true);
      rendered.fixture.componentInstance.text.set(text);
      await rendered.fixture.whenStable();
      return rendered;
    }

    it('shows a list of nine links as five rows and a button that says what it opens', async () => {
      const { root } = await renderReply(`Вот что я нашёл:\n\n${NINE_LINKS}`);

      const rows = root.querySelectorAll('.tc-markdown__row');
      expect(rows).toHaveLength(5);
      expect(rows[0]?.querySelector('a')?.textContent).toBe('Ссылка 1');
      expect(rows[0]?.querySelector('a')?.getAttribute('href')).toBe('https://example.org/1');
      expect(rows[0]?.querySelector('a')?.getAttribute('rel')).toBe('noopener noreferrer');
      expect(rows[0]?.querySelector('a')?.getAttribute('target')).toBe('_blank');
      expect(rows[0]?.querySelector('.tc-markdown__row-note')?.textContent).toBe('описание 1');
      expect(rows[0]?.querySelector('.tc-markdown__row-host')?.textContent).toBe('example.org');
      const more = root.querySelector<HTMLButtonElement>('[data-testid="markdown-more-links"]');
      expect(more?.textContent?.trim()).toBe('Показать ещё 4');
      expect(more?.getAttribute('aria-label')).toBe('Показать ещё 4 ссылки');
      expect(root.querySelector('.tc-markdown__part p')?.textContent).toBe('Вот что я нашёл:');
    });

    it('opens the rest on the button and moves focus to the first row it revealed', async () => {
      const { fixture, root } = await renderReply(NINE_LINKS);

      root.querySelector<HTMLButtonElement>('[data-testid="markdown-more-links"]')?.click();
      await fixture.whenStable();

      const rows = root.querySelectorAll('.tc-markdown__row');
      expect(rows).toHaveLength(9);
      expect(root.querySelector('[data-testid="markdown-more-links"]')).toBeNull();
      expect(document.activeElement).toBe(rows[5]?.querySelector('a'));
    });

    it('keeps six links as six rows without a button, and a plain list as a list', async () => {
      const { fixture, root } = await renderReply(NINE_LINKS.split('\n').slice(0, 6).join('\n'));
      expect(root.querySelectorAll('.tc-markdown__row')).toHaveLength(6);
      expect(root.querySelector('[data-testid="markdown-more-links"]')).toBeNull();

      fixture.componentInstance.text.set('- одно\n- другое\n- третье');
      await fixture.whenStable();
      expect(root.querySelector('.tc-markdown__row')).toBeNull();
      expect(root.querySelectorAll('.tc-markdown__part ul li')).toHaveLength(3);
    });

    it('puts a table in a focusable box named in the interface language', async () => {
      const { root } = await renderReply('| a | b |\n| - | - |\n| 1 | 2 |');

      const box = root.querySelector('.tc-markdown__table');
      expect(box?.getAttribute('tabindex')).toBe('0');
      expect(box?.getAttribute('role')).toBe('group');
      expect(box?.getAttribute('aria-label')).toBe('Таблица 1');
      expect(box?.querySelector('table td')?.textContent).toBe('1');
    });

    it('changes nothing without `reply`: the list stays a list, the table stays bare', async () => {
      const { fixture, root } = await render();
      fixture.componentInstance.text.set(`${NINE_LINKS}\n\n| a |\n| - |\n| 1 |`);
      await fixture.whenStable();

      expect(root.querySelector('.tc-markdown--reply')).toBeNull();
      expect(root.querySelectorAll('.tc-markdown > ul > li')).toHaveLength(9);
      expect(root.querySelector('.tc-markdown__table')).toBeNull();
      expect(root.querySelector('.tc-markdown > table')).not.toBeNull();
    });
  });
});
