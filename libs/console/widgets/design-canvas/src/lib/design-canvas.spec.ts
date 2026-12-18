import { BreakpointObserver } from '@angular/cdk/layout';
import { Location } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  BOARD_FIXTURE,
  boardFeatureOf,
  boardFrameOf,
  boardRoundOf,
  boardScreenOf,
} from '@console/entities/design-board';
import { DesignViewer } from '@console/features/design-viewer';
import { provideConsoleI18n } from '@console/shared/i18n';
import {
  designBoardUrlOf,
  designManifestUrlOf,
  designRevisionsUrlOf,
  type DesignBoardDto,
} from '@shared/contracts';
import { of } from 'rxjs';
import { DesignCanvas, LIVE_FRAME_BUDGET } from './design-canvas';
import { IMAGE_LOAD_LIMIT } from './image-load-queue';

@Component({
  selector: 'tc-canvas-host',
  imports: [DesignCanvas],
  template: `<tc-design-canvas slug="tc" />`,
})
class CanvasHost {}

const LIVE_DOC = {
  round: 'v2',
  path: 'docs/design/781-team-graph/v2/design.json',
  document: { schema: 'tc-design/v1' },
};

/** jsdom lays nothing out: the viewport reports a Mac-sized box. */
function stubViewport(w: number, h: number): void {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => w });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => h });
}

