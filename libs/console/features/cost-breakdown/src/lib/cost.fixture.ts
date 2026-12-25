import type { CostDetailDto, ProjectCostDto } from '@shared/contracts';

/** A finished task on a subscription: every figure known, three jobs of rework. */
export const DETAIL: CostDetailDto = {
  stages: [
    { stage: 'dev', usd: 6.1, jobs: 1, missing: 0 },
    { stage: 'qa', usd: 1.2, jobs: 1, missing: 0 },
    { stage: 'review', usd: 0.9, jobs: 1, missing: 0 },
    { stage: 'security', usd: 0.6, jobs: 1, missing: 0 },
    { stage: 'rework', usd: 3.6, jobs: 3, missing: 0 },
  ],
  models: [
    { model: 'claude-opus-5-5', usd: 9.3 },
    { model: 'claude-haiku-4-5-20251001', usd: 3.1 },
  ],
  unsplit: 0,
  tokens: { input: 184_000, output: 96_500, cacheRead: 12_400_000, cacheWrite: 1_310_000 },
  tokensMissing: 0,
  limit: [{ runner: 'studio-mac', share: 0.034, unknown: 0 }],
  sprint: null,
};

export function costFixture(
  patch: Partial<ProjectCostDto> = {},
  detail: Partial<CostDetailDto> = {},
): ProjectCostDto {
  return {
    usd: 12.4,
    jobs: 7,
    missing: 0,
    running: 0,
    byFamily: { build: 9.7, check: 2.7 },
    pricing: 'api-estimate',
    detail: { ...DETAIL, ...detail },
    ...patch,
  };
}
