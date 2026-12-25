import { costTextOf, type CostTranslate } from '@console/entities/analytics';
import { isKnownModel, modelKeyOf } from '@console/entities/team-config';
import { intlLocaleOf, localNumberOf, localUsdOf, pluralKeyOf } from '@console/shared/i18n';
import {
  TOKEN_KINDS,
  type CostDetailDto,
  type CostLimitDto,
  type CostStageDto,
  type ProjectCostDto,
} from '@shared/contracts';

/** The words of a cost and its breakdown (#1562 UX §4–§7), apart from the template so every state is testable. */

export interface CostRow {
  readonly key: string;
  readonly name: string;
  readonly value: string;
  readonly note: string | null;
  /** The bar's fraction of the total; `null` draws none. */
  readonly share: number | null;
}

export interface CostTaskRow {
  readonly number: number;
  readonly key: string;
  readonly title: string;
  readonly value: string;
}

export interface CostBreakdownView {
  /** Running and missing jobs: they bear on every figure below. */
  readonly notes: readonly string[];
  readonly stages: readonly CostRow[];
  readonly hasOther: boolean;
  readonly models: readonly CostRow[];
  readonly modelNote: string | null;
  /** Empty: no job reported a token count. */
  readonly tokens: readonly CostRow[];
  readonly tokenNote: string | null;
  /** `null` on an API-key project. */
  readonly limit: { readonly rows: readonly CostRow[]; readonly isPartial: boolean } | null;
  readonly topTasks: readonly CostTaskRow[];
}

export interface CostView {
  readonly headline: string;
  readonly second: string | null;
  /** «7 запусков, из них на доработки 3,60 $»; `null` with no job yet. */
  readonly summary: string | null;
  readonly breakdown: CostBreakdownView | null;
}

/** The runner's readings move in whole percents, so a limit share below one is only «меньше 1 %». */
const TINY_LIMIT_SHARE = 0.01;
/** The CLI may report the dated name of a model the settings name without its date. */
const MODEL_DATE = /-\d{8}$/;

export function costViewOf(cost: ProjectCostDto, lang: string, translate: CostTranslate): CostView {
  return new CostWords(cost, lang, translate).view();
}

class CostWords {
  private readonly locale: string;

  constructor(
    private readonly cost: ProjectCostDto,
    private readonly lang: string,
    private readonly t: CostTranslate,
  ) {
    this.locale = intlLocaleOf(lang);
  }

  view(): CostView {
    const { cost } = this;
    if (cost.jobs === 0) {
      return { headline: '—', second: null, summary: null, breakdown: null };
    }
    return {
      ...this.headline(),
      summary: this.summary(),
      breakdown: cost.detail === null ? null : this.breakdown(cost.detail),
    };
  }

  private plural(key: string, n: number, params: Readonly<Record<string, string>> = {}): string {
    return this.t(pluralKeyOf(key, this.lang, n), { ...params, n: localNumberOf(n, this.lang) });
  }

  private usd(value: number): string {
    return localUsdOf(value, this.lang);
  }

  private percent(share: number): string {
    const format = (value: number, digits: number): string =>
      new Intl.NumberFormat(this.locale, { style: 'percent', maximumFractionDigits: digits }).format(value);
    if (share > 0 && share < 0.001) {
      return this.t('cost.lessThan', { value: format(0.001, 1) });
    }
    return format(share, share < 0.1 ? 1 : 0);
  }

  /** Every ended job lacks a cost and nothing runs: the sum is unknown, not «не меньше 0 $». */
  private get isUnknown(): boolean {
    return this.cost.running === 0 && this.cost.missing === this.cost.jobs;
  }

  /** The money: `≈ … по ценам API` on a subscription, with its floor or its reason for being unknown. */
  private money(): string {
    const { cost } = this;
    if (this.isUnknown) {
      return this.plural('cost.unknown', cost.missing);
    }
    if (cost.pricing === 'api') {
      return costTextOf(cost, this.lang, this.t);
    }
    const usd = this.t('cost.estimate', { usd: this.usd(cost.usd) });
    return cost.missing > 0 ? this.plural('cost.atLeast', cost.missing, { usd }) : usd;
  }

  /** On a subscription the weekly limit is the real constraint, so a known share leads and the money follows. */
  private headline(): Pick<CostView, 'headline' | 'second'> {
    const { cost } = this;
    if (cost.running > 0 && cost.usd === 0) {
      // Nothing has reported yet: «0 $ пока» would read as free.
      return { headline: this.plural('cost.running', cost.running), second: null };
    }
    if (cost.running > 0) {
      return {
        headline: costTextOf(cost, this.lang, this.t),
        second: cost.pricing === 'api-estimate' ? this.t('cost.apiPrices', {}) : null,
      };
    }
    const limit = cost.pricing === 'api' ? null : (cost.detail?.limit ?? null);
    if (limit === null || this.isUnknown) {
      return { headline: this.money(), second: null };
    }
    const known = limit.flatMap((row) => (row.share === null ? [] : [row.share]));
    if (known.length > 1) {
      // Two runners may be two subscriptions: their shares never add up.
      return { headline: this.money(), second: this.t('cost.limit.manyRunners', {}) };
    }
    const [share] = known;
    const unknown = limit.reduce((sum, row) => sum + row.unknown, 0);
    if (share === undefined || (unknown > 0 && share < TINY_LIMIT_SHARE)) {
      return { headline: this.money(), second: this.t('cost.limit.unknown', {}) };
    }
    const estimate = this.t('cost.estimate', { usd: this.usd(cost.usd) });
    return {
      headline:
        unknown > 0
          ? this.plural('cost.limit.atLeast', unknown, { share: this.percent(share) })
          : share < TINY_LIMIT_SHARE
            ? this.t('cost.limit.tiny', {})
            : this.t('cost.limit.share', { share: this.percent(share) }),
      second: cost.missing > 0 ? this.t('cost.atLeastValue', { value: estimate }) : estimate,
    };
  }

