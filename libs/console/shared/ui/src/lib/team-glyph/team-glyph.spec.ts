import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  glyphHueOf,
  roleHueOf,
  TEAM_GLYPH_FAMILY,
  TEAM_GLYPH_NAMES,
  TeamGlyph,
  type TeamGlyphName,
} from './team-glyph';

@Component({
  imports: [TeamGlyph],
  template: `<tc-team-glyph [name]="name()" [label]="label()" [hued]="hued()" />`,
})
class Host {
  readonly name = signal<TeamGlyphName>('you');
  readonly label = signal('');
  readonly hued = signal(false);
}

describe('TeamGlyph', () => {
  it('has the nine stage glyphs and the six helper-role glyphs', () => {
    expect([...TEAM_GLYPH_NAMES].sort()).toEqual(
      [
        'developers',
        'merge',
        'orchestrator',
        'pm',
        'qa',
        'queue',
        'review',
        'security',
        'you',
        'architect',
        'ux-designer',
        'ui-designer',
        'devops',
        'analyst',
        'scribe',
      ].sort(),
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

  it('puts every glyph in one of the six hue families', () => {
    expect(Object.keys(TEAM_GLYPH_FAMILY).sort()).toEqual([...TEAM_GLYPH_NAMES].sort());
    expect(new Set(Object.values(TEAM_GLYPH_FAMILY))).toEqual(
      new Set(['intake', 'plan', 'build', 'check', 'guard', 'ship']),
    );
    expect(roleHueOf('guard')).toBe('var(--role-guard)');
  });

  it('gives every glyph its own drawing (#1259)', async () => {
    const fixture = TestBed.createComponent(Host);
    const paths = new Set<string | null | undefined>();
    for (const name of TEAM_GLYPH_NAMES) {
      fixture.componentInstance.name.set(name);
      await fixture.whenStable();
      paths.add((fixture.nativeElement as HTMLElement).querySelector('path')?.getAttribute('d'));
    }
    expect(paths.size).toBe(TEAM_GLYPH_NAMES.length);
  });

  it('maps a glyph to its family hue, and no glyph to none', () => {
    expect(glyphHueOf('developers')).toBe('var(--role-build)');
    expect(glyphHueOf('you')).toBe('var(--role-intake)');
    expect(glyphHueOf('architect')).toBe('var(--role-plan)');
    expect(glyphHueOf('devops')).toBe('var(--role-ship)');
    expect(glyphHueOf(null)).toBeNull();
  });

  it('follows the text colour unless hued, then takes its family hue', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.name.set('security');
    await fixture.whenStable();
    const glyph = (fixture.nativeElement as HTMLElement).querySelector('tc-team-glyph') as HTMLElement;
    expect(glyph.style.color).toBe('');

    fixture.componentInstance.hued.set(true);
    await fixture.whenStable();
    expect(glyph.style.color).toBe('var(--role-guard)');
  });
});
