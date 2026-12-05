import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TEAM_GLYPH_NAMES, TeamGlyph, type TeamGlyphName } from './team-glyph';

@Component({
  imports: [TeamGlyph],
  template: `<tc-team-glyph [name]="name()" [label]="label()" />`,
})
class Host {
  readonly name = signal<TeamGlyphName>('you');
  readonly label = signal('');
}

describe('TeamGlyph', () => {
  it('has the nine stage glyphs', () => {
    expect([...TEAM_GLYPH_NAMES].sort()).toEqual(
      ['developers', 'merge', 'orchestrator', 'pm', 'qa', 'queue', 'review', 'security', 'you'].sort(),
    );
  });

  it.each(TEAM_GLYPH_NAMES)('draws %s as one stroked path that follows currentColor', async (name) => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.name.set(name);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const d = el.querySelector('path')?.getAttribute('d') ?? '';
    expect(d).toMatch(/^M[-\d.]/);
    expect(d).not.toMatch(/NaN|undefined/);
    expect(el.querySelector('[fill]:not([fill="none"]), [stroke]:not([stroke="currentColor"])')).toBeNull();
  });

  it('is decorative unless it is given a label', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const glyph = (fixture.nativeElement as HTMLElement).querySelector('tc-team-glyph') as HTMLElement;
    expect(glyph.getAttribute('aria-hidden')).toBe('true');

    fixture.componentInstance.label.set('QA');
    await fixture.whenStable();
    expect(glyph.getAttribute('aria-hidden')).toBeNull();
    expect(glyph.getAttribute('role')).toBe('img');
    expect(glyph.getAttribute('aria-label')).toBe('QA');
  });
});