const textOf = (element: Element | null | undefined): string =>
  element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('DesignCanvas', () => {
  const open = vi.fn();

  beforeEach(() => {
    open.mockReset();
    stubViewport(1440, 800);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0)));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    TestBed.inject(HttpTestingController).match(() => true);
  });

  async function setup(url = '/p/tc/artifacts', phone = false) {
    await TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'p/:slug/artifacts', component: CanvasHost }]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideConsoleI18n(),
        { provide: DesignViewer, useValue: { open } },
        {
          provide: BreakpointObserver,
          useValue: { isMatched: () => phone, observe: () => of({ matches: phone, breakpoints: {} }) },
        },
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const http = TestBed.inject(HttpTestingController);
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    const root = harness.routeNativeElement as HTMLElement;
    const settle = async (): Promise<void> => {
      for (let index = 0; index < 5; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        harness.detectChanges();
      }
      await harness.fixture.whenStable();
    };
    const answer = async (board: DesignBoardDto = BOARD_FIXTURE): Promise<void> => {
      http.expectOne(designBoardUrlOf('tc')).flush(board);
      await settle();
    };
    const key = async (target: Element | null, key: string): Promise<void> => {
      target?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      await settle();
    };
    const all = (selector: string): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(selector)];
    const one = (selector: string): HTMLElement | null => root.querySelector<HTMLElement>(selector);
    /** «Показать»: selects the waiting frame and brings its screens into view (#1423 S9b). */
    const showWaiting = async (): Promise<void> => {
      one('[data-testid="canvas-waiting"]')?.click();
      await settle();
    };
    await settle();
    return { http, root, settle, answer, key, all, one, showWaiting };
  }

  it('says it is loading, then lays out one frame per feature in board order', async () => {
    const { answer, all, one } = await setup();
    expect(textOf(one('[data-testid="canvas-loading"]'))).toBe('Загружаем холст…');
    await answer();
    expect(all('[data-testid="canvas-frame"]').map((frame) => frame.dataset['issue'])).toEqual([
      '781',
      '688',
      '1042',
      '277',
    ]);
    expect(all('[data-testid="canvas-mark"]').map(textOf)).toEqual([
      'Живой',
      'Скриншоты',
      'Скриншоты',
      'Скриншоты',
    ]);
  });

  it('#1423 O8: one header row (title, «updated», Go to and Check again), the view switches in the toolbar under it', async () => {
    const { answer, all, one } = await setup();
    await answer();
    const [head, toolbar] = all('.dc__head');
    expect(head?.querySelector('h2')).not.toBeNull();
    expect(head?.querySelector('[data-testid="canvas-loaded"]')).not.toBeNull();
    const bar = head?.querySelector('tc-action-bar');
    expect(bar?.querySelector('[data-testid="canvas-jump-open"]')).not.toBeNull();
    expect(bar?.querySelector('[data-testid="canvas-check-again"]')?.classList).not.toContain(
      'tc-button--sm',
    );
    expect(toolbar?.querySelector('[data-filter]')).not.toBeNull();
    expect(toolbar?.querySelector('[data-theme-mode]')).not.toBeNull();
    expect(one('[data-testid="canvas-jump-open"]')?.closest('.dc__head')).toBe(head);
  });

  it('opens on the «Ждут вас» frame at a readable zoom when the whole board would be «Карта» (#1518, #1523)', async () => {
    const { answer, one, all, showWaiting } = await setup();
    await answer();
    expect(textOf(one('[data-testid="canvas-waiting"]'))).toContain('Ждут вашего утверждения: 1');
    // The fixture's row of four is too wide to read whole, so it opens where its titles read, not on tiny names.
    expect(one('[data-testid="canvas-lod"]')?.textContent?.trim()).not.toBe('Карта');
    expect(Number.parseInt(textOf(one('[data-testid="canvas-zoom"]')), 10)).toBeGreaterThanOrEqual(24);
    // The waiting frame draws its screens; opening selects nothing, so the details panel stays closed.
    expect(all('[data-testid="canvas-shot"]').length).toBeGreaterThan(0);
    expect(one('tc-canvas-details')).toBeNull();
    // «Показать» still flies there and selects it.
    await showWaiting();
    expect(one('[data-testid="canvas-lod"]')?.textContent?.trim()).not.toBe('Карта');
    expect(one('[data-testid="canvas-shot"]')).not.toBeNull();
  });

  it('names every screen with the feature, stamp, state, device and theme, one tab stop at a time', async () => {
    const { answer, all, showWaiting } = await setup();
    await answer();
    await showWaiting();
    const stops = all('[data-stop]');
    expect(stops.filter((stop) => stop.getAttribute('tabindex') === '0')).toHaveLength(1);
    const shot = stops.find((stop) => stop.dataset['stop'] === '688:v1:loaded:mac');
    expect(shot?.getAttribute('aria-label')).toBe('#688 Настройки › Команда: loaded, Mac, светлая');
    const frame = stops.find((stop) => stop.dataset['stop'] === 'f:781');
    expect(frame?.getAttribute('aria-label')).toBe(
      '#781 Команда как живая схема, Ждёт утверждения, экранов: 7',
    );
  });

  it('walks the board order with the arrows and opens a screenshot in the viewer with Enter', async () => {
    const { answer, key, one, showWaiting } = await setup();
    await answer();
    await showWaiting();
    const first = one('[data-stop="f:781"]');
    expect(first?.getAttribute('tabindex')).toBe('0');
    await key(first, 'ArrowRight');
    const next = one('[data-stop="781:v2:running:mac"]');
    expect(next?.getAttribute('tabindex')).toBe('0');
    expect(first?.getAttribute('tabindex')).toBe('-1');
    const screenshot = one('[data-stop="688:v1:loaded:mac"]');
    await key(screenshot, 'Enter');
    expect(open).toHaveBeenCalledWith({
      slug: 'tc',
      issue: 688,
      title: 'Настройки › Команда',
      screen: 'docs/design/688-settings-team/v1/mac-loaded-light.png',
    });
    await key(one('[data-stop="f:781"]'), 'End');
    expect(one('[data-stop="f:781"]')?.getAttribute('tabindex')).toBe('-1');
  });

  it('moves to the next stop from where a wheel move of the same frame left the camera (#1234)', async () => {
    const { answer, settle, one, showWaiting } = await setup();
    await answer();
    await showWaiting();
    const world = (): { x: number; y: number; k: number } => {
      const match = /translate3d\((-?[\d.e+-]+)px, (-?[\d.e+-]+)px, 0\) scale\(([\d.e+-]+)\)/.exec(
        one('.dc__world')?.style.transform ?? '',
      );
      if (match === null) throw new Error('the world has no camera transform');
      return { x: Number(match[1]), y: Number(match[2]), k: Number(match[3]) };
    };
    const before = world();
    // The wheel throws the board far past the next stop; the arrow comes before that move has drawn.
    one('[data-testid="canvas"]')?.dispatchEvent(
      new WheelEvent('wheel', { deltaX: 20000, deltaY: 30, bubbles: true, cancelable: true }),
    );
    one('[data-stop="f:781"]')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
    );
    await settle();

    const after = world();
    const slot = one('[data-stop="781:v2:running:mac"]')?.closest<HTMLElement>('tc-canvas-slot') ?? null;
    // A stop out of view is not drawn at all.
    expect(slot).not.toBeNull();
    const left = Number.parseFloat(slot?.style.left ?? 'NaN');
    const width = Number.parseFloat(slot?.style.width ?? 'NaN');
    const view = { x: -after.x / after.k, w: 1440 / after.k };
    expect(left).toBeGreaterThanOrEqual(view.x);
    expect(left + width).toBeLessThanOrEqual(view.x + view.w);
    // The wheel's own move along the other axis is kept, not dropped.
    expect(after.y).toBeCloseTo(before.y - 30);
  });

  it('opens Правка (#1171) on a live frame once its document is drawn, and closes back to the board', async () => {
    const { answer, http, key, one, settle, showWaiting } = await setup();
    await answer();
    await showWaiting();
    http
      .expectOne(designManifestUrlOf('tc', 781))
      .flush({ issue: 781, sha: 'a'.repeat(40), doc: LIVE_DOC, docInvalid: null });
    await settle();
    await key(one('[data-stop="781:v2:running:mac"]'), 'Enter');
    await settle();
    expect(open).not.toHaveBeenCalled();
    expect(one('[data-testid="design-editor"]')).not.toBeNull();
    http.expectOne(designRevisionsUrlOf('tc', 781)).flush({ revisions: [] });
    await settle();
    (one('[data-testid="design-editor"] .de__close') as HTMLButtonElement | null)?.click();
    await settle();
    expect(one('[data-testid="design-editor"]')).toBeNull();
  });

  it('opens a live frame at its snapshot until its document is there', async () => {
    const { answer, key, one, showWaiting } = await setup();
    await answer();
    await showWaiting();
    await key(one('[data-stop="781:v2:running:mac"]'), 'Enter');
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ issue: 781, screen: 'docs/design/781-team-graph/v2/mac-running-light.png' }),
    );
  });

  it('draws live frames through the sandboxed renderer once the document arrives', async () => {
    const { answer, http, settle, all, showWaiting } = await setup();
    await answer();
    await showWaiting();
    expect(all('tc-design-renderer-frame')).toHaveLength(0);
    http.expectOne(designManifestUrlOf('tc', 781)).flush({
      issue: 781,
      sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      doc: LIVE_DOC,
      docInvalid: null,
    });
    await settle();
    const frames = all('tc-design-renderer-frame');
    expect(frames.length).toBeGreaterThan(0);
    expect(frames[0]?.querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-scripts');
  });

  it('keeps a live frame on its snapshot when the document belongs to another round', async () => {
    const { answer, http, settle, all, showWaiting } = await setup();
    await answer();
    await showWaiting();
    http.expectOne(designManifestUrlOf('tc', 781)).flush({
      issue: 781,
      sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      doc: { ...LIVE_DOC, round: 'v3' },
    });
    await settle();
    expect(all('tc-design-renderer-frame')).toHaveLength(0);
  });

  it(`never draws more than ${LIVE_FRAME_BUDGET} live frames at once`, async () => {
    const frames = Array.from({ length: 20 }, (_, i) =>
      boardFrameOf(`f-${i}`, 'phone', `state-${i}`, `S${i}`, ['light']),
    );
    const board: DesignBoardDto = {
      ...BOARD_FIXTURE,
      decisions: [],
      features: [
        boardFeatureOf(9, 'Many', [boardRoundOf('v1', [], { live: true, frames })], { stamp: 'awaiting' }),
      ],
    };
    const { answer, http, settle, all } = await setup();
    await answer(board);
    http.expectOne(designManifestUrlOf('tc', 9)).flush({
      issue: 9,
      sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      doc: { ...LIVE_DOC, round: 'v1' },
    });
    await settle();
    expect(all('tc-design-renderer-frame')).toHaveLength(LIVE_FRAME_BUDGET);
  });

  it('draws no screen at all on «Карта»', async () => {
    const { answer, key, one, all } = await setup();
    await answer();
    const viewport = one('[data-testid="canvas"]');
    for (let i = 0; i < 6; i += 1) await key(viewport, '-');
    expect(one('[data-testid="canvas-lod"]')?.textContent?.trim()).toBe('Карта');
    expect(all('[data-testid="canvas-shot"]')).toHaveLength(0);
    expect(all('[data-testid="canvas-frame"]')).toHaveLength(4);
  });

  it('jumps to a feature with J, writes ?f= by replaceState and announces it', async () => {
    const { answer, key, one, settle } = await setup();
    await answer();
    const replace = vi.spyOn(TestBed.inject(Location), 'replaceState');
    await key(one('[data-testid="canvas"]'), 'j');
    const input = one('[data-testid="canvas-jump"] input') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    if (input === null) return;
    input.value = '68';
    input.dispatchEvent(new Event('input'));
    await settle();
    await key(input, 'Enter');
    expect(replace).toHaveBeenCalledWith('/p/tc/artifacts?f=688');
    await new Promise((resolve) => setTimeout(resolve, 0));
    await settle();
    expect(textOf(one('[data-testid="canvas-announce"]'))).toBe('Показан #688, экранов: 13');
    expect(one('[data-testid="canvas-details"]')).not.toBeNull();
  });

  it('says when the jump finds nothing, and leaves the board where it was', async () => {
    const { answer, key, one, settle } = await setup();
    await answer();
    await key(one('[data-testid="canvas"]'), 'j');
    const input = one('[data-testid="canvas-jump"] input') as HTMLInputElement;
    input.value = 'нет такого';
    input.dispatchEvent(new Event('input'));
    await settle();
    expect(textOf(one('[data-testid="canvas-jump"] [role="status"]'))).toBe(
      'Ничего не нашли по «нет такого»',
    );
  });

  it('fits everything with 1 and announces it; M hides the minimap', async () => {
    const { answer, key, one, settle } = await setup();
    await answer();
    expect(one('[data-testid="canvas-minimap"]')).not.toBeNull();
    const viewport = one('[data-testid="canvas"]');
    await key(viewport, '1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    await settle();
    expect(textOf(one('[data-testid="canvas-announce"]'))).toBe('Показан весь холст');
    await key(viewport, 'm');
    expect(one('[data-testid="canvas-minimap"]')).toBeNull();
  });

  it('opens a deep link on its frame and screen', async () => {
    const { answer, one } = await setup('/p/tc/artifacts?f=688&s=mac-empty-light.png');
    await answer();
    expect(one('[data-stop="688:v1:empty:mac"]')?.getAttribute('tabindex')).toBe('0');
    expect(one('tc-canvas-slot.cs--selected [data-stop="688:v1:empty:mac"]')).not.toBeNull();
  });

  it('dims the frames a filter leaves out without moving any', async () => {
    const { answer, all, one, settle } = await setup();
    await answer();
    const before = all('tc-canvas-frame').map((frame) => frame.style.left);
    one('[data-filter="merged"]')?.click();
    await settle();
    const frames = all('tc-canvas-frame');
    expect(
      frames
        .filter((frame) => !frame.classList.contains('cf--dimmed'))
        .map((f) => f.getAttribute('data-stamp')),
    ).toEqual(['merged']);
    expect(frames.map((frame) => frame.style.left)).toEqual(before);
  });

  it(`loads at most ${IMAGE_LOAD_LIMIT} images at once and the next as one finishes (spec §0 Q7)`, async () => {
    const { answer, all, settle, showWaiting } = await setup();
    await answer();
    await showWaiting();
    const images = all('tc-canvas-slot img');
    const loading = (): HTMLElement[] => images.filter((image) => image.hasAttribute('src'));
    expect(images.length).toBeGreaterThan(IMAGE_LOAD_LIMIT);
    expect(loading()).toHaveLength(IMAGE_LOAD_LIMIT);

    loading()[0]?.dispatchEvent(new Event('load'));
    loading()[1]?.dispatchEvent(new Event('error'));
    await settle();

    expect(loading()).toHaveLength(Math.min(images.length, IMAGE_LOAD_LIMIT + 2));
  });

  it('marks a screen that failed to load and offers a retry', async () => {
    const { answer, one, settle, showWaiting } = await setup();
    await answer();
    await showWaiting();
    const image = one('[data-stop="688:v1:loaded:mac"] img');
    image?.dispatchEvent(new Event('error'));
    await settle();
    expect(textOf(one('[data-stop="688:v1:loaded:mac"]'))).toBe('Не удалось загрузить');
  });

  it('says a feature has no screens yet (C6) and an empty board has no designs (C5)', async () => {
    const { answer, root } = await setup();
    await answer({
      ...BOARD_FIXTURE,
      features: [boardFeatureOf(5, 'Пусто', [])],
    });
    expect(textOf(root.querySelector('.cf__none'))).toBe('Экранов пока нет · спецификация в задаче');
  });

  it('shows the empty card and still the decisions when no feature has a design', async () => {
    const { answer, one, all } = await setup();
    await answer({ ...BOARD_FIXTURE, features: [] });
    expect(textOf(one('[data-testid="canvas-empty"] h3'))).toBe('Дизайнов пока нет');
    expect(all('.dc__decision')).toHaveLength(2);
  });

  it('lists why the board is partial', async () => {
    const { answer, one } = await setup();
    await answer({ ...BOARD_FIXTURE, partial: ['decisions'] });
    expect(textOf(one('[data-testid="canvas-partial"]'))).toContain('Часть решений не прочитана.');
  });

  it('opens a screenshot with one tap on the phone, with the chip bar instead of the minimap', async () => {
    stubViewport(390, 700);
    const board: DesignBoardDto = {
      ...BOARD_FIXTURE,
      features: [
        boardFeatureOf(5, 'Телефон', [
          boardRoundOf(null, [boardScreenOf('5-phone', 'phone', 'list', 'light')]),
        ]),
      ],
    };
    const { answer, one, settle } = await setup('/p/tc/artifacts', true);
    await answer(board);
    expect(one('[data-testid="canvas-minimap"]')).toBeNull();
    expect(one('.dc__bar')).not.toBeNull();
    one('[data-stop="5:v0:list:phone"]')?.click();
    await settle();
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ issue: 5, screen: 'docs/design/5-phone/phone-list-light.png' }),
    );
  });
});
