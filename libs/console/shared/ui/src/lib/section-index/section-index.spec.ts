import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { readingSectionOf } from './reading-section';
import { SectionIndex, type SectionIndexItem } from './section-index';

describe('readingSectionOf', () => {
  const LINE = 28;

  it('reads the first section while none has passed the line (the top of the page)', () => {
    expect(readingSectionOf([120, 600, 1400], LINE, false)).toBe(0);
  });

  it('reads the last section whose top has passed the line, not one merely in view below it', () => {
    expect(readingSectionOf([-900, -40, 20, 300], LINE, false)).toBe(2);
    expect(readingSectionOf([-900, -40, 200, 300], LINE, false)).toBe(1);
  });

  it('reads the short last section once the page is scrolled to its end, though its top never reaches the line', () => {
    expect(readingSectionOf([-900, -40, 495], LINE, false)).toBe(1);
    expect(readingSectionOf([-900, -40, 495], LINE, true)).toBe(2);
  });

  it('skips a section not on the page and answers -1 when none is', () => {
    expect(readingSectionOf([-900, 495, null], LINE, true)).toBe(1);
    expect(readingSectionOf([null, -40, 495], LINE, false)).toBe(1);
    expect(readingSectionOf([null, null], LINE, false)).toBe(-1);
  });
});

@Component({
  imports: [SectionIndex],
  template: `
    <div data-testid="scroller" style="overflow-y: auto">
      <tc-section-index label="Sections" [items]="items()" (picked)="picked.set($event)" />
      <section id="one">One</section>
      <section id="two">Two</section>
      <section id="three">Three</section>
    </div>
  `,
})
class Host {
  readonly items = signal<readonly SectionIndexItem[]>([
    { id: 'one', title: 'One', summary: 'first value' },
    { id: 'two', title: 'Two' },
    { id: 'three', title: 'Three' },
  ]);
  readonly picked = signal<string | null>(null);
}

@Component({
  imports: [SectionIndex],
  template: `
    <div>
      <tc-section-index label="Sections" [items]="items" />
      <section id="doc-one">One</section>
      <section id="doc-two">Two</section>
    </div>
  `,
})
class DocumentHost {
  readonly items: readonly SectionIndexItem[] = [
    { id: 'doc-one', title: 'One' },
    { id: 'doc-two', title: 'Two' },
  ];
}

describe('SectionIndex', () => {
  // jsdom has no token sheet, so `--jump-margin` reads 0 and the reading line is the scroller's top plus the slack.
  /** jsdom lays nothing out: each section's top and the scroller's metrics are set by hand. */
  function layOut(
    root: HTMLElement,
    tops: readonly number[],
    scroll: { top: number; atEnd?: boolean },
  ): void {
    ['one', 'two', 'three'].forEach((id, at) => {
      const section = root.querySelector(`#${id}`) as HTMLElement;
      section.getBoundingClientRect = () => ({ top: tops[at] ?? 0 }) as DOMRect;
    });
    const scroller = root.querySelector('[data-testid="scroller"]') as HTMLElement;
    scroller.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: scroll.top });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 900 });
    Object.defineProperty(scroller, 'scrollHeight', {
      configurable: true,
      value: scroll.atEnd === true ? scroll.top + 900 : scroll.top + 3000,
    });
  }

  async function render(tops: readonly number[] = [100, 900, 1800]) {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    const fixture = TestBed.createComponent(Host);
    document.body.appendChild(fixture.nativeElement);
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    layOut(root, tops, { top: 0 });
    await fixture.whenStable();
    fixture.detectChanges();
    const link = (id: string) =>
      root.querySelector(`[data-testid="section-index-${id}"]`) as HTMLAnchorElement;
    const scroller = root.querySelector('[data-testid="scroller"]') as HTMLElement;
    const scrollTo = (next: readonly number[], scroll: { top: number; atEnd?: boolean }): void => {
      layOut(root, next, scroll);
      scroller.dispatchEvent(new Event('scroll'));
      for (const frame of frames.splice(0)) {
        frame(0);
      }
      fixture.detectChanges();
    };
    const current = (): string | null =>
      root.querySelector('[aria-current="location"]')?.getAttribute('data-testid') ?? null;
    return { fixture, root, link, scroller, scrollTo, current };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('follows the document’s own scroll when no ancestor scrolls (the shell on a wide screen)', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    const fixture = TestBed.createComponent(DocumentHost);
    document.body.appendChild(fixture.nativeElement);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    (root.querySelector('#doc-one') as HTMLElement).getBoundingClientRect = () => ({ top: -400 }) as DOMRect;
    (root.querySelector('#doc-two') as HTMLElement).getBoundingClientRect = () => ({ top: 5 }) as DOMRect;
    window.dispatchEvent(new Event('scroll'));
    for (const frame of frames.splice(0)) {
      frame(0);
    }
    fixture.detectChanges();
    expect(root.querySelector('[aria-current="location"]')?.textContent?.trim()).toBe('Two');
    fixture.destroy();
  });

  it('lists each section as a link to its id with its value under it, inside a named navigation', async () => {
    const { root, link } = await render();
    expect(root.querySelector('nav')?.getAttribute('aria-label')).toBe('Sections');
    expect(link('one').getAttribute('href')).toBe('#one');
    expect(link('one').textContent?.trim()).toBe('One');
    expect(root.querySelectorAll('.tc-section-index__summary')).toHaveLength(1);
    expect(root.querySelector('.tc-section-index__summary')?.textContent?.trim()).toBe('first value');
  });

  it('marks the first section at the top of the page', async () => {
    const { scrollTo, current } = await render();
    scrollTo([-700, 5, 900], { top: 800 });
    scrollTo([100, 900, 1800], { top: 0 });
    expect(current()).toBe('section-index-one');
  });

  it('marks a middle section once its top passes the reading line, and only one entry', async () => {
    const { root, scrollTo, current } = await render();
    scrollTo([-700, 5, 900], { top: 800 });
    expect(current()).toBe('section-index-two');
    expect(root.querySelectorAll('[aria-current]')).toHaveLength(1);
  });

  it('marks the short last section at the bottom of the page, though its top never reaches the line', async () => {
    const { scrollTo, current } = await render();
    scrollTo([-1500, -700, 495], { top: 1100 });
    expect(current()).toBe('section-index-two');
    scrollTo([-1500, -700, 495], { top: 1100, atEnd: true });
    expect(current()).toBe('section-index-three');
  });

  it('holds a pick through the scroll its jump causes, and follows the owner’s own scroll after it', async () => {
    const { fixture, link, scroller, scrollTo, current } = await render();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link('two').dispatchEvent(click);
    fixture.detectChanges();
    expect(click.defaultPrevented).toBe(true);
    expect(fixture.componentInstance.picked()).toBe('two');
    expect(current()).toBe('section-index-two');

    // The jump lands where the bottom rule alone would name the last section.
    scrollTo([-1500, 20, 495], { top: 1100, atEnd: true });
    expect(current()).toBe('section-index-two');
    scroller.dispatchEvent(new Event('scrollend'));

    scrollTo([-1500, -700, 495], { top: 1100, atEnd: true });
    expect(current()).toBe('section-index-three');
  });

  it('lets a pick go after a quiet window when no scrollend comes', async () => {
    const { fixture, link, scrollTo, current } = await render();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    link('three').click();
    fixture.detectChanges();
    scrollTo([-700, 5, 900], { top: 800 });
    expect(current()).toBe('section-index-three');
    vi.advanceTimersByTime(250);
    scrollTo([-700, 5, 900], { top: 800 });
    expect(current()).toBe('section-index-two');
  });
});
