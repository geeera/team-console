import type {
  DesignBoardDecisionDto,
  DesignBoardDto,
  DesignBoardFeatureDto,
  DesignBoardFrameDto,
  DesignBoardRoundDto,
  DesignBoardScreenDto,
  DesignDevice,
  DesignTheme,
} from '@shared/contracts';

/** A commit name for fixtures: 40 hex characters. */
export const BOARD_FIXTURE_SHA = 'a'.repeat(40);

/** A screenshot of a board round, named the way the Worker infers it. */
export function boardScreenOf(
  folder: string,
  device: DesignDevice | null,
  state: string,
  theme: DesignTheme | null,
  extra: Partial<DesignBoardScreenDto> = {},
): DesignBoardScreenDto {
  const file = [device ?? 'screen', state, theme].filter((part) => part !== null).join('-') + '.png';
  return {
    path: `docs/design/${folder}/${file}`,
    file,
    caption: state,
    type: 'png',
    device,
    theme,
    state,
    variant: null,
    picked: false,
    size: 120_000,
    tooLarge: false,
    ...extra,
  };
}

export function boardFrameOf(
  id: string,
  device: DesignBoardFrameDto['device'],
  state: string,
  name: string,
  themes: readonly DesignTheme[] = ['light', 'dark'],
): DesignBoardFrameDto {
  return { id, name, state, device, themes, variant: null };
}

export function boardRoundOf(
  id: string | null,
  screens: readonly DesignBoardScreenDto[],
  extra: Partial<DesignBoardRoundDto> = {},
): DesignBoardRoundDto {
  return { id, picked: null, live: false, frames: null, docInvalid: null, screens, ...extra };
}

export function boardFeatureOf(
  issue: number,
  title: string,
  rounds: readonly DesignBoardRoundDto[],
  extra: Partial<DesignBoardFeatureDto> = {},
): DesignBoardFeatureDto {
  return {
    issue,
    title,
    state: 'open',
    stamp: null,
    sha: BOARD_FIXTURE_SHA,
    ref: 'default-branch',
    links: {
      issueUrl: `https://github.com/acme/app/issues/${issue}`,
      designPr: null,
      prs: null,
    },
    rounds,
    interactive: null,
    decisions: [],
    ...extra,
  };
}

export function boardDecisionOf(
  ref: string,
  title: string,
  mentions: readonly number[] = [],
): DesignBoardDecisionDto {
  return { ref, title, url: `https://github.com/acme/app/blob/main/docs/decisions/${ref}.md`, mentions };
}

const STATES = ['loaded', 'loading', 'empty', 'error'] as const;

function pairOf(folder: string, device: DesignDevice, state: string): DesignBoardScreenDto[] {
  return [boardScreenOf(folder, device, state, 'light'), boardScreenOf(folder, device, state, 'dark')];
}

/**
 * A board with every kind of frame (#780 S5 stories and specs): one awaiting approval with a live round over an
 * older screenshot round and a decision, an open screenshot design with a picked direction, a merged one with a
 * missing phone state, a feature with no screens yet, and a decision no feature mentions.
 */
export const BOARD_FIXTURE: DesignBoardDto = {
  sha: BOARD_FIXTURE_SHA,
  loadedAt: '2026-12-07T10:15:00.000Z',
  partial: [],
  features: [
    boardFeatureOf(
      781,
      'Команда как живая схема',
      [
        boardRoundOf(null, [
          ...pairOf('781-team-graph', 'mac', 'running'),
          ...pairOf('781-team-graph', 'phone', 'running'),
        ]),
        boardRoundOf('v2', [boardScreenOf('781-team-graph/v2', 'mac', 'running', 'light')], {
          live: true,
          frames: [
            boardFrameOf('f-mac-running', 'mac', 'running', 'Идёт прогон'),
            boardFrameOf('f-mac-waiting', 'mac', 'waiting', 'Ждёт вас'),
            boardFrameOf('f-phone-running', 'phone', 'running', 'Идёт прогон'),
          ],
        }),
      ],
      {
        stamp: 'awaiting',
        decisions: ['0010-console-orchestration'],
        links: {
          issueUrl: 'https://github.com/acme/app/issues/781',
          designPr: { number: 1149, url: 'https://github.com/acme/app/pull/1149' },
          prs: [{ number: 1160, state: 'merged' }],
        },
      },
    ),
    boardFeatureOf(
      688,
      'Настройки › Команда',
      [
        boardRoundOf(
          'v1',
          [
            ...STATES.flatMap((state) => pairOf('688-settings-team/v1', 'mac', state)),
            ...STATES.slice(0, 2).flatMap((state) => pairOf('688-settings-team/v1', 'phone', state)),
            boardScreenOf('688-settings-team/v1', 'mac', 'loaded', 'light', {
              variant: 'paper',
              picked: true,
            }),
          ],
          { picked: 'paper' },
        ),
      ],
      { decisions: ['0010-console-orchestration'] },
    ),
    boardFeatureOf(
      277,
      'Просмотр дизайна',
      [
        boardRoundOf(null, [
          ...pairOf('277-viewer', 'mac', 'list'),
          boardScreenOf('277-viewer', null, 'overview', null),
        ]),
      ],
      { state: 'closed', stamp: 'merged' },
    ),
    boardFeatureOf(1042, 'Старт и стоп', [], { stamp: 'approved' }),
  ],
  decisions: [
    boardDecisionOf('0010-console-orchestration', 'Оркестрация в консоли', [688, 781]),
    boardDecisionOf('0006-console-source-of-truth', 'Консоль как источник правды'),
  ],
};
