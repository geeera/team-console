import { BreakpointObserver } from '@angular/cdk/layout';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { DesignBoardStore, type LiveDocState } from '@console/entities/design-board';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Sheet, type ConfirmOptions } from '@console/shared/ui';
import { pickSelectOption, selectOptionsOf, selectValueOf } from '@console/shared/ui/testing';
import { designRevisionsUrlOf, type DesignRevisionDto } from '@shared/contracts';
import { of } from 'rxjs';
import { DesignEditor } from './design-editor';
import { EDIT_SAMPLE_DOC, EDIT_SAMPLE_SHA } from './edit-sample';

const LIST_URL = designRevisionsUrlOf('tc', 781);
const COMMIT = 'c'.repeat(40);

function revision(
  state: DesignRevisionDto['state'],
  extra: Partial<DesignRevisionDto> = {},
): DesignRevisionDto {
  return {
    id: '01JF0000000000000000000001',
    issue: 781,
    round: 'v3',
    baseSha: EDIT_SAMPLE_SHA,
    ops: [{ op: 'hide', id: 's1', hidden: true }],
    comments: [],
    note: null,
    words: ['Stat “В работе” (s1): hidden'],
    state,
    outcomeCommit: state === 'applied' ? COMMIT : null,
    outcomeText: state === 'question' ? '<b>Какой тон?</b>' : null,
    requestUrl: 'https://github.com/acme/x/issues/781#issuecomment-1',
    createdAt: '2026-12-07T09:00:00.000Z',
    closedAt: state === 'open' ? null : '2026-12-07T10:00:00.000Z',
    ...extra,
  };
}

interface Setup {
  readonly fixture: ComponentFixture<DesignEditor>;
  readonly root: HTMLElement;
  readonly http: HttpTestingController;
  readonly confirm: ReturnType<typeof vi.fn>;
  readonly settle: () => Promise<void>;
}

async function setup(
  revisions: readonly DesignRevisionDto[] = [],
  phone = false,
  canWrite = true,
): Promise<Setup> {
  const doc = signal<LiveDocState>({
    kind: 'ready',
    doc: { round: 'v3', document: EDIT_SAMPLE_DOC, sha: EDIT_SAMPLE_SHA },
  });
  const confirm = vi.fn(async (options: ConfirmOptions) => {
    await options.action?.('  посмотрите  ');
    return true;
  });
  await TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideConsoleI18n(),
      { provide: Sheet, useValue: { confirm } },
      { provide: DesignBoardStore, useValue: { liveDocOf: () => doc, refreshDoc: vi.fn() } },
      {
        provide: BreakpointObserver,
        useValue: { isMatched: () => phone, observe: () => of({ matches: phone, breakpoints: {} }) },
      },
    ],
  }).compileComponents();
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(DesignEditor);
  fixture.componentRef.setInput('slug', 'tc');
  fixture.componentRef.setInput('issue', 781);
  fixture.componentRef.setInput('frameId', 'f-mac');
  fixture.componentRef.setInput('canWrite', canWrite);
  const settle = async (): Promise<void> => {
    for (let index = 0; index < 4; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
  };
  fixture.detectChanges();
  if (canWrite) {
    http.expectOne(LIST_URL).flush({ revisions });
  } else {
    http.expectNone(LIST_URL);
  }
  await settle();
  return { fixture, root: fixture.nativeElement as HTMLElement, http, confirm, settle };
}

const layer = (root: HTMLElement, id: string): HTMLElement | null =>
  root.querySelector(`[data-layer-id="${id}"]`);
const saveButton = (root: HTMLElement): HTMLButtonElement | null =>
  root.querySelector('[data-testid="design-edit-save"]');

