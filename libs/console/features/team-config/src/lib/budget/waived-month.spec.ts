import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import { WaivedMonth, type WaivedMonthDto } from './waived-month';

const owner: WaivedMonthDto = {
  month: '2026-11',
  spentUsd: 212,
  budgetUsd: 200,
  waivedAt: '2026-11-16T09:00:00.000Z',
};
const member: WaivedMonthDto = { month: '2026-11', waivedAt: '2026-11-16T09:00:00.000Z' };

function mount(
  month: WaivedMonthDto,
  editing: { usd: number | null } | null = null,
): ComponentFixture<WaivedMonth> {
  TestBed.configureTestingModule({ providers: [provideConsoleI18n()] });
  const fixture = TestBed.createComponent(WaivedMonth);
  fixture.componentRef.setInput('month', month);
  fixture.componentRef.setInput('editing', editing);
  fixture.detectChanges();
  return fixture;
}

const endsOf = (fixture: ComponentFixture<WaivedMonth>): HTMLElement =>
  fixture.nativeElement.querySelector('[data-testid="team-waived-ends"]') as HTMLElement;

describe('WaivedMonth live region', () => {
  it('keeps one live region whose text changes between the owner states', () => {
    const fixture = mount(owner);
    const t = TestBed.inject(TranslocoService);
    const region = endsOf(fixture);
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.textContent?.trim()).toBe(t.translate('teamConfig.budget.waivedEnds'));

    fixture.componentRef.setInput('editing', { usd: 300 });
    fixture.detectChanges();
    expect(endsOf(fixture)).toBe(region);
    expect(region.textContent).toContain('300');

    fixture.componentRef.setInput('editing', { usd: null });
    fixture.detectChanges();
    expect(endsOf(fixture)).toBe(region);
    expect(region.textContent?.trim()).toBe(t.translate('teamConfig.budget.waivedEditingNone'));

    fixture.componentRef.setInput('editing', null);
    fixture.detectChanges();
    expect(endsOf(fixture)).toBe(region);
    expect(region.textContent?.trim()).toBe(t.translate('teamConfig.budget.waivedEnds'));
  });

  it('leaves a member an empty region, never the owner-only line', () => {
    const fixture = mount(member);
    const region = endsOf(fixture);
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.textContent?.trim()).toBe('');
    expect(region.classList.contains('waived__ends--empty')).toBe(true);
  });
});
