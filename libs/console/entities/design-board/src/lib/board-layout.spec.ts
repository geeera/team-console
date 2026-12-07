import type { DesignBoardDto } from '@shared/contracts';
import {
  BOARD_MAX_COLUMNS,
  boardLayoutOf,
  boardOrderOf,
  intersects,
  unionOf,
  type BoardLayoutOptions,
  type FrameLayout,
  type SlotLayout,
} from './board-layout';
import {
  BOARD_FIXTURE,
  boardDecisionOf,
  boardFeatureOf,
  boardFrameOf,
  boardRoundOf,
  boardScreenOf,
} from './design-board.fixture';

const OPTIONS: BoardLayoutOptions = {
  themeMode: 'light',
  expanded: new Set(),
  filter: 'all',
  shelfWidth: 9600,
};

function frameOf(layout: { readonly frames: readonly FrameLayout[] }, issue: number): FrameLayout {
  const frame = layout.frames.find((item) => item.feature.issue === issue);
  if (frame === undefined) throw new Error(`no frame #${issue}`);
  return frame;
}

function slotsOf(frame: FrameLayout): readonly SlotLayout[] {
  return frame.rounds.flatMap((round) => round.slots);
}

function boardWith(
  features: DesignBoardDto['features'],
  decisions: DesignBoardDto['decisions'] = [],
): DesignBoardDto {
  return { ...BOARD_FIXTURE, features, decisions };
}

describe('boardOrderOf', () => {
  it('puts awaiting approval first, then open, approved and merged, the newest issue first in each', () => {
    const order = boardOrderOf([
      boardFeatureOf(10, 'merged', [], { stamp: 'merged' }),
      boardFeatureOf(11, 'open', []),
      boardFeatureOf(12, 'approved', [], { stamp: 'approved' }),
      boardFeatureOf(13, 'open newer', []),
      boardFeatureOf(5, 'awaiting', [], { stamp: 'awaiting' }),
    ]).map((feature) => feature.issue);
    expect(order).toEqual([5, 13, 11, 12, 10]);
  });
});

