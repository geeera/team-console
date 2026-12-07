import { BOARD_FIXTURE, boardFeatureOf, boardRoundOf, boardScreenOf } from './design-board.fixture';
import { designBoardOf } from './design-board.model';

/** The board as it travels: JSON, so the checker sees exactly what the Worker sends. */
function wire(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

describe('designBoardOf', () => {
  it('accepts the read model as the Worker sends it', () => {
    expect(designBoardOf(wire(BOARD_FIXTURE))).toEqual(BOARD_FIXTURE);
  });

  it.each([
    ['not an object', 'board'],
    ['a bad sha', { ...BOARD_FIXTURE, sha: 'main' }],
    ['no features list', { ...BOARD_FIXTURE, features: null }],
    ['no decisions list', { ...BOARD_FIXTURE, decisions: {} }],
    ['no partial list', { ...BOARD_FIXTURE, partial: 'tree' }],
    ['no load time', { ...BOARD_FIXTURE, loadedAt: 7 }],
  ])('refuses a body with %s', (_, body) => {
    expect(designBoardOf(wire(body))).toBeNull();
  });

  it('drops a feature, screen or decision that fails the check instead of the board', () => {
    const outside = boardScreenOf('5-x', 'mac', 'loaded', 'light', { path: '../secrets.png' });
    const kept = boardScreenOf('5-x', 'mac', 'empty', 'light');
    const body = {
      ...BOARD_FIXTURE,
      features: [
        boardFeatureOf(5, 'Five', [boardRoundOf(null, [outside, kept])]),
        { ...boardFeatureOf(6, 'Six', []), issue: -6 },
        {
          ...boardFeatureOf(7, 'Seven', []),
          links: { issueUrl: 'javascript:alert(1)', designPr: null, prs: null },
        },
      ],
      decisions: [
        { ref: '0001-a', title: 'A', url: 'https://evil.example/0001', mentions: [] },
        {
          ref: '0002-b',
          title: 'B',
          url: 'https://github.com/acme/app/blob/main/docs/decisions/0002-b.md',
          mentions: [5],
        },
      ],
      partial: ['tree', 'something-new'],
    };
    const board = designBoardOf(wire(body));
    expect(board?.features.map((feature) => feature.issue)).toEqual([5]);
    expect(board?.features[0]?.rounds[0]?.screens.map((screen) => screen.file)).toEqual([kept.file]);
    expect(board?.decisions.map((decision) => decision.ref)).toEqual(['0002-b']);
    expect(board?.partial).toEqual(['tree']);
  });

  it('drops a round whose live frames have a size outside the limits, keeps its valid siblings', () => {
    const round = boardRoundOf('v1', [], {
      live: true,
      frames: [
        { id: 'f-ok', name: 'Ok', state: 'ok', device: { w: 800, h: 600 }, themes: ['light'], variant: null },
        {
          id: 'f-huge',
          name: 'Huge',
          state: 'huge',
          device: { w: 99_999, h: 600 },
          themes: ['light'],
          variant: null,
        },
        { id: 'f-none', name: 'None', state: 'none', device: 'mac', themes: [], variant: null },
      ],
    });
    const board = designBoardOf(wire({ ...BOARD_FIXTURE, features: [boardFeatureOf(5, 'Five', [round])] }));
    expect(board?.features[0]?.rounds[0]?.frames?.map((frame) => frame.id)).toEqual(['f-ok']);
  });

  it('reads a live round with no valid frame as screenshots', () => {
    const round = {
      ...boardRoundOf('v1', [boardScreenOf('5-x/v1', 'mac', 'loaded', 'light')], { live: true }),
      frames: [{ id: 'f-bad', name: 'Bad', state: 'bad', device: 'tv', themes: ['light'], variant: null }],
    };
    const feature = { ...boardFeatureOf(5, 'Five', []), rounds: [round] };
    const board = designBoardOf(wire({ ...BOARD_FIXTURE, features: [feature] }));
    expect(board?.features[0]?.rounds[0]?.frames).toBeNull();
    expect(board?.features[0]?.rounds[0]?.live).toBe(true);
  });

  it('keeps the refusal reason of an invalid live document', () => {
    const round = boardRoundOf('v1', [], {
      live: true,
      docInvalid: { code: 'unknown-component', path: 'frames[0].root', detail: 'Foo', value: 'Foo' },
    });
    const board = designBoardOf(wire({ ...BOARD_FIXTURE, features: [boardFeatureOf(5, 'Five', [round])] }));
    expect(board?.features[0]?.rounds[0]?.docInvalid).toEqual({
      code: 'unknown-component',
      path: 'frames[0].root',
      detail: 'Foo',
      value: 'Foo',
    });
  });

  it('drops linked pull requests of an unknown state and an interactive outside docs/design', () => {
    const feature = {
      ...boardFeatureOf(5, 'Five', []),
      links: {
        issueUrl: 'https://github.com/acme/app/issues/5',
        designPr: null,
        prs: [
          { number: 9, state: 'merged' },
          { number: 10, state: 'reverted' },
        ],
      },
      interactive: { path: 'src/app.html', url: 'https://github.com/acme/app/blob/main/src/app.html' },
    };
    const board = designBoardOf(wire({ ...BOARD_FIXTURE, features: [feature] }));
    expect(board?.features[0]?.links.prs).toEqual([{ number: 9, state: 'merged' }]);
    expect(board?.features[0]?.interactive).toBeNull();
  });
});
