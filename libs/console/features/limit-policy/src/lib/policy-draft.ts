import {
  limitCapOf,
  LIMIT_POLICY_SESSIONS_MAX,
  type LimitPolicyDto,
  type LimitsRunnerDto,
} from '@shared/contracts';

/**
 * The editor's copy of the rule (#1326 UX §8): boundaries as typed (a half-typed or out-of-range one is still the
 * owner's text), sessions as numbers (the stepper keeps them in 0…10).
 */
export interface PolicyDraft {
  readonly enabled: boolean;
  readonly boundaries: readonly string[];
  readonly sessions: readonly number[];
  readonly warning: number;
}

/** A field the editor names: `boundary-0`, `sessions-1`, `warning`. */
export type DraftField = `boundary-${number}` | `sessions-${number}` | 'warning';

/** One inline message (UX §8.2) as a translation key with its parameters. */
export interface DraftError {
  readonly field: DraftField;
  readonly key: string;
  readonly params: Readonly<Record<string, number>>;
}

const WHOLE_PERCENT = /^[0-9]{1,2}$/;

export function draftOf(policy: LimitPolicyDto): PolicyDraft {
  return {
    enabled: policy.enabled,
    boundaries: policy.tiers.map((tier) => String(tier.belowPercent)),
    sessions: policy.tiers.map((tier) => tier.sessions),
    warning: policy.statusOnly.allowedWarning,
  };
}

function boundaryOf(text: string): number | null {
  const trimmed = text.trim();
  if (!WHOLE_PERCENT.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  return value >= 1 && value <= 99 ? value : null;
}

/** Every rule of §8.2 the draft breaks, in reading order; the first one is where focus goes on save. */
export function draftErrorsOf(draft: PolicyDraft): readonly DraftError[] {
  const errors: DraftError[] = [];
  draft.boundaries.forEach((text, index) => {
    const value = boundaryOf(text);
    const before = index === 0 ? null : boundaryOf(draft.boundaries[index - 1] ?? '');
    if (value === null) {
      errors.push({ field: `boundary-${index}`, key: 'limits.policy.error.boundary', params: {} });
    } else if (before !== null && value <= before) {
      errors.push({ field: `boundary-${index}`, key: 'limits.policy.error.order', params: { n: before } });
    }
    const sessions = draft.sessions[index] ?? 0;
    const above = index === 0 ? null : (draft.sessions[index - 1] ?? 0);
    if (!Number.isSafeInteger(sessions) || sessions < 0 || sessions > LIMIT_POLICY_SESSIONS_MAX) {
      errors.push({ field: `sessions-${index}`, key: 'limits.policy.error.sessions', params: {} });
    } else if (above !== null && sessions > above) {
      errors.push({ field: `sessions-${index}`, key: 'limits.policy.error.monotonic', params: { n: above } });
    }
  });
  return errors;
}

/** The rule a valid draft stands for; `null` while it breaks a rule. */
export function policyOfDraft(draft: PolicyDraft): LimitPolicyDto | null {
  if (draftErrorsOf(draft).length > 0) {
    return null;
  }
  return {
    v: 1,
    enabled: draft.enabled,
    tiers: draft.boundaries.map((text, index) => ({
      belowPercent: boundaryOf(text) ?? 0,
      sessions: draft.sessions[index] ?? 0,
    })),
    aboveSessions: 0,
    statusOnly: { allowedWarning: draft.warning },
  };
}

/** One changed value for the confirm sheet's «было → стало» and the save bar's count. */
export type DraftChange =
  | { readonly kind: 'enabled'; readonly before: boolean; readonly after: boolean }
  | { readonly kind: 'boundary'; readonly index: number; readonly before: number; readonly after: number }
  | { readonly kind: 'sessions'; readonly index: number; readonly before: number; readonly after: number }
  | { readonly kind: 'warning'; readonly before: number; readonly after: number };

export function changesOf(base: LimitPolicyDto, draft: PolicyDraft): readonly DraftChange[] {
  const changes: DraftChange[] = [];
  if (base.enabled !== draft.enabled) {
    changes.push({ kind: 'enabled', before: base.enabled, after: draft.enabled });
  }
  base.tiers.forEach((tier, index) => {
    const typed = draft.boundaries[index] ?? '';
    const boundary = boundaryOf(typed);
    if (boundary === null ? typed.trim() !== String(tier.belowPercent) : boundary !== tier.belowPercent) {
      changes.push({ kind: 'boundary', index, before: tier.belowPercent, after: boundary ?? Number.NaN });
    }
    const sessions = draft.sessions[index] ?? tier.sessions;
    if (sessions !== tier.sessions) {
      changes.push({ kind: 'sessions', index, before: tier.sessions, after: sessions });
    }
  });
  if (base.statusOnly.allowedWarning !== draft.warning) {
    changes.push({ kind: 'warning', before: base.statusOnly.allowedWarning, after: draft.warning });
  }
  return changes;
}

/** What a subscription runner would take now under `policy` (UX §8.1 preview): a number, «ждать сброса» or no cap. */
export interface PolicyPreviewRow {
  readonly runner: string;
  readonly cap: number | null;
}

export function previewOf(
  policy: LimitPolicyDto,
  runners: readonly LimitsRunnerDto[],
  now: Date,
): readonly PolicyPreviewRow[] {
  return runners
    .filter((runner) => runner.signIn === 'subscription')
    .map((runner) => ({ runner: runner.name, cap: limitCapOf(runner.windows, policy, now).cap }));
}
