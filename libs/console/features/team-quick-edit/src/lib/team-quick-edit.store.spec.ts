import { TestBed } from '@angular/core/testing';
import {
  TeamConfigClient,
  type TeamConfigLoadResult,
  type TeamConfigSaveResult,
} from '@console/entities/team-config';
import { teamConfigViewOf } from '@console/entities/team-config/testing';
import type { TeamConfig, TeamConfigDto } from '@shared/contracts';
import { quickDocumentOf } from './quick-edit';
import { TeamQuickEditStore } from './team-quick-edit.store';

const STORED: TeamConfig = { schema: 'team-config/v1', roles: { 'dev-heavy': { enabled: true } } };
const R7 = teamConfigViewOf(STORED, { revision: 7 });

/** The view the Worker answers after saving `config` as `revision`. */
const savedView = (config: TeamConfig, revision: number): TeamConfigDto =>
  teamConfigViewOf(config, { revision });

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function setup(view: TeamConfigDto = R7) {
  const client = {
    load: vi.fn(async (): Promise<TeamConfigLoadResult> => ({ ok: true, view })),
    save: vi.fn(),
  };
  TestBed.configureTestingModule({
    providers: [TeamQuickEditStore, { provide: TeamConfigClient, useValue: client }],
  });
  return { client, store: TestBed.inject(TeamQuickEditStore) };
}

const OFF = { role: 'dev-heavy', key: 'enabled', value: false } as const;