describe('boardLayoutOf', () => {
  it('lays a frame out as device rows × state columns, the Mac row above the iPhone row', () => {
    const frame = frameOf(boardLayoutOf(BOARD_FIXTURE, OPTIONS), 688);
    const round = frame.rounds[0];
    expect(round?.columns.map((column) => column.label)).toEqual([
      'loaded',
      'loading',
      'empty',
      'error',
      'loaded',
    ]);
    expect(round?.rows.map((row) => row.device)).toEqual(['mac', 'phone']);
    const loadedMac = round?.slots.find((slot) => slot.column === 'loaded' && slot.device === 'mac');
    const loadedPhone = round?.slots.find((slot) => slot.column === 'loaded' && slot.device === 'phone');
    expect(loadedMac?.y).toBeLessThan(loadedPhone?.y ?? 0);
  });

  it('leaves an empty slot where a state has no screen on a device, so the columns never shift', () => {
    const round = frameOf(boardLayoutOf(BOARD_FIXTURE, OPTIONS), 688).rounds[0];
    const emptyPhone = round?.slots.find((slot) => slot.column === 'empty' && slot.device === 'phone');
    expect(emptyPhone?.front).toBeNull();
    const emptyMac = round?.slots.find((slot) => slot.column === 'empty' && slot.device === 'mac');
    const centre = (slot: SlotLayout | undefined): number => (slot?.x ?? 0) + (slot?.w ?? 0) / 2;
    expect(centre(emptyPhone)).toBe(centre(emptyMac));
  });

  it('draws one theme on top and stacks the other behind it in «Оба»', () => {
    const light = slotsOf(frameOf(boardLayoutOf(BOARD_FIXTURE, OPTIONS), 688))[0];
    expect(light?.front?.theme).toBe('light');
    expect(light?.back).toBeNull();
    const both = slotsOf(frameOf(boardLayoutOf(BOARD_FIXTURE, { ...OPTIONS, themeMode: 'both' }), 688))[0];
    expect(both?.front?.theme).toBe('light');
    expect(both?.back?.theme).toBe('dark');
  });

  it('shows the other theme, marked as a fallback, when the chosen one does not exist', () => {
    const board = boardWith([
      boardFeatureOf(5, 'One theme', [
        boardRoundOf(null, [boardScreenOf('5-one', 'mac', 'loaded', 'light')]),
      ]),
    ]);
    const slot = slotsOf(frameOf(boardLayoutOf(board, { ...OPTIONS, themeMode: 'dark' }), 5))[0];
    expect(slot?.front?.theme).toBe('light');
    expect(slot?.isFallback).toBe(true);
  });

  it('puts a screen of no known device in its own «Экраны» row', () => {
    const round = frameOf(boardLayoutOf(BOARD_FIXTURE, OPTIONS), 277).rounds[0];
    expect(round?.rows.map((row) => row.device)).toEqual(['mac', 'other']);
    const other = round?.slots.find((slot) => slot.device === 'other' && slot.front !== null);
    expect(other?.front?.kind === 'screen' && other.front.screen.state).toBe('overview');
  });

  it('wraps a frame into another band past the column limit instead of growing sideways', () => {
    const states = Array.from({ length: BOARD_MAX_COLUMNS + 2 }, (_, i) => `state-${i}`);
    const board = boardWith([
      boardFeatureOf(9, 'Many', [
        boardRoundOf(
          null,
          states.map((state) => boardScreenOf('9-many', 'mac', state, 'light')),
        ),
      ]),
    ]);
    const round = frameOf(boardLayoutOf(board, OPTIONS), 9).rounds[0];
    const first = round?.columns[0];
    const wrapped = round?.columns[BOARD_MAX_COLUMNS];
    expect(wrapped?.x).toBe(first?.x);
    expect(wrapped?.y).toBeGreaterThan(first?.y ?? 0);
    expect(round?.rows).toHaveLength(2);
  });

  describe('rounds', () => {
    it('shows the newest round and folds the older ones into the stack', () => {
      const frame = frameOf(boardLayoutOf(BOARD_FIXTURE, OPTIONS), 781);
      expect(frame.rounds).toHaveLength(1);
      expect(frame.rounds[0]?.round.id).toBe('v2');
      expect(frame.rounds[0]?.number).toBe(2);
      expect(frame.hiddenRounds).toBe(1);
      expect(frame.isLive).toBe(true);
    });

    it('fans the rounds out, newest on top, when the feature is expanded', () => {
      const frame = frameOf(boardLayoutOf(BOARD_FIXTURE, { ...OPTIONS, expanded: new Set([781]) }), 781);
      expect(frame.isExpanded).toBe(true);
      expect(frame.hiddenRounds).toBe(0);
      expect(frame.rounds.map((round) => round.number)).toEqual([2, 1]);
      expect(frame.rounds[1]?.y).toBeGreaterThan((frame.rounds[0]?.y ?? 0) + (frame.rounds[0]?.h ?? 0));
    });

    it('marks the picked direction «Выбрано» and nothing else', () => {
      const round = frameOf(boardLayoutOf(BOARD_FIXTURE, OPTIONS), 688).rounds[0];
      expect(round?.columns.filter((column) => column.isPicked).map((column) => column.variant)).toEqual([
        'paper',
      ]);
      expect(round?.slots.filter((slot) => slot.isPicked)).toHaveLength(2);
    });

    it('draws a live round from its frames, each with the round screenshot of its state as the snapshot', () => {
      const round = frameOf(boardLayoutOf(BOARD_FIXTURE, OPTIONS), 781).rounds[0];
      expect(round?.isLive).toBe(true);
      expect(round?.columns.map((column) => column.label)).toEqual(['Идёт прогон', 'Ждёт вас']);
      const running = round?.slots.find((slot) => slot.column === 'running' && slot.device === 'mac');
      expect(running?.front).toMatchObject({ kind: 'live', theme: 'light', frame: { id: 'f-mac-running' } });
      expect(running?.front?.kind === 'live' && running.front.snapshot?.file).toBe('mac-running-light.png');
      const waiting = round?.slots.find((slot) => slot.column === 'waiting' && slot.device === 'mac');
      expect(waiting?.front?.kind === 'live' && waiting.front.snapshot).toBeNull();
    });

    it('puts a custom-sized live frame in the «Экраны» row', () => {
      const board = boardWith([
        boardFeatureOf(6, 'Custom', [
          boardRoundOf('v1', [], {
            live: true,
            frames: [boardFrameOf('f-wide', { w: 1920, h: 1080 }, 'wide', 'Широкий')],
          }),
        ]),
      ]);
      expect(frameOf(boardLayoutOf(board, OPTIONS), 6).rounds[0]?.rows.map((row) => row.device)).toEqual([
        'other',
      ]);
    });
  });

  it('gives a feature with no screens an empty frame', () => {
    const frame = frameOf(boardLayoutOf(BOARD_FIXTURE, OPTIONS), 1042);
    expect(frame.rounds).toEqual([]);
    expect(frame.screenCount).toBe(0);
    expect(frame.w).toBeGreaterThan(0);
  });

  describe('decisions', () => {
    it('pins a decision card to the first frame in board order that mentions it, with a thread to the others', () => {
      const layout = boardLayoutOf(BOARD_FIXTURE, OPTIONS);
      const card = layout.decisions.find((item) => item.decision.ref === '0010-console-orchestration');
      expect(card?.issue).toBe(781);
      const frame781 = frameOf(layout, 781);
      expect(card?.x).toBeGreaterThan(frame781.x);
      expect((card?.x ?? 0) + (card?.w ?? 0)).toBeLessThanOrEqual(frame781.x + frame781.w);
      expect(layout.threads.map((thread) => thread.key)).toEqual(['0010-console-orchestration:688']);
      expect(layout.threads[0]?.d).toMatch(/^M [\d.]+ [\d.]+ C /);
    });

    it('stacks unmentioned decisions in the «Решения» column right of every frame', () => {
      const layout = boardLayoutOf(BOARD_FIXTURE, OPTIONS);
      const loose = layout.decisions.filter((item) => item.issue === null);
      expect(loose.map((item) => item.decision.ref)).toEqual(['0006-console-source-of-truth']);
      const rightmost = Math.max(...layout.frames.map((frame) => frame.x + frame.w));
      expect(layout.decisionsColumn?.x).toBeGreaterThan(rightmost);
      expect(layout.bounds.w).toBe((layout.decisionsColumn?.x ?? 0) + (layout.decisionsColumn?.w ?? 0));
    });

    it('ignores a mention of a decision the board does not list', () => {
      const board = boardWith([boardFeatureOf(5, 'Lonely', [], { decisions: ['0099-gone'] })]);
      const layout = boardLayoutOf(board, OPTIONS);
      expect(layout.decisions).toEqual([]);
      expect(layout.threads).toEqual([]);
    });

    it('lays out decisions alone when no feature has a design (spec C5)', () => {
      const layout = boardLayoutOf(boardWith([], [boardDecisionOf('0001-a', 'A')]), OPTIONS);
      expect(layout.frames).toEqual([]);
      expect(layout.decisionsColumn?.x).toBe(0);
      expect(layout.decisions).toHaveLength(1);
    });
  });

  describe('shelves', () => {
    it('starts a new shelf when the next frame would pass the shelf width', () => {
      const wide = boardLayoutOf(BOARD_FIXTURE, OPTIONS);
      expect(new Set(wide.frames.map((frame) => frame.y)).size).toBe(1);
      const narrow = boardLayoutOf(BOARD_FIXTURE, { ...OPTIONS, shelfWidth: 2000 });
      expect(narrow.frames.every((frame) => frame.x === 0)).toBe(true);
      const ys = narrow.frames.map((frame) => frame.y);
      expect([...ys].sort((a, b) => a - b)).toEqual(ys);
      for (let i = 1; i < narrow.frames.length; i += 1) {
        const above = narrow.frames[i - 1];
        expect(narrow.frames[i]?.y).toBeGreaterThanOrEqual((above?.y ?? 0) + (above?.h ?? 0));
      }
    });

    it('never lets two frames overlap', () => {
      for (const shelfWidth of [2000, 5200, 9600]) {
        const { frames } = boardLayoutOf(BOARD_FIXTURE, { ...OPTIONS, shelfWidth });
        for (const a of frames) {
          for (const b of frames) {
            if (a !== b) expect(intersects(a, b)).toBe(false);
          }
        }
      }
    });

    it('keeps every other frame in place when a screen is added to one (the layout is stable)', () => {
      const before = boardLayoutOf(BOARD_FIXTURE, OPTIONS);
      const [first, ...rest] = BOARD_FIXTURE.features;
      if (first === undefined) throw new Error('fixture');
      const grown = {
        ...first,
        rounds: [
          ...first.rounds.slice(0, -1),
          {
            ...boardRoundOf('v2', []),
            ...first.rounds.at(-1),
            frames: [
              ...(first.rounds.at(-1)?.frames ?? []),
              boardFrameOf('f-mac-failed', 'mac', 'failed', 'Сбой'),
            ],
          },
        ],
      };
      const after = boardLayoutOf({ ...BOARD_FIXTURE, features: [grown, ...rest] }, OPTIONS);
      expect(frameOf(after, 781).rounds[0]?.columns).toHaveLength(3);
      for (const frame of before.frames.filter((item) => item.feature.issue !== 781)) {
        const moved = frameOf(after, frame.feature.issue);
        expect({ x: moved.x, y: moved.y }).toEqual({ x: frame.x, y: frame.y });
      }
    });

    it('gives the same rectangles for the same board', () => {
      expect(boardLayoutOf(BOARD_FIXTURE, OPTIONS)).toEqual(boardLayoutOf(BOARD_FIXTURE, OPTIONS));
    });
  });

  it('dims frames the filter leaves out, and keeps them in place', () => {
    const all = boardLayoutOf(BOARD_FIXTURE, OPTIONS);
    const waiting = boardLayoutOf(BOARD_FIXTURE, { ...OPTIONS, filter: 'waiting' });
    expect(waiting.frames.filter((frame) => !frame.isDimmed).map((frame) => frame.feature.issue)).toEqual([
      781,
    ]);
    expect(waiting.frames.map((frame) => [frame.x, frame.y])).toEqual(
      all.frames.map((frame) => [frame.x, frame.y]),
    );
    const merged = boardLayoutOf(BOARD_FIXTURE, { ...OPTIONS, filter: 'merged' });
    expect(merged.frames.filter((frame) => !frame.isDimmed).map((frame) => frame.feature.issue)).toEqual([
      277,
    ]);
    const inWork = boardLayoutOf(BOARD_FIXTURE, { ...OPTIONS, filter: 'inWork' });
    expect(inWork.frames.filter((frame) => frame.isDimmed).map((frame) => frame.feature.issue)).toEqual([
      277,
    ]);
  });

  it('gives every slot a key that holds across reads and themes', () => {
    const light = slotsOf(frameOf(boardLayoutOf(BOARD_FIXTURE, OPTIONS), 688)).map((slot) => slot.key);
    const dark = slotsOf(frameOf(boardLayoutOf(BOARD_FIXTURE, { ...OPTIONS, themeMode: 'dark' }), 688)).map(
      (slot) => slot.key,
    );
    expect(light).toEqual(dark);
    expect(new Set(light).size).toBe(light.length);
    expect(light[0]).toBe('688:v1:loaded:mac');
  });
});

describe('unionOf', () => {
  it('bounds the rectangles, and is null for none', () => {
    expect(unionOf([])).toBeNull();
    expect(
      unionOf([
        { x: 10, y: 20, w: 5, h: 5 },
        { x: 0, y: 30, w: 4, h: 10 },
      ]),
    ).toEqual({ x: 0, y: 20, w: 15, h: 20 });
  });
});
