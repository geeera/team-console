import { daysOfHours, type KpiDelta, type KpiId, type KpiTile } from '@console/entities/analytics';
import { modelKeyOf } from '@console/entities/team-config';
import { intlLocaleOf, localUsdOf, pluralKeyOf } from '@console/shared/i18n';
import {
  MODEL_ALLOW_LIST,
  type AnalyticsBucketDto,
  type AnalyticsRange,
  type AnalyticsRunnerLoadDto,
  type TeamModel,
} from '@shared/contracts';
import { rankedLeaderOf, type RankedBarRow } from './charts/ranked-bars';

/** A translate function as `TranslocoService.translate` is one: the seam that keeps the wording pure and testable. */
export type Translate = (key: string, params?: Readonly<Record<string, unknown>>) => string;

export interface DeltaWords {
  /** The tile's arrow, drawn as a kit icon: Plex has ↑ ↓ but no →, and one set never mixes fonts (ADR 0017). */
  readonly arrow: 'arrow-up' | 'arrow-down' | 'arrow-right';
  /** What the tile shows after the arrow: «12 % · меньше». */
  readonly text: string;
  /** What a screen reader hears: «меньше: 12 % к прошлым 30 дням». */
  readonly sr: string;
}

const ARROWS = { up: 'arrow-up', down: 'arrow-down', flat: 'arrow-right' } as const;
const LAST_MS = 1;
/** A Monday at midnight UTC: the weekday and hour names are read off it, in UTC, so no zone shifts them. */
const MONDAY_UTC = Date.UTC(2024, 0, 1);
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const DAYS_PER_WEEK = 7;
/** The Worker keys runners by rank (`r1`, `r2`, …), never by id. */
const RUNNER_RANK = /^r([1-9][0-9]*)$/;

const isTeamModel = (value: string): value is TeamModel =>
  (MODEL_ALLOW_LIST as readonly string[]).includes(value);

/** A figure whose glyph («≥», «—») is spoken as words; `null` reads as it is written. */
export interface SpokenValue {
  readonly text: string;
  readonly spoken: string | null;
}

/**
 * Numbers, dates and deltas of the analytics page in the reader's language (#783 S3). Bucket edges are local
 * midnights of the answer's time zone (`tz`), so dates are formatted in that zone, never the browser's.
 */
export class AnalyticsFormat {
  private readonly locale: string;

  constructor(
    private readonly t: Translate,
    private readonly lang: string,
    private readonly timezone: string,
  ) {
    this.locale = intlLocaleOf(lang);
  }

  translate(key: string, params?: Readonly<Record<string, unknown>>): string {
    return this.t(key, params);
  }

  /** `analytics.delivery.items` + 3 → «3 задачи». */
  plural(key: string, n: number): string {
    return this.t(pluralKeyOf(key, this.lang, n), { n: this.number(n) });
  }

  number(value: number, digits = 0): string {
    return new Intl.NumberFormat(this.locale, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value);
  }

  /** Whole dollars on a tile: «412 $» / «$412». */
  usd(value: number): string {
    return localUsdOf(Math.round(value), this.lang);
  }

  percent(rate: number): string {
    return new Intl.NumberFormat(this.locale, { style: 'percent', maximumFractionDigits: 0 }).format(rate);
  }

  /** Money with cents, for one item or a median («9,40 $»). */
  usdCents(value: number): string {
    return localUsdOf(Math.round(value * 100) / 100, this.lang);
  }

  /** What a row cost: a floor or «—» when jobs reported none (#1562), with the words a screen reader gets for the sign. */
  cost(usd: number | null, missing: number): SpokenValue {
    if (usd === null) {
      return { text: '—', spoken: missing > 0 ? this.t('analytics.spend.unknownAria') : null };
    }
    const value = this.usdCents(usd);
    return missing > 0
      ? {
          text: this.t('analytics.spend.atLeastShort', { usd: value }),
          spoken: this.t('analytics.spend.atLeastAria', { usd: value }),
        }
      : { text: value, spoken: null };
  }

  /** «14 мин». */
  minutes(value: number, digits = 0): string {
    return this.t('analytics.unit.minutes', { n: this.number(value, digits) });
  }

  /** Short weekday names, Monday first («пн», «вт», …). */
  weekdays(): readonly string[] {
    const format = new Intl.DateTimeFormat(this.locale, { weekday: 'short', timeZone: 'UTC' });
    return Array.from({ length: DAYS_PER_WEEK }, (_, day) => format.format(MONDAY_UTC + day * DAY_MS));
  }

  /** The start of a local hour («14:00»). */
  hour(hour: number): string {
    return new Intl.DateTimeFormat(this.locale, {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC',
    }).format(MONDAY_UTC + hour * HOUR_MS);
  }

  /**
   * A runner as the run view names it: the owner reads its name, anyone else «Раннер N» by its rank in the answer.
   * The Worker has already left the name out for a member.
   */
  runner(runner: AnalyticsRunnerLoadDto): string {
    if (runner.name !== null) {
      return runner.name;
    }
    const rank = RUNNER_RANK.exec(runner.key)?.[1];
    return this.t('analytics.capacity.runnerN', { n: rank ?? runner.key });
  }

