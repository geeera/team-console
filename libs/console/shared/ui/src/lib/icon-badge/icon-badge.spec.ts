import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { IconBadge, type IconBadgeSize, type IconBadgeTone } from './icon-badge';

@Component({
  imports: [IconBadge],
  template: `<tc-icon-badge icon="lock" [tone]="tone()" [size]="size()" [label]="label()" />`,
})
class Host {
  readonly tone = signal<IconBadgeTone>('neutral');
  readonly size = signal<IconBadgeSize>('md');
  readonly label = signal<string | null>(null);
}

async function render(): Promise<{ host: Host; badge: HTMLElement; settle: () => Promise<void> }> {
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();
  const badge = (fixture.nativeElement as HTMLElement).querySelector('tc-icon-badge') as HTMLElement;
  return { host: fixture.componentInstance, badge, settle: () => fixture.whenStable() };
}

describe('IconBadge', () => {
  it('is decoration without a label: hidden from assistive tech, no hint', async () => {
    const { badge } = await render();
    expect(badge.classList).toContain('tc-icon-badge');
    expect(badge.getAttribute('aria-hidden')).toBe('true');
    expect(badge.hasAttribute('title')).toBe(false);
    expect(badge.querySelector('.tc-sr-only')).toBeNull();
    expect(badge.querySelector('tc-icon')).not.toBeNull();
  });

  it('reads its label with the line and shows it as the hover hint', async () => {
    const { host, badge, settle } = await render();
    host.label.set('Private');
    await settle();
    expect(badge.hasAttribute('aria-hidden')).toBe(false);
    expect(badge.getAttribute('title')).toBe('Private');
    expect(badge.querySelector('.tc-sr-only')?.textContent).toBe('Private');
  });

  it('takes one tone class at a time, and none for neutral', async () => {
    const { host, badge, settle } = await render();
    expect([...badge.classList].filter((name) => name.startsWith('tc-icon-badge--'))).toEqual([]);
    host.tone.set('warning');
    await settle();
    expect([...badge.classList].filter((name) => name.startsWith('tc-icon-badge--'))).toEqual([
      'tc-icon-badge--warning',
    ]);
  });

  it('marks the small size that sits in a line of text', async () => {
    const { host, badge, settle } = await render();
    host.size.set('sm');
    await settle();
    expect(badge.classList).toContain('tc-icon-badge--sm');
  });
});