describe('DesignEditor', () => {
  it('shows the frame’s layers as an ARIA tree with levels and places', async () => {
    const { root } = await setup();
    const items = [...root.querySelectorAll('[role="treeitem"]')];
    expect(items.map((item) => item.getAttribute('data-layer-id'))).toEqual([
      'root',
      't1',
      'stats',
      's1',
      's2',
      's3',
      'card',
      't2',
    ]);
    expect(layer(root, 's2')?.getAttribute('aria-level')).toBe('3');
    expect(layer(root, 's2')?.getAttribute('aria-label')).toBe('Stat «В очереди», 2 из 3');
    expect(root.querySelector('tc-design-renderer-frame')).not.toBeNull();
  });

  it('edits a prop from the registry’s options, counts it, and undoes it', async () => {
    const { root, settle } = await setup();
    layer(root, 's2')?.click();
    await settle();
    const tone = root.querySelector<HTMLButtonElement>('#de-prop-tone') as HTMLButtonElement;
    expect((await selectOptionsOf(tone)).map((option) => option.value)).toEqual([
      '',
      'neutral',
      'success',
      'danger',
    ]);
    await pickSelectOption(tone, 'success');
    await settle();
    expect(saveButton(root)?.textContent).toContain('(1)');
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }));
    await settle();
    expect(saveButton(root)?.textContent).toContain('(0)');
    // Tokens are shown, never edited.
    expect(root.querySelector('.de__tokens code')?.textContent).toBe('--font-display');
  });

  it('edits a number prop in the kit number field: one op on blur, as a number, never one per keystroke (#1423 S7)', async () => {
    const { root, http, confirm, settle } = await setup();
    layer(root, 'stats')?.click();
    await settle();
    const columns = root.querySelector<HTMLInputElement>('#de-prop-columns') as HTMLInputElement;
    expect(columns.closest('tc-number-input')).not.toBeNull();
    expect(root.querySelector('label[for="de-prop-columns"]')?.textContent?.trim()).toBe('columns');
    expect(columns.value).toBe('3');
    for (const text of ['4', '45', '4']) {
      columns.value = text;
      columns.dispatchEvent(new Event('input'));
    }
    await settle();
    expect(saveButton(root)?.textContent).toContain('(0)');
    columns.dispatchEvent(new Event('blur'));
    columns.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await settle();
    expect(saveButton(root)?.textContent).toContain('(1)');
    saveButton(root)?.click();
    await settle();
    expect(confirm).toHaveBeenCalled();
    const post = http.expectOne((request) => request.method === 'POST' && request.url === LIST_URL);
    expect((post.request.body as { ops: unknown[] }).ops).toEqual([
      { op: 'setProp', id: 'stats', key: 'columns', value: 4 },
    ]);
  });

  it('turns a bool prop and a layout flag with the kit switch (#1423 S7)', async () => {
    const { root, settle } = await setup();
    layer(root, 'card')?.click();
    await settle();
    const flush = root.querySelector<HTMLButtonElement>('#de-prop-flush') as HTMLButtonElement;
    expect(flush.getAttribute('role')).toBe('switch');
    expect(flush.getAttribute('aria-checked')).toBe('false');
    expect(root.querySelector('label[for="de-prop-flush"]')?.textContent?.trim()).toBe('flush');
    flush.click();
    await settle();
    expect(saveButton(root)?.textContent).toContain('(1)');
    expect(root.querySelector('#de-prop-flush')?.getAttribute('aria-checked')).toBe('true');

    layer(root, 'root')?.click();
    await settle();
    const wrap = root.querySelector<HTMLButtonElement>('#de-layout-wrap') as HTMLButtonElement;
    expect(wrap.getAttribute('role')).toBe('switch');
    wrap.click();
    await settle();
    expect(saveButton(root)?.textContent).toContain('(2)');
    expect(root.querySelector('input[type="checkbox"], input[type="number"]')).toBeNull();
  });

  it('sets a stack’s layout from the registry’s lists in the kit select, labelled by its row, one op per change (#1439)', async () => {
    const { root, http, settle } = await setup();
    layer(root, 'root')?.click();
    await settle();
    const dir = root.querySelector<HTMLButtonElement>('#de-layout-dir') as HTMLButtonElement;
    expect(dir.getAttribute('role')).toBe('combobox');
    expect(root.querySelector('label[for="de-layout-dir"]')?.textContent?.trim()).toBeTruthy();
    expect(selectValueOf(dir)).toBe('col');
    expect((await selectOptionsOf(dir)).map((option) => option.value)).toEqual(['row', 'col']);
    const align = root.querySelector<HTMLButtonElement>('#de-layout-align') as HTMLButtonElement;
    expect((await selectOptionsOf(align)).map((option) => option.value)).toEqual([
      'start',
      'center',
      'end',
      'stretch',
    ]);

    // The value it holds already is no change; another one is one op.
    await pickSelectOption(dir, 'col');
    await settle();
    expect(saveButton(root)?.textContent).toContain('(0)');
    await pickSelectOption(dir, 'row');
    await pickSelectOption(align, 'center');
    await settle();
    expect(saveButton(root)?.textContent).toContain('(2)');
    expect(selectValueOf(root.querySelector('#de-layout-dir') as HTMLElement)).toBe('row');
    saveButton(root)?.click();
    await settle();
    const post = http.expectOne((request) => request.method === 'POST' && request.url === LIST_URL);
    expect((post.request.body as { ops: unknown[] }).ops).toEqual([
      { op: 'setLayout', id: 'root', key: 'dir', value: 'row' },
      { op: 'setLayout', id: 'root', key: 'align', value: 'center' },
    ]);
  });

  it('reorders with ⌥↓ in the layers', async () => {
    const { root, settle } = await setup();
    layer(root, 's1')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }),
    );
    await settle();
    const stats = [...root.querySelectorAll('[aria-level="3"]')].map((item) =>
      item.getAttribute('data-layer-id'),
    );
    expect(stats.slice(0, 3)).toEqual(['s2', 's1', 's3']);
  });

  it('saves the changes and comments as one revision, listing them in words first', async () => {
    const { root, http, confirm, settle } = await setup();
    layer(root, 's1')?.click();
    await settle();
    root.querySelector<HTMLButtonElement>('.de__actions button')?.click();
    const comment = root.querySelector<HTMLTextAreaElement>('[data-testid="design-edit-comment"]');
    if (comment !== null) {
      comment.value = 'Крупнее';
      comment.dispatchEvent(new Event('input'));
    }
    await settle();
    [...root.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Добавить')
      ?.click();
    await settle();
    saveButton(root)?.click();
    await settle();
    const options = confirm.mock.calls[0]?.[0] as ConfirmOptions;
    expect(options.items).toEqual(['Stat «В работе»: скрыт', 'Комментарий к Stat «В работе»: «Крупнее»']);
    const post = http.expectOne((request) => request.method === 'POST' && request.url === LIST_URL);
    expect(post.request.body).toEqual({
      round: 'v3',
      baseSha: EDIT_SAMPLE_SHA,
      ops: [{ op: 'hide', id: 's1', hidden: true }],
      comments: [{ id: 'c1', target: 's1', text: 'Крупнее' }],
      note: 'посмотрите',
    });
    post.flush(revision('open'));
    await settle();
    expect(root.querySelector('[data-testid="design-edit-state"]')?.getAttribute('data-state')).toBe('sent');
    expect(saveButton(root)?.disabled).toBe(true);
  });

  it('keeps the frame read-only while a revision waits (L6), and withdraws it', async () => {
    const { root, http, settle } = await setup([revision('open')]);
    expect(root.textContent).toContain('Отправлено агенту · ждёт');
    expect(root.querySelector('.de__words li')?.textContent?.trim()).toBe('Stat «В работе»: скрыт');
    layer(root, 's2')?.click();
    await settle();
    expect(root.querySelector<HTMLButtonElement>('#de-prop-tone')?.disabled).toBe(true);
    [...root.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Отозвать')
      ?.click();
    http.expectOne(`${LIST_URL}/01JF0000000000000000000001/withdraw`).flush(revision('withdrawn'));
    await settle();
    expect(root.querySelector('[data-testid="design-edit-state"]')).toBeNull();
  });

  it('shows «Применено · commit» and the agent’s question as plain text (L7)', async () => {
    const applied = await setup([revision('applied')]);
    expect(applied.root.textContent).toContain(`Применено · ${COMMIT.slice(0, 7)}`);
    TestBed.resetTestingModule();
    const asked = await setup([revision('question')]);
    expect(asked.root.querySelector('.de__question')?.textContent).toBe('<b>Какой тон?</b>');
    expect(asked.root.querySelector('.de__question b')).toBeNull();
    expect(asked.root.querySelector<HTMLAnchorElement>('.de__reply')?.href).toContain('issuecomment-1');
  });

  it('on the phone only looks, selects and comments', async () => {
    const { root, settle } = await setup([], true);
    expect(root.textContent).toContain('На телефоне можно смотреть');
    layer(root, 's2')?.click();
    await settle();
    expect(root.querySelector<HTMLButtonElement>('#de-prop-tone')?.disabled).toBe(true);
    expect(root.querySelector('.de__actions')).toBeNull();
    expect(root.querySelector('[data-testid="design-edit-comment"]')).not.toBeNull();
  });

  it('for a member only looks and selects: no save, no comment, and no revisions read (#1173)', async () => {
    const { root, settle } = await setup([], false, false);
    expect(root.textContent).toContain('Правки отправляет владелец проекта');
    layer(root, 's2')?.click();
    await settle();
    expect(layer(root, 's2')?.getAttribute('aria-selected')).toBe('true');
    expect(root.querySelector<HTMLButtonElement>('#de-prop-tone')?.disabled).toBe(true);
    expect(root.querySelector('.de__actions')).toBeNull();
    expect(root.querySelector('[data-testid="design-edit-comment"]')).toBeNull();
    expect(saveButton(root)).toBeNull();
  });
});