  private summary(): string {
    const { cost } = this;
    const stage = cost.detail?.stages.find((row) => row.stage === 'rework');
    const rework = stage?.usd ?? 0;
    const sprint = cost.detail?.sprint ?? null;
    if (sprint !== null) {
      const tasks = this.plural('cost.tasks', sprint.tasks);
      return rework > 0
        ? `${tasks} · ${this.t('cost.reworkShare', { share: this.percent(rework / cost.usd) })}`
        : tasks;
    }
    return rework > 0
      ? this.plural('cost.runsRework', cost.jobs, {
          usd: this.floor(this.usd(rework), (stage?.missing ?? 0) > 0),
        })
      : this.plural('cost.runs', cost.jobs);
  }

  private breakdown(detail: CostDetailDto): CostBreakdownView {
    const { cost } = this;
    return {
      notes: [
        ...(cost.running > 0 ? [this.plural('cost.running', cost.running)] : []),
        ...(cost.missing > 0 ? [this.plural('cost.missingNote', cost.missing)] : []),
      ],
      stages: this.stages(detail.stages),
      hasOther: detail.stages.some((row) => row.stage === 'other'),
      models: detail.models.map((row) => ({
        key: row.model ?? '',
        name: this.model(row.model),
        // A job without a cost names no model, so any row may miss it.
        value: this.floor(this.usd(row.usd), cost.missing > 0),
        note: this.shareNote(row.usd),
        share: cost.usd > 0 ? row.usd / cost.usd : null,
      })),
      modelNote: detail.unsplit > 0 ? this.plural('cost.model.configured', detail.unsplit) : null,
      ...this.tokens(detail),
      limit: detail.limit === null || detail.limit.length === 0 ? null : this.limit(detail.limit),
      topTasks: (detail.sprint?.top ?? []).map((task) => ({
        number: task.number,
        key: task.key,
        title: task.title,
        value: this.floor(this.usd(task.usd), task.missing > 0),
      })),
    };
  }

  private floor(value: string, isFloor: boolean): string {
    return isFloor ? this.t('cost.atLeastValue', { value }) : value;
  }

  private shareNote(usd: number): string | null {
    return this.cost.usd > 0 ? this.percent(usd / this.cost.usd) : null;
  }

  /** Rework is always named: «без возвратов» is worth knowing. */
  private stages(stages: readonly CostStageDto[]): CostRow[] {
    const rows = stages.map((row): CostRow => {
      // A stage with jobs and no figure is unknown (missing, or still running), never free.
      const isKnown = row.usd > 0;
      const share = this.shareNote(row.usd);
      return {
        key: row.stage,
        name: this.t(`cost.stage.${row.stage}`, {}),
        value: isKnown ? this.floor(this.usd(row.usd), row.missing > 0) : '—',
        note:
          isKnown && share !== null
            ? this.plural('cost.row', row.jobs, { share })
            : this.plural('cost.runs', row.jobs),
        share: isKnown ? row.usd / this.cost.usd : null,
      };
    });
    if (stages.some((row) => row.stage === 'rework')) {
      return rows;
    }
    const none: CostRow = {
      key: 'rework',
      name: this.t('cost.stage.rework', {}),
      value: this.usd(0),
      note: this.t('cost.stage.noRework', {}),
      share: null,
    };
    const at = rows.findIndex((row) => row.key === 'other');
    return at === -1 ? [...rows, none] : [...rows.slice(0, at), none, ...rows.slice(at)];
  }

  /** The team settings' name; an id outside the allow-list as the runner reported it, plain text. */
  private model(id: string | null): string {
    if (id === null) {
      return this.t('cost.model.unknown', {});
    }
    const known = [id, id.replace(MODEL_DATE, '')].find(isKnownModel);
    return known === undefined ? id : this.t(`teamConfig.model.${modelKeyOf(known)}`, {});
  }

  private tokens(detail: CostDetailDto): Pick<CostBreakdownView, 'tokens' | 'tokenNote'> {
    const isPartial = detail.tokensMissing > 0;
    if (TOKEN_KINDS.every((kind) => detail.tokens[kind] === null)) {
      return { tokens: [], tokenNote: null };
    }
    const compact = new Intl.NumberFormat(this.locale, { notation: 'compact' });
    return {
      tokens: TOKEN_KINDS.map((kind): CostRow => {
        const count = detail.tokens[kind];
        return {
          key: kind,
          name: this.t(`cost.tokens.${kind}`, {}),
          value: count === null ? '—' : this.floor(compact.format(count), isPartial),
          note: null,
          share: null,
        };
      }),
      tokenNote: isPartial ? this.plural('cost.tokens.atLeast', detail.tokensMissing) : null,
    };
  }

  private limit(limit: readonly CostLimitDto[]): NonNullable<CostBreakdownView['limit']> {
    return {
      rows: limit.flatMap((row, index): CostRow[] =>
        row.share === null
          ? []
          : [
              {
                key: String(index),
                name: row.runner ?? this.t('cost.limit.removedRunner', {}),
                value: this.floor(
                  row.share < TINY_LIMIT_SHARE
                    ? this.t('cost.lessThan', { value: this.percent(TINY_LIMIT_SHARE) })
                    : `≈ ${this.percent(row.share)}`,
                  row.unknown > 0,
                ),
                note: null,
                share: null,
              },
            ],
      ),
      isPartial: limit.some((row) => row.unknown > 0),
    };
  }
}
