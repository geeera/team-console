import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ColumnStacks, columnCountOf, rowSpanOf } from './column-stacks';

/** jsdom lays nothing out: each item says its height through `data-h`, the grid its tracks through its style. */
@Component({
  imports: [ColumnStacks],
  template: `
    <ul
      tcColumnStacks
      [style.display]="'grid'"
      [style.grid-template-columns]="tracks()"
      [style.column-gap.px]="gap"
    >
      @for (item of items(); track item.id) {
        <li [attr.data-id]="item.id" [attr.data-h]="item.h">{{ item.id }}</li>
      }
    </ul>
  `,
})
class Host {
  readonly tracks = signal('400px 400px');
  readonly gap = 20;
  readonly items = signal([
    { id: 'a', h: 300 },
    { id: 'b', h: 100 },
    { id: 'c', h: 120 },
    { id: 'd', h: 80 },
  ]);
}

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly observed = new Set<Element>();
  constructor(readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(element: Element): void {
    this.observed.add(element);
  }
  unobserve(element: Element): void {
    this.observed.delete(element);
  }
  disconnect(): void {
    this.observed.clear();
  }
  fire(): void {
    this.callback([], this as unknown as ResizeObserver);
  }
}

describe('ColumnStacks', () => {
  const original = globalThis.ResizeObserver;
  let offset: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    FakeResizeObserver.instances = [];
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    // The layout height, never the transformed box: an entering card's scale must not change its span.
    offset = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return Number(this.dataset['h'] ?? 0);
    });
  });

  afterEach(() => {
    globalThis.ResizeObserver = original;
    offset.mockRestore();
  });

  async function render() {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const list = fixture.nativeElement.querySelector('ul') as HTMLElement;
    const item = (id: string) => list.querySelector(`[data-id="${id}"]`) as HTMLElement;
    return { fixture, host: fixture.componentInstance, list, item };
  }

  it('spans each item its height plus the gap, item i in column i mod n', async () => {
    const { list, item } = await render();

    expect(list.style.gridAutoRows).toBe('1px');
    expect(list.style.gridAutoFlow).toBe('row dense');
    expect(list.style.rowGap).toBe('0px');
    expect(['a', 'b', 'c', 'd'].map((id) => item(id).style.gridColumn)).toEqual(['1', '2', '1', '2']);
    expect(item('a').style.gridRowEnd).toBe('span 320');
    expect(item('b').style.gridRowEnd).toBe('span 120');
    // The DOM keeps the list's order: reading and Tab order never change.
    expect([...list.children].map((child) => (child as HTMLElement).dataset['id'])).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });

  it('keeps a card in its column when an earlier one goes away', async () => {
    const { fixture, host, item } = await render();

    host.items.update((items) => items.filter((entry) => entry.id !== 'a'));
    await fixture.whenStable();

    expect(['b', 'c', 'd'].map((id) => item(id).style.gridColumn)).toEqual(['2', '1', '2']);
  });

  it('follows a card that grows (an expanded detail) through the resize observer', async () => {
    const { item } = await render();
    item('b').dataset['h'] = '400';

    FakeResizeObserver.instances[0]?.fire();

    expect(item('b').style.gridRowEnd).toBe('span 420');
  });

  it('leaves a one-column grid as it was', async () => {
    const { fixture, host, list, item } = await render();

    host.tracks.set('400px');
    await fixture.whenStable();

    expect(list.style.gridAutoRows).toBe('');
    expect(list.style.rowGap).toBe('');
    expect(item('a').style.gridColumn).toBe('');
    expect(item('a').style.gridRowEnd).toBe('');
  });

  /*
   * #1549 rework: a browser's computed `grid-template-columns` also lists implicit tracks, so a card the directive
   * put in column 3 while the grid was wider kept a third track after it narrowed, and the count stayed 3. jsdom has
   * no layout: the stand-in below lists one implicit track per placed column past the authored ones, as Chromium does.
   */
  it('counts the explicit tracks only, so a narrowed grid drops the column its cards were placed in', async () => {
    const real = globalThis.getComputedStyle;
    const spy = vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = real(element, pseudo);
      if (!(element instanceof HTMLUListElement)) {
        return style;
      }
      const authored = style.gridTemplateColumns.split(/\s+/).filter(Boolean);
      const placed = [...element.children].map(
        (child) => Number((child as HTMLElement).style.gridColumn) || 0,
      );
      const tracks = [...authored];
      while (tracks.length < Math.max(0, ...placed)) {
        tracks.push('120px');
      }
      return new Proxy(style, {
        get: (target, key) => (key === 'gridTemplateColumns' ? tracks.join(' ') : Reflect.get(target, key)),
      });
    });
    try {
      const { fixture, host, list, item } = await render();
      host.tracks.set('300px 300px 300px');
      await fixture.whenStable();
      expect(['a', 'b', 'c', 'd'].map((id) => item(id).style.gridColumn)).toEqual(['1', '2', '3', '1']);

      host.tracks.set('400px 400px');
      await fixture.whenStable();
      expect(['a', 'b', 'c', 'd'].map((id) => item(id).style.gridColumn)).toEqual(['1', '2', '1', '2']);

      host.tracks.set('400px');
      await fixture.whenStable();
      expect(['a', 'b', 'c', 'd'].map((id) => item(id).style.gridColumn)).toEqual(['', '', '', '']);
      expect(list.style.gridAutoRows).toBe('');
    } finally {
      spy.mockRestore();
    }
  });

  it('spans a card by its layout height, so an entering card’s scale never changes its span', async () => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
      height: 30,
      width: 40,
      top: 0,
      left: 0,
      right: 40,
      bottom: 30,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }));
    try {
      const { item } = await render();
      expect(item('a').style.gridRowEnd).toBe('span 320');
    } finally {
      rect.mockRestore();
    }
  });

  it('does nothing without ResizeObserver: the plain grid stays', async () => {
    globalThis.ResizeObserver = undefined as unknown as typeof ResizeObserver;
    const { list, item } = await render();

    expect(list.style.gridAutoRows).toBe('');
    expect(item('a').style.gridRowEnd).toBe('');
  });
});

describe('column stack arithmetic', () => {
  it('rounds a span up so an item is never cut', () => {
    expect(rowSpanOf(100.4, 20)).toBe(121);
    expect(rowSpanOf(0, 0)).toBe(1);
  });

  it('counts the computed tracks', () => {
    expect(columnCountOf('448px 448px')).toBe(2);
    expect(columnCountOf('448px')).toBe(1);
    expect(columnCountOf('none')).toBe(1);
  });
});
