import { localUsdOf, pluralKeyOf } from '@console/shared/i18n';
import type { ProjectCostDto } from '@shared/contracts';

/** The catalogue lookup the caller's `TranslocoService` gives; a function keeps the model free of Angular. */
export type CostTranslate = (key: string, params: Readonly<Record<string, string | number>>) => string;

/**
 * A task's or a run's cost in words (#1326 UX §9): `—` with no run yet, «… пока · работа идёт» while a job runs,
 * «не меньше …» when some ended job reported no cost, else the sum.
 */
export function costTextOf(cost: ProjectCostDto, lang: string, translate: CostTranslate): string {
  if (cost.jobs === 0) {
    return '—';
  }
  const usd = localUsdOf(cost.usd, lang);
  if (cost.running > 0) {
    return translate('cost.soFar', { usd });
  }
  return cost.missing > 0
    ? translate(pluralKeyOf('cost.atLeast', lang, cost.missing), { usd, n: cost.missing })
    : usd;
}

/** «N запусков: разработка …, проверки …» under the figure. */
export function costBreakdownOf(cost: ProjectCostDto, lang: string, translate: CostTranslate): string {
  return translate(pluralKeyOf('cost.breakdown', lang, cost.jobs), {
    n: cost.jobs,
    build: localUsdOf(cost.byFamily.build, lang),
    check: localUsdOf(cost.byFamily.check, lang),
  });
}