  /** «1,8 дн.» from hours. */
  days(hours: number): string {
    return this.t('analytics.unit.days', { n: this.number(daysOfHours(hours), 1) });
  }

  time(date: Date): string {
    return new Intl.DateTimeFormat(this.locale, { hour: '2-digit', minute: '2-digit' }).format(date);
  }

  /**
   * A bucket on an axis: «пн, 30» for a day, «24–29 нояб.» for a span; the phone has room for the last day only.
   * `to` is exclusive (the next local midnight), so the last day is the instant before it.
   */
  bucketLabel(bucket: AnalyticsBucketDto, bucketDays: number, isCompact: boolean): string {
    const from = new Date(bucket.from);
    const last = new Date(Date.parse(bucket.to) - LAST_MS);
    if (bucketDays <= 1) {
      return this.dateFormat(isCompact ? { day: 'numeric' } : { weekday: 'short', day: 'numeric' }).format(
        from,
      );
    }
    if (isCompact) {
      return this.dateFormat({ day: 'numeric', month: 'short' }).format(last);
    }
    return this.dateFormat({ day: 'numeric', month: 'short' }).formatRange(from, last);
  }

  /** A bucket in full, for tooltips and tables: «30 нояб.» or «24–29 нояб.». */
  bucketSpan(bucket: AnalyticsBucketDto, bucketDays: number): string {
    const from = new Date(bucket.from);
    const last = new Date(Date.parse(bucket.to) - LAST_MS);
    const format = this.dateFormat({ day: 'numeric', month: 'short' });
    return bucketDays <= 1 ? format.format(from) : format.formatRange(from, last);
  }

  compare(range: AnalyticsRange): string {
    return this.t(`analytics.compare.${range}`);
  }

  /** The tile's number; `null` (nothing measured) is a dash, and `progress` < 1 is the count-up on arrival. */
  kpiValue({ id, value, isFloor }: Pick<KpiTile, 'id' | 'value' | 'isFloor'>, progress = 1): string {
    if (value === null) {
      return '—';
    }
    const shown = value * progress;
    switch (id) {
      case 'spend':
        return isFloor ? this.t('analytics.spend.atLeastShort', { usd: this.usd(shown) }) : this.usd(shown);
      case 'merged':
        return this.number(Math.round(shown));
      case 'lead':
        return this.days(shown);
      case 'rework':
      case 'firstPass':
        return this.percent(shown);
    }
  }

  /** The tile's figure as a screen reader says it: «≥» fits a phone's tile, the words do not (#1562). */
  kpiSpoken(tile: Pick<KpiTile, 'id' | 'value' | 'isFloor'>): string {
    const exact = this.kpiValue({ ...tile, isFloor: false });
    return tile.isFloor && tile.value !== null
      ? this.t('analytics.spend.atLeastAria', { usd: exact })
      : exact;
  }

  /** «↓ 12 % · меньше» and its spoken form; the arrow and the word carry the meaning, the tone only repeats it. */
  delta(id: KpiId, delta: KpiDelta, range: AnalyticsRange): DeltaWords {
    const word = this.t(`analytics.delta.${this.wordOf(delta)}`);
    if (delta.direction === 'flat') {
      return { arrow: ARROWS.flat, text: word, sr: `${word} ${this.compare(range)}` };
    }
    const amount = this.amountOf(id, delta);
    return {
      arrow: ARROWS[delta.direction],
      text: `${amount} · ${word}`,
      sr: this.t('analytics.delta.sr', { word, delta: amount, compare: this.compare(range) }),
    };
  }

  /** A ranked list's screen-reader summary: its leader and value; empty when no row has a bar (#1221). */
  rankedSummary(rows: readonly RankedBarRow[]): string {
    const leader = rankedLeaderOf(rows);
    return leader === null
      ? ''
      : this.t('analytics.srRanked', { name: leader.name, value: leader.valueText });
  }

  /** A model id as the team settings name it («Opus 5.5»); an id outside the allow-list as it is. */
  model(id: string): string {
    return isTeamModel(id) ? this.t(`teamConfig.model.${modelKeyOf(id)}`) : id;
  }

  private amountOf(id: KpiId, delta: KpiDelta): string {
    switch (delta.kind) {
      case 'relative':
        return this.percent(delta.magnitude);
      case 'points':
        return this.t('analytics.unit.points', { n: this.number(delta.magnitude) });
      case 'days':
        return this.t('analytics.unit.days', { n: this.number(delta.magnitude, 1) });
      case 'absolute':
        return id === 'spend' ? this.usd(delta.magnitude) : this.number(delta.magnitude);
    }
  }

  private wordOf(delta: KpiDelta): string {
    if (delta.direction === 'flat') {
      return 'same';
    }
    if (delta.kind === 'days') {
      return delta.direction === 'up' ? 'slower' : 'faster';
    }
    if (delta.kind === 'points') {
      return delta.tone === 'good' ? 'better' : 'worse';
    }
    return delta.direction === 'up' ? 'more' : 'less';
  }

  private dateFormat(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
    return new Intl.DateTimeFormat(this.locale, { ...options, timeZone: this.timezone });
  }
}
