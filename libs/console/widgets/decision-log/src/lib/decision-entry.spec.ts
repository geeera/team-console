import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  decisionEntryFixture,
  IMPORTED_DECISION,
  MARKUP_DECISION,
  PLAIN_DECISION,
  REPLACED_HIDDEN_DECISION,
  REPLACING_DECISION,
} from '@console/entities/decision-log';
import { provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import type { DecisionLogEntryDto } from '@shared/contracts';
import { DecisionEntry } from './decision-entry';

function render(
  entry: DecisionLogEntryDto,
  inputs: { terms?: string[]; member?: boolean; canMark?: boolean } = {},
): HTMLElement {
  TestBed.configureTestingModule({ providers: [provideRouter([]), provideConsoleI18n()] });
  const fixture = TestBed.createComponent(DecisionEntry);
  fixture.componentRef.setInput('entry', entry);
  fixture.componentRef.setInput('terms', inputs.terms ?? []);
  fixture.componentRef.setInput('member', inputs.member ?? false);
  fixture.componentRef.setInput('canMark', inputs.canMark ?? false);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('DecisionEntry', () => {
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
        testid(render(decisionEntryFixture(), { canMark: true, member: true }), 'supersede-open'),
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
      expect(link?.textContent?.trim()).toMatch(/Заменено решением от .+: «Переходим на <b>R2<\/b>» →$/);
      expect(link?.querySelector('b')).toBeNull();
    });

    it('gives the words their own direction, so right-to-left text reads right', () => {
      const replaced = decisionEntryFixture({
        supersededBy: [{ id: 9, decidedAt: '2026-12-09T10:00:00.000Z', ownerSaid: 'נעבור ל-R2' }],
      });
      const link = testid(render(replaced), 'decision-replaced-by');
      expect(link?.querySelector('[dir="auto"]')?.textContent).toBe('נעבור ל-R2');
      expect(link?.textContent).toContain('«נעבור ל-R2» →');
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
      expect(link?.textContent?.trim()).toMatch(/ →$/);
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
      const root = render(REPLACED_HIDDEN_DECISION, { member: true });
      expect(testid(root, 'decision-replaced')).not.toBeNull();
      expect(root.querySelector('article')?.classList).toContain('entry--replaced');
      const line = testid(root, 'decision-replaced-hidden');
      expect(line?.textContent).toContain('Заменено более поздним решением владельца');
      expect(line?.querySelector('a')).toBeNull();
      expect(testid(root, 'decision-replaced-by')).toBeNull();
    });
  });
});
