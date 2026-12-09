import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { DesignRendererMessage } from '@shared/contracts';
import { RendererChannel } from './renderer-channel';
import { RendererRoot } from './renderer-root';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURE_DOC } from './testing/fixture-doc';

// S1's golden documents, read from disk: a spec may not import another project's files.
const GOLDEN_DIR = join(import.meta.dirname, '../../../../libs/shared/contracts/fixtures/design');
const golden = (name: string): { readonly frames: readonly { readonly id: string }[] } =>
  JSON.parse(readFileSync(join(GOLDEN_DIR, `${name}.design.json`), 'utf8')) as {
    readonly frames: readonly { readonly id: string }[];
  };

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
  motion: 'reduce',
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
    delete document.documentElement.dataset['motion'];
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
    expect(root.dataset['theme']).toBe('dark');
    expect(document.documentElement.dataset['motion']).toBe('reduce');
    expect(root.textContent).toContain('Команда');
    expect(root.querySelector('[tc-button]')?.textContent).toContain('Открыть');
    expect(root.querySelector('tc-chip')?.textContent).toContain('Идёт');
    const ink = root.querySelector('[data-node="n-seal-ink"] tc-seal');
    expect(ink?.classList.contains('tc-seal--ink')).toBe(true);
    expect(ink?.getAttribute('data-ink')).toBe('danger');
    expect(ink?.querySelector('tc-icon')).toBeNull();
    expect(root.querySelector('[data-node="n-card"] tc-card')?.classList.contains('tc-card--live')).toBe(
      true,
    );
    const rendered = channel.posted.find((message) => message.kind === 'tc-design:rendered');
    expect(rendered).toMatchObject({ kind: 'tc-design:rendered', seq: 1 });
  });

  it('renders text by interpolation only: markup-like characters stay text', async () => {
    const { root, send } = await start();
    const doc = structuredClone(FIXTURE_DOC);
    const title = doc.frames[0]?.root.children.find((node) => node.id === 'n-title') as
      { text: string } | undefined;
    if (title === undefined) throw new Error('fixture has no title');
    // The check refuses tags and script URLs outright; what it lets through is drawn as the characters it is.
    title.text = 'a < b & c > "d" \'e\'';

    await send(render({ doc }));

    expect(root.querySelector('[data-text-node="n-title"]')?.textContent).toBe('a < b & c > "d" \'e\'');
  });

  it('never draws a document whose text carries markup: the check refuses it whole', async () => {
    const { root, channel, send } = await start();
    const doc = structuredClone(FIXTURE_DOC);
    const title = doc.frames[0]?.root.children.find((node) => node.id === 'n-title') as
      { text: string } | undefined;
    if (title === undefined) throw new Error('fixture has no title');
    title.text = '<img src=x onerror="alert(1)">';

    await send(render({ doc }));

    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('[data-node]')).toBeNull();
    expect(channel.posted).toContainEqual(
      expect.objectContaining({ kind: 'tc-design:failed', code: 'unsafe-text' }),
    );
  });

  it('answers an invalid document with the check’s one reason and draws nothing', async () => {
    const { root, channel, send } = await start();
    const doc = structuredClone(FIXTURE_DOC) as unknown as { frames: { root: { children: unknown[] } }[] };
    doc.frames[0]?.root.children.push({ id: 'x-1', type: 'component', component: 'Foo', props: {} });

    await send(render({ doc }));

    expect(channel.posted).toContainEqual(
      expect.objectContaining({
        kind: 'tc-design:failed',
        seq: 1,
        reason: 'doc-invalid',
        code: 'unknown-component',
        value: 'Foo',
      }),
    );
    expect(root.querySelector('[data-node]')).toBeNull();
  });

  it.each(['1042-start-stop', '688-settings-team', '781-team-graph', 'every-node'])(
    'draws every frame of the golden document %s',
    async (name) => {
      const doc = golden(name);
      const { channel, send } = await start();
      let seq = 0;
      for (const frame of doc.frames) {
        seq += 1;
        await send(render({ seq, doc, frameId: frame.id }));
        expect(channel.posted.filter((m) => m.kind === 'tc-design:failed')).toEqual([]);
        expect(channel.posted).toContainEqual(expect.objectContaining({ kind: 'tc-design:rendered', seq }));
      }
    },
  );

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
