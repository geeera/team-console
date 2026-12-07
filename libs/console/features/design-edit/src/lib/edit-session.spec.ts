import { TestBed } from '@angular/core/testing';
import { DesignEditSession } from './edit-session';
import { EDIT_SAMPLE_DOC, EDIT_SAMPLE_SHA } from './edit-sample';

function session(): DesignEditSession {
  TestBed.configureTestingModule({ providers: [DesignEditSession] });
  const edit = TestBed.inject(DesignEditSession);
  expect(edit.open(EDIT_SAMPLE_DOC, 'f-mac', 'v3', EDIT_SAMPLE_SHA)).toBe(true);
  return edit;
}

const ids = (edit: DesignEditSession): string[] => edit.layers().map((row) => row.node.id);

describe('DesignEditSession', () => {
  it('lists the frame’s layers in order with their levels and places', () => {
    const edit = session();
    expect(ids(edit)).toEqual(['root', 't1', 'stats', 's1', 's2', 's3', 'card', 't2']);
    expect(edit.layers().find((row) => row.node.id === 's2')).toMatchObject({
      level: 3,
      parentId: 'stats',
      position: 2,
      siblings: 3,
    });
    // A slot child keeps its place.
    expect(edit.layers().find((row) => row.node.id === 't2')?.position).toBeNull();
  });

  it('applies ops that fit, refuses ones that do not, and counts changes with comments', () => {
    const edit = session();
    expect(edit.apply({ op: 'setText', id: 't1', text: 'Сейчас' })).toBe(true);
    expect(edit.apply({ op: 'setText', id: 's1', text: 'x' })).toBe(false);
    expect(edit.addComment('s1', '  Крупнее  ')).toBe(true);
    expect(edit.addComment('s1', ' ')).toBe(false);
    expect(edit.changeCount()).toBe(2);
    expect(edit.facts()).toEqual([expect.objectContaining({ op: 'setText', after: 'Сейчас' })]);
  });

  it('undoes and redoes, and a new op clears the redo', () => {
    const edit = session();
    edit.apply({ op: 'hide', id: 's1', hidden: true });
    edit.apply({ op: 'delete', id: 's2' });
    expect(edit.undo()).toEqual({ op: 'delete', id: 's2' });
    expect(ids(edit)).toContain('s2');
    expect(edit.canRedo()).toBe(true);
    edit.redo();
    expect(ids(edit)).not.toContain('s2');
    edit.undo();
    edit.apply({ op: 'hide', id: 's3', hidden: true });
    expect(edit.canRedo()).toBe(false);
  });

  it('moves by one place within its stack only', () => {
    const edit = session();
    expect(edit.moveBy('s1', -1)).toBe(false);
    expect(edit.moveBy('s1', 1)).toBe(true);
    expect(ids(edit).slice(3, 6)).toEqual(['s2', 's1', 's3']);
    expect(edit.moveBy('t2', 1)).toBe(false);
  });

  it('builds the revision input with a trimmed note', () => {
    const edit = session();
    edit.apply({ op: 'hide', id: 's1', hidden: true });
    edit.addComment('f-mac', 'Весь экран');
    expect(edit.input('  смотрите  ')).toEqual({
      round: 'v3',
      baseSha: EDIT_SAMPLE_SHA,
      ops: [{ op: 'hide', id: 's1', hidden: true }],
      comments: [{ id: 'c1', target: 'f-mac', text: 'Весь экран' }],
      note: 'смотрите',
    });
    expect(edit.input(' ').note).toBeNull();
  });

  it('replays the edits on a newer head and keeps aside what no longer fits (L8)', () => {
    const edit = session();
    edit.apply({ op: 'setProp', id: 's2', key: 'tone', value: 'success' });
    edit.apply({ op: 'setText', id: 't1', text: 'Сейчас' });
    edit.addComment('s2', 'Ярче');
    edit.selectedId.set('s2');
    const frames = EDIT_SAMPLE_DOC.frames.map((frame) => ({
      ...frame,
      root: {
        ...frame.root,
        children: frame.root.children.map((child) =>
          child.type === 'component' && child.id === 'stats'
            ? { ...child, children: (child.children ?? []).filter((stat) => stat.id !== 's2') }
            : child,
        ),
      },
    }));
    edit.rebase({ ...EDIT_SAMPLE_DOC, frames }, 'v3', 'b'.repeat(40));
    expect(edit.ops()).toEqual([{ op: 'setText', id: 't1', text: 'Сейчас' }]);
    expect(edit.notApplied()).toEqual([
      expect.objectContaining({ op: 'setProp', key: 'tone', before: 'neutral', after: 'success' }),
    ]);
    expect(edit.comments()).toEqual([]);
    expect(edit.selectedId()).toBeNull();
    expect(edit.baseSha()).toBe('b'.repeat(40));
  });

  it('refuses a document that fails the check or lacks the frame', () => {
    TestBed.configureTestingModule({ providers: [DesignEditSession] });
    const edit = TestBed.inject(DesignEditSession);
    expect(edit.open({ schema: 'nope' }, 'f-mac', 'v3', EDIT_SAMPLE_SHA)).toBe(false);
    expect(edit.open(EDIT_SAMPLE_DOC, 'f-none', 'v3', EDIT_SAMPLE_SHA)).toBe(false);
    expect(edit.frame()).toBeNull();
  });
});
