import type { EnrolmentIntentDto, RunnerProjectScope } from '@shared/contracts';

/** The four steps of the sheet (spec §0.3); the end states belong to the step they ended on. */
export type WizardStep = 'params' | 'command' | 'confirm' | 'online';
export const WIZARD_STEPS: readonly WizardStep[] = ['params', 'command', 'confirm', 'online'];

/** Why a request ended without a runner: each offers «Новая команда». */
export type WizardEnd = 'expired' | 'withdrawn' | 'rejected';

/** Owner decision 4: the Claude sign-in sits between the approval and the first signal. */
export const SLOW_AFTER_MS = 5 * 60_000;
/**
 * #878 mis-click guard: a poll can swap «Отозвать запрос» for «Подтвердить» in the same footer spot, and a re-read
 * can swap the fingerprint under the cursor. Approve ignores clicks this long after either, so a click aimed at the
 * old content never approves a code nobody compared.
 */
export const APPROVE_ARM_MS = 1_000;
/** The countdown is a display: it moves once a minute and is never a live region. */
export const COUNTDOWN_TICK_MS = 60_000;

/** What the sheet closes with, for the page to act on (the wizard never imports another feature). */
export type AddRunnerOutcome =
  | { readonly kind: 'closed'; readonly enrolled: boolean }
  | {
      readonly kind: 'code';
      readonly name: string;
      readonly projectScope: RunnerProjectScope;
      readonly allowedProjects: readonly string[];
    }
  | { readonly kind: 'pick-projects'; readonly runnerId: string };

/** «7K2Q-M9XD» as a screen reader should compare it: «7 K 2 Q, дефис, M 9 X D». */
export function fingerprintSpokenOf(fingerprint: string, dashWord: string): string {
  return fingerprint
    .split('-')
    .map((half) => half.split('').join(' '))
    .join(`, ${dashWord}, `);
}

/** «Германия (DE)» in the UI language; `null` when the edge named no country or the name is unknown. */
export function countryLabelOf(code: string | null, lang: string): string | null {
  if (code === null) {
    return null;
  }
  try {
    const name = new Intl.DisplayNames([lang], { type: 'region' }).of(code);
    return name === undefined || name === code ? code : `${name} (${code})`;
  } catch {
    // A runtime without DisplayNames still shows the code the edge gave.
    return code;
  }
}

/** Whole minutes left, rounded up, never below zero. */
export function minutesLeftOf(expiresAt: string, now: number): number {
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 60_000));
}

/** Whether the intent asks for a decision: a bound machine, still within its ten minutes. */
export function isAwaitingApproval(intent: EnrolmentIntentDto | null): intent is EnrolmentIntentDto & {
  readonly fingerprint: string;
} {
  return intent !== null && intent.state === 'bound' && intent.fingerprint !== null;
}
