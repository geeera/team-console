import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { GateCard } from './gate-card';
import { GATE_HEAD, gateFixture, verdictFixture } from './gate.fixture';
import { VerdictList } from './verdict-list';

async function setup(): Promise<void> {
  TestBed.configureTestingModule({ providers: [provideConsoleI18n()] });
  await TestBed.inject(ApplicationInitStatus).donePromise;
}

describe('GateCard', () => {
  async function render(inputs: Record<string, unknown>): Promise<HTMLElement> {
    await setup();
    const fixture = TestBed.createComponent(GateCard);
    for (const [name, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(name, value);
    }
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  const text = (root: HTMLElement, id: string): string =>
    root.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? '';

  it('says the outcome, that GitHub decides and how the shadow compare came out', async () => {
    const root = await render({
      gate: gateFixture(),
      shadow: { agree: false, keys: ['verdicts'], at: '2026-12-02T10:00:00.000Z' },
    });
    expect(text(root, 'gate-outcome')).toBe('Не пройден');
    expect(text(root, 'gate-source')).toContain('гейт GitHub');
    expect(text(root, 'gate-shadow')).toContain('разошлись (verdicts)');
    expect(text(root, 'gate-missing')).toContain('SECURITY');
  });

  it('shows no shadow line once the console decides, and never a pass for an unjudged gate', async () => {
    const root = await render({ gate: gateFixture({ passed: true, why: null, gate_source: 'console' }) });
    expect(root.querySelector('[data-testid="gate-shadow"]')).toBeNull();
    expect(text(root, 'gate-outcome')).toBe('Не оценён');
    expect(root.querySelector('[data-testid="gate-unjudged"]')).not.toBeNull();
  });

  it('shows a GitHub-tracker judgement without the shadow lines (#1556)', async () => {
    const root = await render({ gate: gateFixture({ source: 'github' }) });
    expect(text(root, 'gate-outcome')).toBe('Не пройден');
    expect(root.querySelector('[data-testid="gate-source"]')).toBeNull();
    expect(root.querySelector('[data-testid="gate-shadow"]')).toBeNull();
  });

  it('leads each requirement row with its role’s stage glyph, drawn only under «Пульт»', async () => {
    const root = await render({ gate: gateFixture() });
    const glyphs = [...root.querySelectorAll('[data-testid="gate-requirements"] tc-team-glyph')];
    expect(glyphs.map((glyph) => glyph.querySelector('path')?.getAttribute('d') !== null)).toHaveLength(3);
    for (const glyph of glyphs) {
      expect(glyph.classList.contains('tc-pult-only')).toBe(true);
      expect(glyph.getAttribute('aria-hidden')).toBe('true');
      expect((glyph as HTMLElement).style.color).toMatch(/^var\(--role-(check|guard)\)$/);
    }
  });

  it('interpolates the gate’s reasons, never as markup', async () => {
    const root = await render({ gate: gateFixture({ missing: ['<img src=x onerror=alert(1)>'] }) });
    expect(root.querySelector('img')).toBeNull();
    expect(text(root, 'gate-missing')).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('VerdictList', () => {
  async function render(verdicts: unknown[]): Promise<HTMLElement> {
    await setup();
    const fixture = TestBed.createComponent(VerdictList);
    fixture.componentRef.setInput('verdicts', verdicts);
    fixture.componentRef.setInput('headSha', GATE_HEAD);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it('renders the reviewer’s text as text, marks an older head and names the roles without a verdict', async () => {
    const root = await render([
      verdictFixture({ body: '**bold** <script>alert(1)</script>' }),
      verdictFixture({ id: 'r1', role: 'reviewer', verdict: 'changes-requested', headSha: 'd'.repeat(40) }),
    ]);
    const bodies = [...root.querySelectorAll('[data-testid="verdict-body"]')];
    expect(bodies[0]?.textContent).toBe('**bold** <script>alert(1)</script>');
    expect(root.querySelector('script, strong')).toBeNull();
    const rows = [...root.querySelectorAll('[data-testid="verdict-row"]')].map(
      (row) => row.textContent ?? '',
    );
    expect(rows[0]).toContain('текущий head');
    expect(rows[1]).toContain('Нужны изменения');
    expect(rows[1]).toContain('старый head');
    expect(root.querySelector('[data-testid="verdict-missing"]')?.textContent).toContain('SECURITY');
  });

  it('stamps an approval in ink under «Пульт» and keeps the chip for Paper Desk', async () => {
    const root = await render([
      verdictFixture(),
      verdictFixture({ id: 'r1', role: 'reviewer', verdict: 'changes-requested' }),
    ]);
    const [approved, changes] = [...root.querySelectorAll('[data-testid="verdict-row"]')];
    const seal = approved?.querySelector('[data-testid="verdict-seal"]');
    expect(seal?.textContent?.trim()).toBe('Одобрено');
    expect(seal?.classList.contains('tc-seal--ink')).toBe(true);
    expect(seal?.classList.contains('tc-pult-only')).toBe(true);
    expect(
      approved?.querySelector('[data-testid="verdict-value"]')?.classList.contains('tc-paper-only'),
    ).toBe(true);
    expect(changes?.querySelector('[data-testid="verdict-seal"]')).toBeNull();
    expect(changes?.querySelector('[data-testid="verdict-value"]')?.classList.contains('tc-paper-only')).toBe(
      false,
    );
  });

  it('gives every role row, with a verdict or without, its stage glyph', async () => {
    const root = await render([verdictFixture()]);
    const hues = [...root.querySelectorAll('tc-team-glyph.tc-pult-only')].map(
      (glyph) => (glyph as HTMLElement).style.color,
    );
    expect(hues).toEqual(['var(--role-check)', 'var(--role-check)', 'var(--role-guard)']);
  });

  it('keeps earlier verdicts behind a toggle', async () => {
    await setup();
    const fixture = TestBed.createComponent(VerdictList);
    fixture.componentRef.setInput('verdicts', [verdictFixture({ id: 'q2' }), verdictFixture({ id: 'q1' })]);
    fixture.componentRef.setInput('headSha', GATE_HEAD);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelectorAll('[data-testid="verdict-row"]')).toHaveLength(1);
    const toggle = root.querySelector<HTMLButtonElement>('[data-testid="verdicts-earlier-toggle"]');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    toggle?.click();
    await fixture.whenStable();
    expect(root.querySelectorAll('[data-testid="verdict-row"]')).toHaveLength(2);
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
  });

  it('says there is no verdict yet', async () => {
    const root = await render([]);
    expect(root.querySelector('[data-testid="verdicts-empty"]')?.textContent).toContain('Вердиктов пока нет');
  });
});