describe('TeamQuickEditStore', () => {
  it('loads the view the nodes and the details read', async () => {
    const { store } = setup();
    await store.load('acme');

    expect(store.view()).toBe(R7);
    expect(store.resolved()?.roles['dev-heavy'].enabled).toBe(true);
    expect(store.canEdit()).toBe(true);
  });

  it('saves the complete document over the held revision and changes the view only after the 2xx', async () => {
    const { client, store } = setup();
    await store.load('acme');
    const answer = deferred<TeamConfigSaveResult>();
    client.save.mockReturnValue(answer.promise);

    const saving = store.apply(OFF, 'Quick edit');

    expect(store.isSaving()).toBe(true);
    expect(client.save).toHaveBeenCalledWith('acme', 7, quickDocumentOf(R7, OFF), 'Quick edit');
    // Nothing optimistic: the node still reads the held revision.
    expect(store.resolved()?.roles['dev-heavy'].enabled).toBe(true);

    const next = savedView(quickDocumentOf(R7, OFF), 8);
    answer.resolve({ kind: 'saved', view: next });
    await saving;

    expect(store.isSaving()).toBe(false);
    expect(store.view()).toBe(next);
    expect(store.resolved()?.roles['dev-heavy'].enabled).toBe(false);
    expect(store.saved()).toEqual({
      revision: 8,
      undo: { role: 'dev-heavy', key: 'enabled', value: true },
      change: OFF,
      from: true,
    });
  });

  it('Undo is a second PUT back to the previous value, over the revision the first one made', async () => {
    const { client, store } = setup();
    await store.load('acme');
    const r8 = savedView(quickDocumentOf(R7, OFF), 8);
    client.save.mockResolvedValueOnce({ kind: 'saved', view: r8 });
    await store.apply(OFF, 'Quick edit');

    const back = { role: 'dev-heavy', key: 'enabled', value: true } as const;
    const r9 = savedView(quickDocumentOf(r8, back), 9);
    client.save.mockResolvedValueOnce({ kind: 'saved', view: r9 });
    await store.undo('Undo');

    expect(client.save).toHaveBeenLastCalledWith('acme', 8, quickDocumentOf(r8, back), 'Undo');
    expect(store.resolved()?.roles['dev-heavy'].enabled).toBe(true);
    expect(store.saved()).toEqual({ revision: 9, undo: null, change: back, from: false });

    await store.undo('Undo');
    expect(client.save).toHaveBeenCalledTimes(2);
  });

  it('Undo failing leaves it retryable, and Retry re-sends the exact reversed change', async () => {
    const { client, store } = setup();
    await store.load('acme');
    const r8 = savedView(quickDocumentOf(R7, OFF), 8);
    client.save.mockResolvedValueOnce({ kind: 'saved', view: r8 });
    await store.apply(OFF, 'Quick edit');

    const back = { role: 'dev-heavy', key: 'enabled', value: true } as const;
    client.save.mockResolvedValueOnce({ kind: 'failed' });
    await store.undo('Undo');

    expect(store.notice()).toEqual({ kind: 'failed', change: back, isUndo: true });
    // The saved line from the first apply stays: the failed undo never touched it.
    expect(store.saved()).toEqual({ revision: 8, undo: back, change: OFF, from: true });
    expect(store.resolved()?.roles['dev-heavy'].enabled).toBe(false);

    const r9 = savedView(quickDocumentOf(r8, back), 9);
    client.save.mockResolvedValueOnce({ kind: 'saved', view: r9 });
    await store.retry('Undo');

    expect(client.save).toHaveBeenLastCalledWith('acme', 8, quickDocumentOf(r8, back), 'Undo');
    expect(store.notice()).toBeNull();
    expect(store.resolved()?.roles['dev-heavy'].enabled).toBe(true);
    expect(store.saved()).toEqual({ revision: 9, undo: null, change: back, from: false });
  });

  it('on a 412 loads the revision that won, says so, and never writes over it', async () => {
    const { client, store } = setup();
    await store.load('acme');
    const theirs = teamConfigViewOf({ schema: 'team-config/v1', language: 'en' }, { revision: 9 });
    client.load.mockResolvedValueOnce({ ok: true, view: theirs });
    client.save.mockResolvedValueOnce({ kind: 'stale' });
    const resets = store.resets();

    await store.apply(OFF, 'Quick edit');

    expect(client.save).toHaveBeenCalledTimes(1);
    expect(client.load).toHaveBeenCalledTimes(2);
    expect(store.view()).toBe(theirs);
    expect(store.notice()).toEqual({ kind: 'stale' });
    expect(store.saved()).toBeNull();
    expect(store.resets()).toBe(resets + 1);
  });

  it('a 412 on Undo drops the Undo: the newer revision stays', async () => {
    const { client, store } = setup();
    await store.load('acme');
    client.save.mockResolvedValueOnce({ kind: 'saved', view: savedView(quickDocumentOf(R7, OFF), 8) });
    await store.apply(OFF, 'Quick edit');
    client.save.mockResolvedValueOnce({ kind: 'stale' });

    await store.undo('Undo');

    expect(store.notice()).toEqual({ kind: 'stale' });
    expect(store.saved()).toBeNull();
    await store.undo('Undo');
    expect(client.save).toHaveBeenCalledTimes(2);
  });

  it('on a 403 turns read-only and sends nothing more', async () => {
    const { client, store } = setup();
    await store.load('acme');
    client.save.mockResolvedValueOnce({ kind: 'forbidden' });

    await store.apply(OFF, 'Quick edit');

    expect(store.canEdit()).toBe(false);
    expect(store.notice()).toEqual({ kind: 'forbidden' });
    expect(store.resolved()?.roles['dev-heavy'].enabled).toBe(true);
    await store.apply({ role: 'pm', key: 'model', value: 'claude-sonnet-5' }, 'Quick edit');
    expect(client.save).toHaveBeenCalledTimes(1);
    store.dismiss();
    expect(store.notice()).toEqual({ kind: 'forbidden' });
  });

  it('on a 422 keeps the view and names the refused field', async () => {
    const { client, store } = setup();
    await store.load('acme');
    client.save.mockResolvedValueOnce({ kind: 'invalid', field: 'roles.dev-heavy.enabled' });

    await store.apply(OFF, 'Quick edit');

    expect(store.notice()).toEqual({ kind: 'invalid', field: 'roles.dev-heavy.enabled' });
    expect(store.view()).toBe(R7);
  });

  it('when offline leaves nothing optimistic and Retry sends the same change again', async () => {
    const { client, store } = setup();
    await store.load('acme');
    client.save.mockResolvedValueOnce({ kind: 'failed' });

    await store.apply(OFF, 'Quick edit');

    expect(store.notice()).toEqual({ kind: 'failed', change: OFF, isUndo: false });
    expect(store.view()).toBe(R7);
    expect(store.saved()).toBeNull();

    client.save.mockResolvedValueOnce({ kind: 'saved', view: savedView(quickDocumentOf(R7, OFF), 8) });
    await store.retry('Quick edit');

    expect(client.save).toHaveBeenLastCalledWith('acme', 7, quickDocumentOf(R7, OFF), 'Quick edit');
    expect(store.notice()).toBeNull();
    expect(store.saved()?.revision).toBe(8);
  });

  it('never sends for a member, a locked role, security, a model off the list or an unchanged value', async () => {
    const member = setup(teamConfigViewOf(STORED, { revision: 7, canManage: false }));
    await member.store.load('acme');
    await member.store.apply(OFF, 'Quick edit');
    expect(member.store.canEdit()).toBe(false);
    expect(member.client.save).not.toHaveBeenCalled();

    TestBed.resetTestingModule();
    const { client, store } = setup();
    await store.load('acme');
    await store.apply({ role: 'dev', key: 'enabled', value: false }, 'Quick edit');
    await store.apply({ role: 'security', key: 'enabled', value: false }, 'Quick edit');
    await store.apply({ role: 'dev', key: 'model', value: 'claude-haiku-4-5-20251001' }, 'Quick edit');
    await store.apply({ role: 'dev-heavy', key: 'enabled', value: true }, 'Quick edit');
    expect(client.save).not.toHaveBeenCalled();
  });

  it('takes one change at a time: a second one while saving is not sent and its control goes back', async () => {
    const { client, store } = setup();
    await store.load('acme');
    const answer = deferred<TeamConfigSaveResult>();
    client.save.mockReturnValueOnce(answer.promise);

    const first = store.apply(OFF, 'Quick edit');
    const resets = store.resets();
    await store.apply({ role: 'pm', key: 'model', value: 'claude-sonnet-5' }, 'Quick edit');

    expect(client.save).toHaveBeenCalledTimes(1);
    expect(store.resets()).toBe(resets + 1);
    answer.resolve({ kind: 'saved', view: savedView(quickDocumentOf(R7, OFF), 8) });
    await first;
  });

  it('drops a late answer for another project', async () => {
    const { client, store } = setup();
    await store.load('acme');
    const answer = deferred<TeamConfigSaveResult>();
    client.save.mockReturnValueOnce(answer.promise);
    const saving = store.apply(OFF, 'Quick edit');

    const other = teamConfigViewOf(null, { revision: 0 });
    client.load.mockResolvedValueOnce({ ok: true, view: other });
    await store.load('other');
    answer.resolve({ kind: 'saved', view: savedView(quickDocumentOf(R7, OFF), 8) });
    await saving;

    expect(store.view()).toBe(other);
    expect(store.saved()).toBeNull();
  });

  it('dismiss clears the last save’s line when another stage opens', async () => {
    const { client, store } = setup();
    await store.load('acme');
    client.save.mockResolvedValueOnce({ kind: 'saved', view: savedView(quickDocumentOf(R7, OFF), 8) });
    await store.apply(OFF, 'Quick edit');

    store.dismiss();

    expect(store.saved()).toBeNull();
    expect(store.notice()).toBeNull();
  });
});
