import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  decisionEntryFixture,
  EDITED_DECISION,
  IMPORTED_DECISION,
  MARKUP_DECISION,
  PLAIN_DECISION,
  REPLACED_HIDDEN_DECISION,
  REPLACING_DECISION,
  type DecisionLogViewer,
} from '@console/entities/decision-log';
import { provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import type { DecisionLogEntryDto } from '@shared/contracts';
import { DecisionEntry } from './decision-entry';

function render(
  entry: DecisionLogEntryDto,
  inputs: { terms?: string[]; viewer?: DecisionLogViewer; canMark?: boolean } = {},
): HTMLElement {
  TestBed.configureTestingModule({ providers: [provideRouter([]), provideConsoleI18n()] });
  const fixture = TestBed.createComponent(DecisionEntry);
  fixture.componentRef.setInput('entry', entry);
  fixture.componentRef.setInput('terms', inputs.terms ?? []);
  fixture.componentRef.setInput('viewer', inputs.viewer ?? 'owner');
  fixture.componentRef.setInput('canMark', inputs.canMark ?? false);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('DecisionEntry', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is an article labelled by its title, with the words verbatim and every question', () => {
    const root = render(decisionEntryFixture());
    const article = root.querySelector('article');
    const title = root.querySelector('h3');
    expect(article?.getAttribute('aria-labelledby')).toBe(title?.id);
    expect(root.querySelector('[data-testid="decision-words"]')?.textContent).toContain('Берём R2');
    expect(root.textContent).toContain('90 дней');
    expect(root.querySelectorAll('[data-chosen]')).toHaveLength(2);
    expect(root.querySelector('ol')).toBeNull();
  });

  it('renders HTML and markdown in the words as text', () => {
    const root = render(MARKUP_DECISION);
    const words = root.querySelector('[data-testid="decision-words"]');
    expect(words?.querySelector('b')).toBeNull();
    expect(words?.textContent).toContain('<b>x</b> **bold**');
    expect(words?.querySelector('a')).toBeNull();
  });

  it('shows an imported entry with its marks, a hidden secret and no empty rows', () => {
    const root = render(IMPORTED_DECISION);
    expect(root.querySelector('[data-testid="decision-imported"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="decision-unverified"]')).not.toBeNull();
    expect(root.textContent).not.toContain('github-token');
    expect(root.querySelector('.decision-text__secret')).not.toBeNull();
    expect(root.querySelector('h3')?.textContent?.trim()).toBe('#780');
    expect(root.querySelector('.qs')).toBeNull();
  });

  it('omits a quote that only repeats the command', () => {
    expect(render(PLAIN_DECISION).querySelector('[data-testid="decision-words"]')).toBeNull();
  });

  it('marks search hits and opens the options when a hit is among them', () => {
    const root = render(decisionEntryFixture(), { terms: ['seaweedfs'] });
    expect(root.querySelector('details')?.open).toBe(true);
    expect(root.querySelector('mark')?.textContent).toBe('SeaweedFS');
  });

  describe('the reader and the source (#1445)', () => {
    const testid = (root: HTMLElement, id: string) => root.querySelector(`[data-testid="${id}"]`);
    const noKind = decisionEntryFixture({ kind: null, categories: [] });

    it('gives the owner «Ваши слова» and the «без вида» chip', () => {
      const text = render(noKind).textContent;
      expect(text).toContain('Ваши слова');
      expect(text).toContain('без вида');
    });

    it('gives a member «Слова владельца» and no «без вида» chip', () => {
      const text = render(noKind, { viewer: 'member' }).textContent;
      expect(text).toContain('Слова владельца');
      expect(text).not.toContain('без вида');
    });

    it('shows neither label, nor the chip, nor the mark while the role is unknown', () => {
      const root = render(noKind, { viewer: 'unknown', canMark: true });
      expect(root.textContent).not.toContain('Ваши слова');
      expect(root.textContent).not.toContain('Слова владельца');
      expect(root.textContent).not.toContain('без вида');
      expect(testid(root, 'supersede-open')).toBeNull();
    });

    it('marks a comment edited after the decision, with its date, never naming who edited it', () => {
      // jsdom has no matchMedia; the date's hover label asks it whether the device hovers.
      vi.stubGlobal('matchMedia', () => ({ matches: false }));
      const chip = testid(render(EDITED_DECISION), 'decision-edited');
      expect(chip?.textContent).toContain('Комментарий изменён после решения');
      expect(chip?.textContent).toMatch(/, Изменён .+ в .+$/);
      // The date is said once (#1478): no `title`, and the hover label is hidden from the accessible tree.
      expect(chip?.hasAttribute('title')).toBe(false);
      const tooltip = chip?.parentElement?.querySelector('tc-tooltip');
      expect(tooltip?.textContent).toMatch(/^Изменён .+ в .+$/);
      expect(tooltip?.getAttribute('aria-hidden')).toBe('true');
      expect(chip?.textContent).not.toMatch(/\bвы\b/);
    });

    it('has no edited chip on an entry never edited', () => {
      expect(testid(render(decisionEntryFixture()), 'decision-edited')).toBeNull();
    });

    it('links to nothing on another host or scheme', () => {
      const root = render(
        decisionEntryFixture({
          item: {
            number: 12,
            key: null,
            title: 'Задача',
            url: 'https://github.com.evil.example/x/y/issues/12',
          },
          sourceUrl: 'javascript:alert(1)',
        }),
      );
      expect(root.querySelector('a[href*="evil"]')).toBeNull();
      expect(root.querySelector('a[href^="javascript"]')).toBeNull();
      expect(root.textContent).toContain('Задача недоступна');
    });

    it('links the item and the comment on github.com', () => {
      const root = render(
        decisionEntryFixture({
          item: {
            number: 12,
            key: null,
            title: 'Задача',
            url: 'https://github.com/geeera/team-console/issues/12',
          },
          sourceUrl: 'https://github.com/geeera/team-console/issues/12#issuecomment-3',
        }),
      );
      const links = [...root.querySelectorAll('a[target="_blank"]')].map((a) => a.getAttribute('href'));
      expect(links).toContain('https://github.com/geeera/team-console/issues/12');
      expect(links).toContain('https://github.com/geeera/team-console/issues/12#issuecomment-3');
    });

    it('draws an empty-kind redaction as the redaction mark', () => {
      const root = render(decisionEntryFixture({ ownerSaid: 'ключ [redacted:] тут', questions: null }));
      expect(root.querySelector('.decision-text__secret')).not.toBeNull();
      expect(root.textContent).not.toContain('[redacted:]');
    });
  });

  describe('«Заменено» (#1327 S5)', () => {
    const testid = (root: HTMLElement, id: string) => root.querySelector(`[data-testid="${id}"]`);

    it('offers the owner «Отметить как заменённое» on an entry not replaced yet', () => {
      expect(testid(render(decisionEntryFixture(), { canMark: true }), 'supersede-open')).not.toBeNull();
    });

    it('offers nothing without the owner’s right', () => {
      expect(testid(render(decisionEntryFixture()), 'supersede-open')).toBeNull();
    });

    it('never offers it to a member', () => {
      expect(
        testid(render(decisionEntryFixture(), { canMark: true, viewer: 'member' }), 'supersede-open'),
      ).toBeNull();
    });

    it('never offers it on a replaced entry, which links to its replacement', () => {
      const replaced = decisionEntryFixture({
        supersededBy: [{ id: 9, decidedAt: '2026-12-09T10:00:00.000Z', ownerSaid: '' }],
      });
      const root = render(replaced, { canMark: true });
      expect(testid(root, 'supersede-open')).toBeNull();
      expect(root.querySelector('article')?.classList).toContain('entry--replaced');
      expect(testid(root, 'decision-replaced-by')?.getAttribute('href')).toContain('focus=9');
    });

    it('names the replacing decision by its date and words, as plain text', () => {
      const replaced = decisionEntryFixture({
        supersededBy: [{ id: 9, decidedAt: '2026-12-09T10:00:00.000Z', ownerSaid: 'Переходим на <b>R2</b>' }],
      });
      const link = testid(render(replaced), 'decision-replaced-by');
      // The trailing arrow is the kit's icon (ADR 0017: Plex has no →), so the words end at the quote.
      expect(link?.textContent?.trim()).toMatch(/Заменено решением от .+: «Переходим на <b>R2<\/b>»$/);
      expect(link?.lastElementChild?.matches('tc-icon[name="arrow-right"]')).toBe(true);
      expect(link?.querySelector('b')).toBeNull();
    });

    it('gives the words their own direction, so right-to-left text reads right', () => {
      const replaced = decisionEntryFixture({
        supersededBy: [{ id: 9, decidedAt: '2026-12-09T10:00:00.000Z', ownerSaid: 'נעבור ל-R2' }],
      });
      const link = testid(render(replaced), 'decision-replaced-by');
      expect(link?.querySelector('[dir="auto"]')?.textContent).toBe('נעבור ל-R2');
      expect(link?.textContent?.trim()).toMatch(/«נעבור ל-R2»$/);
    });

    it('shows no stray text when the translation has no slot for the words', () => {
      const replaced = decisionEntryFixture({
        supersededBy: [{ id: 9, decidedAt: '2026-12-09T10:00:00.000Z', ownerSaid: 'R2' }],
      });
      TestBed.configureTestingModule({ providers: [provideRouter([]), provideConsoleI18n()] });
      TestBed.inject(TranslocoService).setTranslation({ 'decisions.replaced.byWords': 'Заменено' }, 'ru', {
        merge: true,
      });
      const fixture = TestBed.createComponent(DecisionEntry);
      fixture.componentRef.setInput('entry', replaced);
      fixture.detectChanges();
      const link = testid(fixture.nativeElement as HTMLElement, 'decision-replaced-by');
      expect(link?.textContent).not.toContain('undefined');
      // The trailing arrow is the kit's icon (ADR 0017), still the link's last part.
      expect(link?.lastElementChild?.matches('tc-icon[name="arrow-right"]')).toBe(true);
    });

    it('cuts long words of the replacing decision with «…»', () => {
      const replaced = decisionEntryFixture({
        supersededBy: [{ id: 9, decidedAt: '2026-12-09T10:00:00.000Z', ownerSaid: 'я'.repeat(200) }],
      });
      expect(testid(render(replaced), 'decision-replaced-by')?.textContent).toContain(`${'я'.repeat(80)}…`);
    });

    it('keeps the date-only link when the replacing decision has no words', () => {
      const replaced = decisionEntryFixture({
        supersededBy: [{ id: 9, decidedAt: '2026-12-09T10:00:00.000Z', ownerSaid: '  ' }],
      });
      expect(testid(render(replaced), 'decision-replaced-by')?.textContent?.trim()).not.toContain(':');
    });

    it('links a replacing entry back to the one it replaces', () => {
      const root = render(REPLACING_DECISION);
      expect(testid(root, 'decision-replaces')?.getAttribute('href')).toContain('focus=5');
      expect(root.querySelector('article')?.classList).not.toContain('entry--replaced');
    });

    it('says a hidden replacement exists without any link, date or id', () => {
      const root = render(REPLACED_HIDDEN_DECISION, { viewer: 'member' });
      expect(testid(root, 'decision-replaced')).not.toBeNull();
      expect(root.querySelector('article')?.classList).toContain('entry--replaced');
      const line = testid(root, 'decision-replaced-hidden');
      expect(line?.textContent).toContain('Заменено более поздним решением владельца');
      expect(line?.querySelector('a')).toBeNull();
      expect(testid(root, 'decision-replaced-by')).toBeNull();
    });
  });
});
