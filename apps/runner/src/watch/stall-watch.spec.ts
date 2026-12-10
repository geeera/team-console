import {
  FINAL_MARKERS,
  NUDGE_BACKOFF_MINUTES,
  nextSilenceCheckMsOf,
  nudgeBackoffMsOf,
  stallDecisionOf,
  type StallDecision,
  type StallInput,
} from './stall-watch';

const MINUTE = 60_000;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const settings = { silentMinutes: 10, stallMinutes: 20, maxNudges: 2 };

const input = (overrides: Partial<StallInput>): StallInput => ({
  kind: 'orchestrate',
  exited: false,
  result: null,
  lastLineAt: NOW,
  now: NOW,
  nudges: 0,
  silentNoticed: false,
  settings,
  ...overrides,
});

const withMarker = { isError: false, text: 'Dispatched two items.\nnext: children' };
const withoutMarker = { isError: false, text: 'Waiting for CI to finish.' };

describe('stallDecisionOf (#1320 S2)', () => {
  describe('a process that exited', () => {
    it.each<[string, Partial<StallInput>, StallDecision]>([
      ['with the marker', { result: withMarker }, 'none'],
      ['without the marker, nudges left', { result: withoutMarker }, 'nudge'],
      ['without the marker, one nudge left', { result: withoutMarker, nudges: 1 }, 'nudge'],
      ['without the marker, nudges spent', { result: withoutMarker, nudges: 2 }, 'escalate'],
      [
        'without the marker, maxNudges 0',
        { result: withoutMarker, settings: { ...settings, maxNudges: 0 } },
        'escalate',
      ],
      ['with an error result', { result: { isError: true, text: 'boom' } }, 'none'],
      ['with no result (a crash)', { result: null }, 'none'],
      ['a task without any marker', { kind: 'task', result: withoutMarker }, 'none'],
      ['a review without any marker', { kind: 'review', result: withoutMarker }, 'none'],
      ['a slot job without any marker', { kind: 'slot-dev', result: withoutMarker }, 'none'],
      ['a kind named like a prototype member', { kind: 'constructor', result: withoutMarker }, 'none'],
      [
        'with the marker on a line before the last',
        { result: { isError: false, text: 'next: done\nand one more line' } },
        'nudge',
      ],
      [
        'long after its last line: silence is not judged once exited',
        { result: withMarker, lastLineAt: NOW - 60 * MINUTE },
        'none',
      ],
    ])('%s → %s', (_label, overrides, expected) => {
      expect(stallDecisionOf(input({ exited: true, ...overrides }))).toBe(expected);
    });
  });

  describe('a live process', () => {
    it.each<[string, Partial<StallInput>, StallDecision]>([
      ['that just printed', {}, 'none'],
      ['silent just under the notice', { lastLineAt: NOW - 10 * MINUTE + 1 }, 'none'],
      ['silent for the notice', { lastLineAt: NOW - 10 * MINUTE }, 'notice-silent'],
      ['silent, already reported', { lastLineAt: NOW - 15 * MINUTE, silentNoticed: true }, 'none'],
      ['silent for the stall', { lastLineAt: NOW - 20 * MINUTE, silentNoticed: true }, 'kill-and-nudge'],
      [
        'silent for the stall, never reported (a late timer)',
        { lastLineAt: NOW - 25 * MINUTE },
        'kill-and-nudge',
      ],
      ['silent for the stall, nudges spent', { lastLineAt: NOW - 20 * MINUTE, nudges: 2 }, 'escalate'],
      [
        'silent for the stall, maxNudges 0',
        { lastLineAt: NOW - 20 * MINUTE, settings: { ...settings, maxNudges: 0 } },
        'escalate',
      ],
      [
        'silent after its result (waiting on background work)',
        { lastLineAt: NOW - 30 * MINUTE, result: withoutMarker },
        'none',
      ],
      [
        'a task silent for the stall: silence is judged for every kind',
        { kind: 'task', lastLineAt: NOW - 20 * MINUTE },
        'kill-and-nudge',
      ],
    ])('%s → %s', (_label, overrides, expected) => {
      expect(stallDecisionOf(input(overrides))).toBe(expected);
    });
  });

  it('judges orchestrate by its exact `next:` last line and no other kind', () => {
    expect(Object.keys(FINAL_MARKERS)).toEqual(['orchestrate']);
    expect(FINAL_MARKERS.orchestrate?.('done\nnext: review\n')).toBe(true);
    expect(FINAL_MARKERS.orchestrate?.('next: maybe')).toBe(false);
  });
});

describe('nudgeBackoffMsOf', () => {
  it('waits 2 then 5 minutes, and the last wait for any later nudge', () => {
    expect(NUDGE_BACKOFF_MINUTES).toEqual([2, 5]);
    expect([1, 2, 3, 4].map(nudgeBackoffMsOf)).toEqual([2, 5, 5, 5].map((minutes) => minutes * MINUTE));
    expect(nudgeBackoffMsOf(0)).toBe(2 * MINUTE);
  });
});

describe('nextSilenceCheckMsOf', () => {
  it('waits until the next threshold the silence can cross', () => {
    expect(nextSilenceCheckMsOf(input({}))).toBe(10 * MINUTE);
    expect(nextSilenceCheckMsOf(input({ lastLineAt: NOW - 4 * MINUTE }))).toBe(6 * MINUTE);
    expect(nextSilenceCheckMsOf(input({ lastLineAt: NOW - 12 * MINUTE, silentNoticed: true }))).toBe(
      8 * MINUTE,
    );
  });

  it('never asks for less than a second', () => {
    expect(nextSilenceCheckMsOf(input({ lastLineAt: NOW - 40 * MINUTE }))).toBe(1_000);
    expect(nextSilenceCheckMsOf(input({ lastLineAt: NOW + 60 * MINUTE }))).toBe(70 * MINUTE);
  });
});
