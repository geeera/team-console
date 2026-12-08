import { isStepNext, type StepNext } from '@shared/contracts';

/**
 * What an `orchestrate` step asks the console for next (#1035, ADR 0010 decision 2): the exact last non-empty line of
 * its final message, `next: <value>`, as the plugin's run protocol writes it. Anything else sets nothing, and the
 * console then reads the step as `next-missing` (it waits for the owner rather than re-step). An older runner drops a
 * value it does not know, `blocked` (#1126) included, so such a step waits as `next-missing` too.
 */
const STEP_NEXT_LINE = /^next: ([a-z]+)$/;

export function stepNextLineOf(text: string): StepNext | null {
  const lines = text.split('\n').map((line) => line.trim());
  const last = lines.filter((line) => line.length > 0).at(-1);
  const value = last === undefined ? undefined : STEP_NEXT_LINE.exec(last)?.[1];
  return isStepNext(value) ? value : null;
}

/** `{next}` for a finished `orchestrate` job whose final message ends with a valid line; empty for every other kind. */
export function stepNextMetricOf(kind: string, text: string): { readonly next?: StepNext } {
  if (kind !== 'orchestrate') {
    return {};
  }
  const next = stepNextLineOf(text);
  return next === null ? {} : { next };
}
