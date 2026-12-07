import { DesignBoardApi, DesignRevisionsApi } from '@console/entities/design-board';
import type { DesignBoardRead, DesignLiveDoc, DesignRevisionResult } from '@console/entities/design-board';
import type { DesignRevisionDto } from '@shared/contracts';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { DesignEditor } from './design-editor';
import { EDIT_SAMPLE_DOC, EDIT_SAMPLE_SHA } from './edit-sample';

// Правка's states (#1171, addendum §6 L5–L8) over fake reads; nothing leaves Storybook. The frame itself stays blank
// here: Storybook serves no design renderer, so the layers, the inspector and the revision states are what shows.

const phone = { globals: { viewport: { value: 'iphone', isRotated: false } } } satisfies Partial<Story>;
const dark = { globals: { theme: 'dark' } } satisfies Partial<Story>;

function revision(
  state: DesignRevisionDto['state'],
  extra: Partial<DesignRevisionDto> = {},
): DesignRevisionDto {
  return {
    id: '01JF0000000000000000000001',
    issue: 781,
    round: 'v3',
    baseSha: EDIT_SAMPLE_SHA,
    ops: [
      { op: 'setProp', id: 's2', key: 'tone', value: 'success' },
      { op: 'move', id: 's3', index: 0 },
    ],
    comments: [{ id: 'c1', target: 's1', text: 'Крупнее, пожалуйста' }],
    note: null,
    words: [],
    state,
    outcomeCommit: state === 'applied' ? '7c41e2a0'.padEnd(40, '0') : null,
    outcomeText: state === 'question' ? 'Оставить «Влито» последним? Так читается итог.' : null,
    requestUrl: 'https://github.com/geeera/team-console/issues/781',
    createdAt: '2026-12-07T09:00:00.000Z',
    closedAt: state === 'open' ? null : '2026-12-07T10:00:00.000Z',
    ...extra,
  };
}

function withRevisions(revisions: readonly DesignRevisionDto[]) {
  const board: Pick<DesignBoardApi, 'board' | 'liveDoc'> = {
    board: async () => new Promise(() => undefined),
    liveDoc: async (): Promise<DesignBoardRead<DesignLiveDoc | null>> => ({
      ok: true,
      value: { round: 'v3', document: EDIT_SAMPLE_DOC, sha: EDIT_SAMPLE_SHA },
    }),
  };
  const api: Pick<DesignRevisionsApi, 'list' | 'send' | 'withdraw'> = {
    list: async () => ({ ok: true, value: revisions }),
    send: async (): Promise<DesignRevisionResult<DesignRevisionDto>> => ({
      ok: true,
      value: revision('open'),
    }),
    withdraw: async (): Promise<DesignRevisionResult<DesignRevisionDto>> => ({
      ok: true,
      value: revision('withdrawn'),
    }),
  };
  return [
    applicationConfig({
      providers: [
        { provide: DesignBoardApi, useValue: board },
        { provide: DesignRevisionsApi, useValue: api },
      ],
    }),
  ];
}

const meta: Meta<DesignEditor> = {
  title: 'Features/Design edit',
  component: DesignEditor,
  args: { slug: 'tc', issue: 781, frameId: 'f-mac', theme: 'light' },
  parameters: { layout: 'fullscreen' },
  render: (args) => ({
    props: args,
    template:
      '<div style="height: 100vh"><tc-design-editor [slug]="slug" [issue]="issue" [frameId]="frameId" [theme]="theme" /></div>',
  }),
};
export default meta;
type Story = StoryObj<DesignEditor>;

/** L1/L5: the frame in Правка, nothing sent yet; edits count on «Сохранить как правку». */
export const Editing: Story = { decorators: withRevisions([]) };
export const EditingDark: Story = { decorators: withRevisions([]), ...dark };
/** L6: sent, waiting for the designer; the frame is read-only and the revision can be withdrawn. */
export const Sent: Story = { decorators: withRevisions([revision('open')]) };
/** L7: the designer applied it. */
export const Applied: Story = { decorators: withRevisions([revision('applied')]) };
/** L7: the designer asked a question; «Ответить» opens the issue. */
export const Question: Story = { decorators: withRevisions([revision('question')]) };
/** L8: sent against an older head; the revision's changes are counted against the new one. */
export const Moved: Story = {
  decorators: withRevisions([
    revision('open', {
      baseSha: 'b'.repeat(40),
      ops: [{ op: 'delete', id: 'gone' }],
      words: ['Stat gone: deleted'],
    }),
  ]),
};
/** The phone: look, select and comment only. */
export const Phone: Story = { decorators: withRevisions([]), ...phone };
