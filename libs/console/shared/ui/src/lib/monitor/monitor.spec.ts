import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Monitor } from './monitor';

@Component({
  imports: [Monitor],
  template: `
    <section tc-monitor aria-labelledby="t"><h2 id="t">The team is at work</h2></section>
    <a tc-monitor href="#run">Open</a>
    <div tc-monitor paper="plain"><p>3 waiting</p></div>
  `,
})
class Host {}

describe('Monitor', () => {
  it('keeps the caller’s element and content, and puts the night remap on it', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const section = root.querySelector('section') as HTMLElement;
    const link = root.querySelector('a') as HTMLAnchorElement;

    for (const el of [section, link]) {
      expect(el.classList).toContain('tc-monitor');
      expect(el.classList).toContain('tc-night');
    }
    expect(section.getAttribute('aria-labelledby')).toBe('t');
    expect(section.querySelector('h2')?.textContent).toBe('The team is at work');
    expect(link.getAttribute('href')).toBe('#run');
  });

  it('a plain monitor leaves the night remap to the skin, so Paper Desk draws nothing of it (#1182)', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const plain = (fixture.nativeElement as HTMLElement).querySelector('div') as HTMLElement;

    expect(plain.classList).toContain('tc-monitor');
    expect(plain.classList).toContain('tc-monitor--plain');
    expect(plain.classList).not.toContain('tc-night');
    expect(plain.querySelector('p')?.textContent).toBe('3 waiting');
  });
});
