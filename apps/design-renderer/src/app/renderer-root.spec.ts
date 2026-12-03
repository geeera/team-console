import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { DesignRendererMessage } from '@shared/contracts';
import { RendererChannel } from './renderer-channel';
import { RendererRoot } from './renderer-root';
import { FIXTURE_DOC } from './testing/fixture-doc';

class FakeChannel {
  readonly posted: DesignRendererMessage[] = [];
  accepting = true;
  readonly isFramed = true;
  post(message: DesignRendererMessage): void {
    this.posted.push(message);
  }
  accepts(): boolean {
    return this.accepting;
  }
}

const render = (overrides: Record<string, unknown> = {}) => ({
  kind: 'tc-design:render',
  v: 1,
  seq: 1,
  doc: FIXTURE_DOC,
  frameId: 'f-phone',
  theme: 'dark',
  lang: 'ru',
  mode: 'view',
  ...overrides,
});

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('RendererRoot (#780 S3)', () => {
  async function start() {
    // jsdom has no font loading and no ResizeObserver: the boxes go out once layout is done.
    Object.defineProperty(document, 'fonts', { value: { ready: Promise.resolve() }, configurable: true });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly observe = vi.fn();
        readonly disconnect = vi.fn();
      },
    );
    const channel = new FakeChannel();
    await TestBed.configureTestingModule({
      imports: [RendererRoot],
      providers: [provideConsoleI18n(), { provide: RendererChannel, useValue: channel }],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(RendererRoot);
    await fixture.whenStable();
    const send = async (data: unknown): Promise<void> => {
      window.dispatchEvent(new MessageEvent('message', { data, origin: 'http://console.test' }));
      await settle();
      await fixture.whenStable();
      await settle();
    };
    return { fixture, root: fixture.nativeElement as HTMLElement, channel, send };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    delete document.documentElement.dataset['theme'];
  });

  it('says it is ready and draws nothing before the console speaks', async () => {
    const { root, channel } = await start();

    expect(channel.posted).toEqual([{ kind: 'tc-design:ready', v: 1 }]);
    expect(root.querySelector('[data-node]')).toBeNull();
  });

  it('draws the frame with the kit in its own theme, and answers with boxes of known nodes', async () => {
    const { root, channel, send } = await start();

    await send(render());

    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(root.textContent).toContain('Команда');
    expect(root.querySelector('[tc-button]')?.textContent).toContain('Открыть');
    expect(root.querySelector('tc-chip')?.textContent).toContain('Идёт');
    const rendered = channel.posted.find((message) => message.kind === 'tc-design:rendered');
    expect(rendered).toMatchObject({ kind: 'tc-design:rendered', seq: 1 });
  });

  it('renders text by interpolation only, never as markup', async () => {
    const { root, send } = await start();
    const doc = structuredClone(FIXTURE_DOC);
    (doc.frames[0]!.root.children[0] as { text: string }).text = '<img src=x onerror="alert(1)">';

    await send(render({ doc }));

    expect(root.querySelector('img')).toBeNull();
    expect(root.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it('answers an invalid document with one reason and draws nothing', async () => {
    const { root, channel, send } = await start();

    await send(
      render({
        doc: {
          schema: 'tc-design/v1',
          frames: [{ id: 'f', name: 'x', device: 'phone', root: { id: 'a', type: 'script' } }],
        },
        frameId: 'f',
      }),
    );

    expect(channel.posted).toContainEqual({
      kind: 'tc-design:failed',
      v: 1,
      seq: 1,
      reason: 'doc-invalid',
      detail: 'unknown node type "script"',
    });
    expect(root.querySelector('[data-node]')).toBeNull();
  });

  it('answers an unknown frame', async () => {
    const { channel, send } = await start();

    await send(render({ frameId: 'f-none' }));

    expect(channel.posted).toContainEqual(
      expect.objectContaining({ kind: 'tc-design:failed', reason: 'frame-not-found' }),
    );
  });

  it('ignores a message the channel does not accept, and a message of another shape', async () => {
    const { root, channel, send } = await start();
    channel.accepting = false;
    await send(render());
    channel.accepting = true;
    await send({ ...render(), extra: true });

    expect(root.querySelector('[data-node]')).toBeNull();
  });

  it('switches the theme without drawing again', async () => {
    const { send } = await start();
    await send(render());

    await send({ kind: 'tc-design:theme', v: 1, theme: 'light' });

    expect(document.documentElement.dataset['theme']).toBe('light');
  });

  it('in edit mode, sends the selected node, and edits a text in place on a double click', async () => {
    const { root, channel, send, fixture } = await start();
    await send(render({ mode: 'edit' }));

    (root.querySelector('[data-node="n-chip"]') as HTMLElement).click();
    expect(channel.posted).toContainEqual({ kind: 'tc-design:select', v: 1, id: 'n-chip' });

    const title = root.querySelector('[data-text-node="n-title"]') as HTMLElement;
    title.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await fixture.whenStable();
    await settle();
    const editing = root.querySelector('[data-text-node="n-title"]') as HTMLElement;
    expect(editing.getAttribute('contenteditable')).toBe('plaintext-only');
    editing.textContent = 'Команда · раунд 2';
    editing.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(channel.posted).toContainEqual({
      kind: 'tc-design:edit-text',
      v: 1,
      id: 'n-title',
      text: 'Команда · раунд 2',
    });
  });

  it('sends no gesture in view mode', async () => {
    const { root, channel, send } = await start();
    await send(render());

    (root.querySelector('[data-node="n-chip"]') as HTMLElement).click();
    root
      .querySelector('[data-text-node="n-title"]')
      ?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

    expect(channel.posted.map((message) => message.kind)).not.toContain('tc-design:select');
    expect(root.querySelector('[contenteditable]')).toBeNull();
  });
});
