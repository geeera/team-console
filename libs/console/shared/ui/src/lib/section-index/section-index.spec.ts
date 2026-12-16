import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SectionIndex, type SectionIndexItem } from './section-index';

type ObserverCallback = (
  entries: readonly Pick<IntersectionObserverEntry, 'isIntersecting' | 'target'>[],
) => void;

/** jsdom has no IntersectionObserver: a stand-in the spec drives by hand. */
class FakeObserver {
  static last: FakeObserver | null = null;
  readonly observed: Element[] = [];
  constructor(readonly callback: ObserverCallback) {
    FakeObserver.last = this;
  }
  observe(target: Element): void {
    this.observed.push(target);
  }
  disconnect(): void {
    this.observed.length = 0;
  }
  report(id: string, isIntersecting: boolean): void {
    const target = document.getElementById(id);
    if (target === null) {
      throw new Error(`no #${id}`);
    }
    this.callback([{ target, isIntersecting }]);
  }
}

@Component({
  imports: [SectionIndex],
  template: `
    <tc-section-index label="Sections" [items]="items()" (picked)="picked.set($event)" />
    <section id="one">One</section>
    <section id="two">
      Two
      <div id="two-inner">Inner</div>
    </section>
  `,
})
class Host {
  readonly items = signal<readonly SectionIndexItem[]>([
    { id: 'one', title: 'One', summary: 'first value' },
    { id: 'two', title: 'Two' },
    { id: 'two-inner', title: 'Inner' },
  ]);
  readonly picked = signal<string | null>(null);
}

describe('SectionIndex', () => {
  async function render() {
    const fixture = TestBed.createComponent(Host);
    document.body.appendChild(fixture.nativeElement);
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const link = (id: string) =>
      root.querySelector(`[data-testid="section-index-${id}"]`) as HTMLAnchorElement;
    return { fixture, root, link };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    FakeObserver.last = null;
  });

  it('lists each section as a link to its id with its value under it, inside a named navigation', async () => {
    const { root, link } = await render();
    expect(root.querySelector('nav')?.getAttribute('aria-label')).toBe('Sections');
    expect(link('one').getAttribute('href')).toBe('#one');
    expect(link('one').textContent?.trim()).toBe('One');
    expect(root.querySelectorAll('.tc-section-index__summary')).toHaveLength(1);
    expect(root.querySelector('.tc-section-index__summary')?.textContent?.trim()).toBe('first value');
  });

  it('answers a pick with the id instead of following the link, and marks that section current', async () => {
    const { fixture, link } = await render();
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link('two').dispatchEvent(click);
    fixture.detectChanges();
    expect(click.defaultPrevented).toBe(true);
    expect(fixture.componentInstance.picked()).toBe('two');
    expect(link('two').getAttribute('aria-current')).toBe('location');
    expect(link('one').hasAttribute('aria-current')).toBe(false);
  });

  it('marks the last section in the reading band as current, an inner one over its outer one', async () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    const { fixture, link } = await render();
    const observer = FakeObserver.last;
    expect(observer?.observed.map((element) => element.id)).toEqual(['one', 'two', 'two-inner']);

    observer?.report('one', true);
    fixture.detectChanges();
    expect(link('one').getAttribute('aria-current')).toBe('location');

    observer?.report('two', true);
    observer?.report('two-inner', true);
    fixture.detectChanges();
    expect(link('two-inner').getAttribute('aria-current')).toBe('location');

    observer?.report('two-inner', false);
    fixture.detectChanges();
    expect(link('two').getAttribute('aria-current')).toBe('location');
    expect(link('one').hasAttribute('aria-current')).toBe(false);
  });

  it('keeps the last mark while no section is in the band', async () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    const { fixture, link } = await render();
    FakeObserver.last?.report('two', true);
    FakeObserver.last?.report('two', false);
    fixture.detectChanges();
    expect(link('two').getAttribute('aria-current')).toBe('location');
  });
});
