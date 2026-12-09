import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Seal, SealInk, SealTone } from './seal';

@Component({
  imports: [Seal],
  template: `<tc-seal [icon]="icon()" [tone]="tone()" [ink]="ink()" label="Private" />`,
})
class Host {
  readonly icon = signal<'lock' | null>('lock');
  readonly tone = signal<SealTone>('wax');
  readonly ink = signal<SealInk>('success');
}

describe('Seal', () => {
  async function render(tone: SealTone, icon: 'lock' | null = 'lock', ink: SealInk = 'success') {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.tone.set(tone);
    fixture.componentInstance.icon.set(icon);
    fixture.componentInstance.ink.set(ink);
    await fixture.whenStable();
    return (fixture.nativeElement as HTMLElement).querySelector('tc-seal') as HTMLElement;
  }

  it('names itself for assistive tech and as a hover hint', async () => {
    const seal = await render('wax');

    expect(seal.getAttribute('title')).toBe('Private');
    expect(seal.textContent?.trim()).toBe('Private');
    expect(seal.querySelector('.tc-sr-only')).not.toBeNull();
    expect(seal.querySelector('tc-icon')?.getAttribute('aria-hidden')).toBe('true');
    expect(seal.classList.contains('tc-seal--ink')).toBe(false);
  });

  it('stamps the word itself in ink, with no hover hint repeating it', async () => {
    const seal = await render('ink', null);

    expect(seal.classList.contains('tc-seal--ink')).toBe(true);
    expect(seal.querySelector('.tc-seal__word')?.textContent).toBe('Private');
    expect(seal.querySelector('.tc-sr-only')).toBeNull();
    expect(seal.querySelector('tc-icon')).toBeNull();
    expect(seal.hasAttribute('title')).toBe(false);
  });

  it('keeps a glyph beside the inked word when one is given', async () => {
    const seal = await render('ink');

    expect(seal.querySelector('tc-icon')?.getAttribute('aria-hidden')).toBe('true');
    expect(seal.textContent?.trim()).toBe('Private');
  });

  it('inks in the success colour unless told otherwise', async () => {
    const seal = await render('ink', null);

    expect(seal.getAttribute('data-ink')).toBe('success');
  });

  it.each<SealInk>(['warning', 'danger', 'neutral'])('names the %s ink for its colour hook', async (ink) => {
    const seal = await render('ink', null, ink);

    expect(seal.getAttribute('data-ink')).toBe(ink);
  });

  it('carries no ink colour on a wax seal', async () => {
    const seal = await render('wax', 'lock', 'danger');

    expect(seal.hasAttribute('data-ink')).toBe(false);
  });
});
