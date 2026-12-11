import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  decisionEntryFixture,
  IMPORTED_DECISION,
  MARKUP_DECISION,
  PLAIN_DECISION,
} from '@console/entities/decision-log';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { DecisionLogEntryDto } from '@shared/contracts';
import { DecisionEntry } from './decision-entry';

function render(
  entry: DecisionLogEntryDto,
  inputs: { terms?: string[]; member?: boolean } = {},
): HTMLElement {
  TestBed.configureTestingModule({ providers: [provideRouter([]), provideConsoleI18n()] });
  const fixture = TestBed.createComponent(DecisionEntry);
  fixture.componentRef.setInput('entry', entry);
  fixture.componentRef.setInput('terms', inputs.terms ?? []);
  fixture.componentRef.setInput('member', inputs.member ?? false);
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
});
