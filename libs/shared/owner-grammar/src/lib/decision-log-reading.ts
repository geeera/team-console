import type { AnswerCommand } from '@shared/contracts';
import { DONE_MARKER } from './answer-comment';
import { isAnswerCommand } from './answers';
import { indexedCommandLines } from './commands';
import {
  ownerDecisionHeadOf,
  ownerDecisionOf,
  startsLikeDecisionHead,
  type OwnerDecisionHead,
  type OwnerDecisionReading,
} from './decision-comment';
import { pyStrip } from './python-text';

/**
 * How the decision log (#1327) reads one GitHub comment as an owner answer, in every form an answer has taken. Syntax
 * only: whether the comment is the owner's, unedited and the first decision of its revision is the caller's to judge
 * from outside the bytes (#1402). Every GitHub-mode reader (the webhook capture, the import) calls this one function.
 *
 * - `decision`: the console's option-card record (`ownerDecisionOf`, unchanged).
 * - `head-only`: a `/<command> — owner (date, channel): «words» note` head with no record: the hub's form, for any
 *   answer command (the hub writes `/reject — owner (…)` too).
 * - `legacy`: the console's or the plugin's `answerComment` bytes, read by their `_Answered by the owner in the …_`
 *   trailer, and the `done` report.
 * - `plain`: a command line the owner typed on GitHub (`/approve why`).
 * - `invalid`: a decision record or head that breaks a rule; never guessed into another form.
 * - `none`: no owner command line (quoted, in code, behind a team note header), or a command that is no answer
 *   (`/resume`).
 */
export type OwnerAnswerReading =
  | { readonly kind: 'none' }
  | Extract<OwnerDecisionReading, { readonly kind: 'invalid' }>
  | Extract<OwnerDecisionReading, { readonly kind: 'decision' }>
  | (OwnerDecisionHead & { readonly kind: 'head-only'; readonly command: AnswerCommand })
  | {
      readonly kind: 'legacy';
      readonly command: AnswerCommand;
      readonly text: string;
      readonly ownerSaid: string;
      readonly channel: LegacyAnswerChannel;
    }
  | { readonly kind: 'plain'; readonly command: AnswerCommand; readonly text: string };

/** Where an `answerComment` says it was given (`answerComment`'s `CHANNEL_NAMES`). */
export type LegacyAnswerChannel = 'team console' | 'team chat';

const TRAILER = /^_Answered by the owner in the (team console|team chat): «(.*)»_$/su;
const DONE_LEAD = '**The owner reports this done.**';

function linesOf(body: string): string[] {
  return body.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

/** The first `_Answered by the owner …_` trailer at or after line `from`, or `null`. Words run to the last `»`. */
function trailerOf(
  lines: readonly string[],
  from: number,
): { readonly ownerSaid: string; readonly channel: LegacyAnswerChannel } | null {
  for (const line of lines.slice(from)) {
    const match = TRAILER.exec(line.trimEnd());
    if (match !== null) {
      return { channel: match[1] === 'team chat' ? 'team chat' : 'team console', ownerSaid: match[2] ?? '' };
    }
  }
  return null;
}

/**
 * The `done` report `answerComment` writes: the marker alone on the first line, the lead and the owner's text on the
 * second, the trailer below. Read before the command lines, since the marker makes the body a team note to them.
 */
function doneReportOf(lines: readonly string[]): OwnerAnswerReading | null {
  const lead = lines[1] ?? '';
  if (lines[0]?.trimEnd() !== DONE_MARKER || !lead.startsWith(DONE_LEAD)) {
    return null;
  }
  const trailer = trailerOf(lines, 2);
  return trailer === null
    ? null
    : { kind: 'legacy', command: 'done', text: pyStrip(lead.slice(DONE_LEAD.length)), ...trailer };
}

export function ownerAnswerReadingOf(body: string): OwnerAnswerReading {
  const decision = ownerDecisionOf(body);
  if (decision.kind === 'decision' || decision.kind === 'invalid') {
    return decision;
  }
  if (decision.kind === 'head-only') {
    return { ...decision, command: 'approve' };
  }
  const lines = linesOf(body);
  const done = doneReportOf(lines);
  if (done !== null) {
    return done;
  }
  const first = indexedCommandLines(body)[0];
  if (first === undefined || !isAnswerCommand(first.command)) {
    return { kind: 'none' };
  }
  const { command, text } = first;
  if (startsLikeDecisionHead(text)) {
    const head = ownerDecisionHeadOf(text);
    return head === null ? { kind: 'invalid', reason: 'head' } : { kind: 'head-only', command, ...head };
  }
  const trailer = trailerOf(lines, first.line + 1);
  return trailer === null ? { kind: 'plain', command, text } : { kind: 'legacy', command, text, ...trailer };
}
