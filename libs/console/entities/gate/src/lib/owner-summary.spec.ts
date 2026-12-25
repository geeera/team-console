import { ApplicationInitStatus } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { isPullRequestSummaryDto } from './gate.guards';
import { OwnerSummary, ownerSummaryStateOf, type OwnerSummaryState } from './owner-summary';

async function render(
  state: OwnerSummaryState,
): Promise<{ fixture: ComponentFixture<OwnerSummary>; root: HTMLElement }> {
  TestBed.configureTestingModule({ providers: [provideConsoleI18n()] });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(OwnerSummary);
  fixture.componentRef.setInput('state', state);
  await fixture.whenStable();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

const byId = (root: HTMLElement, id: string): HTMLElement | null =>
  root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (root: HTMLElement, id: string): string => byId(root, id)?.textContent?.trim() ?? '';

describe('OwnerSummary (#1556 slice 2)', () => {
  it('shows the author’s text under its heading, labelled as the author’s, in the reader’s direction', async () => {
    const { root } = await render({
      kind: 'text',
      text: 'Доска открывается быстрее.\nДругих изменений нет.',
      truncated: false,
    });
    const section = byId(root, 'owner-summary');
    expect(section?.getAttribute('aria-labelledby')).toBe('tc-owner-summary-title');
    expect(root.querySelector('h2')?.textContent?.trim()).toBe('Что изменится для вас');
    expect(root.querySelector('.tc-kicker')?.textContent?.trim()).toBe('Со слов автора PR');
    const quote = root.querySelector('blockquote');
    expect(quote?.getAttribute('aria-labelledby')).toBe('tc-owner-summary-source');
    const shown = byId(root, 'owner-summary-text');
    expect(shown?.getAttribute('dir')).toBe('auto');
    expect(shown?.textContent).toBe('Доска открывается быстрее.\nДругих изменений нет.');
    expect(byId(root, 'owner-summary-cut')).toBeNull();
  });

  it.each([
    ['a script tag', '<script>window.pwned = true</script><b>bold</b>'],
    ['a javascript: link', '[нажмите](javascript:alert(1))'],
    ['an image', '![i](https://evil.test/pixel.png)'],
    ['a bare URL', 'https://evil.test/phish'],
  ])('keeps %s as text: no element, no link, no image', async (_, raw) => {
    const { root } = await render({ kind: 'text', text: raw, truncated: false });
    const shown = byId(root, 'owner-summary-text');
    expect(shown?.textContent).toBe(raw);
    expect(shown?.children).toHaveLength(0);
    expect(root.querySelector('script, a, img, b')).toBeNull();
    expect((window as unknown as Record<string, unknown>)['pwned']).toBeUndefined();
  });

  it('says a cut text was cut', async () => {
    const { root } = await render({ kind: 'text', text: `${'а'.repeat(999)}…`, truncated: true });
    expect(text(root, 'owner-summary-cut')).toBe('Текст длиннее 1 000 символов, показано начало.');
  });

  it('missing: the spec’s sentence, with no author label', async () => {
    const { root } = await render({ kind: 'missing' });
    expect(text(root, 'owner-summary-missing')).toBe('Автор не описал изменения для вас.');
    expect(root.querySelector('.tc-kicker')).toBeNull();
    expect(byId(root, 'owner-summary-text')).toBeNull();
  });

  it('failed: a sentence of its own, not «missing», and «Повторить», which asks once per press', async () => {
    const { fixture, root } = await render({ kind: 'failed' });
    expect(text(root, 'owner-summary-failed')).toBe(
      'Не удалось прочитать текст автора. На готовность к слиянию это не влияет.',
    );
    expect(byId(root, 'owner-summary-missing')).toBeNull();
    let asked = 0;
    fixture.componentInstance.retry.subscribe(() => (asked += 1));
    byId(root, 'owner-summary-retry')?.click();
    expect(asked).toBe(1);
  });

  it('loading: still bones, words for a screen reader, busy', async () => {
    const { root } = await render({ kind: 'loading' });
    expect(byId(root, 'owner-summary')?.getAttribute('aria-busy')).toBe('true');
    expect(byId(root, 'owner-summary-loading')?.getAttribute('aria-hidden')).toBe('true');
    expect(root.querySelector('.tc-sr-only')?.textContent).toContain('Загружаем текст автора');
  });
});

describe('ownerSummaryStateOf and isPullRequestSummaryDto', () => {
  it('reads a null text as missing and a text as shown', () => {
    expect(ownerSummaryStateOf({ number: 1, text: null, truncated: false })).toEqual({ kind: 'missing' });
    expect(ownerSummaryStateOf({ number: 1, text: 'x', truncated: true })).toEqual({
      kind: 'text',
      text: 'x',
      truncated: true,
    });
  });

  it('accepts the contract’s answer and refuses another shape or an over-long text', () => {
    expect(isPullRequestSummaryDto({ number: 3, text: null, truncated: false })).toBe(true);
    // A newer API may add keys; the read still holds.
    expect(isPullRequestSummaryDto({ number: 3, text: 'x', truncated: false, language: 'ru' })).toBe(true);
    expect(isPullRequestSummaryDto({ number: 3, text: '😀'.repeat(1000), truncated: true })).toBe(true);
    expect(isPullRequestSummaryDto({ number: 3, text: 'a'.repeat(1001), truncated: true })).toBe(false);
    expect(isPullRequestSummaryDto({ number: 3, text: '', truncated: false })).toBe(false);
    expect(isPullRequestSummaryDto({ number: 3, text: null })).toBe(false);
    expect(isPullRequestSummaryDto({ number: 0, text: null, truncated: false })).toBe(false);
  });
});
