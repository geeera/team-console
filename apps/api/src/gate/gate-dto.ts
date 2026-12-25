import type {
  GateCiDto,
  GateDto,
  GateJudge,
  GateMergeBlocker,
  GateMergeable,
  GateSource,
} from '@shared/contracts';
import type { JudgedGate } from '@worker/gate';

/** Until the console's merge ships (#1556 slice 3) nothing else can be said about merging from the console. */
export const MERGE_BLOCKERS_UNTIL_MERGE_SHIPS: readonly GateMergeBlocker[] = Object.freeze(['off']);

export interface GateDtoContext {
  readonly ci: GateCiDto['state'];
  readonly base: string;
  readonly headSha: string;
  readonly source: GateJudge;
  readonly gateSource: GateSource;
  readonly mergeable: GateMergeable;
  readonly draft: boolean;
  readonly baseSha: string | null;
  readonly judgedAt: string;
}

/** The judgement as both trackers answer it: `pr gate`'s keys, then the codes and facts the page words it by. */
export function gateDtoOf(judged: JudgedGate, context: GateDtoContext): GateDto {
  const { report } = judged;
  return {
    passed: report.passed,
    required: report.required,
    verdicts: report.verdicts,
    missing: report.missing,
    why: report.why ?? null,
    policy: report.policy ?? null,
    ci: { state: context.ci },
    base: context.base,
    head_sha: context.headSha,
    security_reasons: report.security_reasons,
    source: context.source,
    gate_source: context.gateSource,
    mergeable: context.mergeable,
    draft: context.draft,
    judged_at: context.judgedAt,
    base_sha: context.baseSha,
    missing_codes: judged.missingCodes,
    security_codes: judged.securityCodes,
    merge_blockers: MERGE_BLOCKERS_UNTIL_MERGE_SHIPS,
  };
}

/** GitHub's `mergeable`: `false` is a conflict, `null` not computed yet. */
export function mergeableOf(mergeable: boolean | null): GateMergeable {
  return mergeable === null ? 'unknown' : mergeable ? 'clean' : 'conflict';
}
