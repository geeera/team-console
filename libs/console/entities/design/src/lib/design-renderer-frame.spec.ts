import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { DesignNodeBox, DesignRenderMode, DesignTheme } from '@shared/contracts';
import {
  DesignRendererFrame,
  type DesignRenderFailureEvent,
  type DesignTextEdit,
} from './design-renderer-frame';

const DOC = {
  schema: 'tc-design/v1',
  frames: [{ id: 'f-phone', name: 'Телефон', device: 'phone', root: { id: 'n1', children: [{ id: 'n2' }] } }],
};

@Component({
  imports: [DesignRendererFrame],
  template: `<tc-design-renderer-frame
    [doc]="doc()"
    frameId="f-phone"
    [size]="{ w: 375, h: 812 }"
    [theme]="theme()"
    [mode]="mode()"
    title="Телефон"
    (boxes)="boxes.push($event)"
    (failed)="failures.push($event)"
    (selected)="selections.push($event)"
    (hovered)="hovers.push($event)"
    (textEdited)="edits.push($event)"
  />`,
})
class Host {
  readonly doc = signal<unknown>(DOC);
  readonly theme = signal<DesignTheme>('dark');
  readonly mode = signal<DesignRenderMode>('edit');
  readonly boxes: (readonly DesignNodeBox[])[] = [];
  readonly failures: DesignRenderFailureEvent[] = [];
  readonly selections: string[] = [];
  readonly hovers: (string | null)[] = [];
  readonly edits: DesignTextEdit[] = [];
}

describe('DesignRendererFrame (#780 S3)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs each kind of dropped message from its own frame once, by name and never its data', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { fromFrame } = await render();

    fromFrame({ kind: 'tc-design:ready', v: 1, secret: 'tc-secret-data' });
    fromFrame({ kind: 'tc-design:ready', v: 1, secret: 'tc-secret-data' });
    fromFrame({ kind: 'tc-design:ready', v: 1 }, 'http://localhost');
    fromFrame({ kind: 'tc-design:ready', v: 1 }, 'http://localhost');
    window.dispatchEvent(
      new MessageEvent('message', { data: { other: true }, origin: 'null', source: window }),
    );

    expect(warn.mock.calls).toEqual([
      ['design renderer: dropped a message (renderer-message-invalid)'],
      ['design renderer: dropped a message (renderer-origin)'],
    ]);
  });

  async function render() {
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [provideConsoleI18n()],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const iframe = (fixture.nativeElement as HTMLElement).querySelector('iframe');
    if (iframe?.contentWindow === null || iframe === null) throw new Error('no frame window');
    const frameWindow = iframe.contentWindow;
    const sent = vi.spyOn(frameWindow, 'postMessage').mockImplementation(() => undefined);
    const fromFrame = (
      data: unknown,
      origin = 'null',
      source: MessageEventSource | null = frameWindow,
    ): void => {
      window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
    };
    return { fixture, host: fixture.componentInstance, iframe, sent, fromFrame };
  }

  it('frames only the renderer path, sandboxed to scripts alone, with nothing delegated and no referrer', async () => {
    const { iframe } = await render();

    expect(iframe.getAttribute('src')).toBe('/design-renderer/');
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.getAttribute('allow')).toBe('');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(iframe.getAttribute('aria-hidden')).toBe('true');
    expect(iframe.style.width).toBe('375px');
    expect(iframe.style.height).toBe('812px');
  });

  it('sends the render once the renderer is ready, addressed to the frame window', async () => {
    const { sent, fromFrame } = await render();
    expect(sent).not.toHaveBeenCalled();

    fromFrame({ kind: 'tc-design:ready', v: 1 });

    expect(sent).toHaveBeenCalledWith(
      {
        kind: 'tc-design:render',
        v: 1,
        seq: 1,
        doc: DOC,
        frameId: 'f-phone',
        theme: 'dark',
        motion: 'reduce',
        lang: 'ru',
        mode: 'edit',
      },
      '*',
    );
  });

  it('switches the theme with a theme message, and renders again on a new document', async () => {
    const { fixture, host, sent, fromFrame } = await render();
    fromFrame({ kind: 'tc-design:ready', v: 1 });
    sent.mockClear();

    host.theme.set('light');
    await fixture.whenStable();
    expect(sent).toHaveBeenCalledWith({ kind: 'tc-design:theme', v: 1, theme: 'light' }, '*');

    host.doc.set({ ...DOC });
    await fixture.whenStable();
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'tc-design:render', seq: 2 }), '*');
  });

  it('takes boxes of the current render only', async () => {
    const { fixture, host, fromFrame } = await render();
    fromFrame({ kind: 'tc-design:ready', v: 1 });
    host.doc.set({ ...DOC });
    await fixture.whenStable();
    const box = { id: 'n2', x: 0, y: 0, w: 375, h: 40 };

    fromFrame({ kind: 'tc-design:rendered', v: 1, seq: 1, boxes: [box] });
    fromFrame({ kind: 'tc-design:rendered', v: 1, seq: 2, boxes: [box] });

    expect(host.boxes).toEqual([[box]]);
  });

  it.each([
    ['another window', 'null', 'window'],
    ['the frame at a real origin', 'http://localhost', 'frame'],
  ] as const)('ignores a message from %s', async (_case, origin, from) => {
    const { host, sent, fromFrame } = await render();

    fromFrame({ kind: 'tc-design:ready', v: 1 }, origin, from === 'window' ? window : undefined);

    expect(sent).not.toHaveBeenCalled();
    expect(host.boxes).toEqual([]);
  });

  it('drops answers about ids the frame does not have', async () => {
    const { host, fromFrame } = await render();
    fromFrame({ kind: 'tc-design:ready', v: 1 });

    fromFrame({ kind: 'tc-design:rendered', v: 1, seq: 1, boxes: [{ id: 'n9', x: 0, y: 0, w: 1, h: 1 }] });
    fromFrame({ kind: 'tc-design:select', v: 1, id: 'n9' });

    expect(host.boxes).toEqual([]);
    expect(host.selections).toEqual([]);
  });

  it('passes on selection, hover and text edits in edit mode, and none in view mode', async () => {
    const { fixture, host, fromFrame } = await render();
    fromFrame({ kind: 'tc-design:ready', v: 1 });

    fromFrame({ kind: 'tc-design:select', v: 1, id: 'n2' });
    fromFrame({ kind: 'tc-design:hover', v: 1, id: null });
    fromFrame({ kind: 'tc-design:edit-text', v: 1, id: 'n2', text: 'Новый текст' });
    host.mode.set('view');
    await fixture.whenStable();
    fromFrame({ kind: 'tc-design:select', v: 1, id: 'n1' });

    expect(host.selections).toEqual(['n2']);
    expect(host.hovers).toEqual([null]);
    expect(host.edits).toEqual([{ id: 'n2', text: 'Новый текст' }]);
  });

  it('reports a failure of the current render', async () => {
    const { host, fromFrame } = await render();
    fromFrame({ kind: 'tc-design:ready', v: 1 });

    fromFrame({
      kind: 'tc-design:failed',
      v: 1,
      seq: 1,
      reason: 'doc-invalid',
      code: 'unknown-component',
      value: 'Foo',
      detail: 'unknown component',
    });

    expect(host.failures).toEqual([{ reason: 'doc-invalid', code: 'unknown-component', value: 'Foo' }]);
  });
});
