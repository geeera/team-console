import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  DOCUMENT,
  ElementRef,
  inject,
  input,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@console/shared/i18n';
import { Button, Icon, LiveDot, Segment, SegmentedRadio, type IconName } from '@console/shared/ui';
import {
  COPY,
  FAMILY_HINT_KEYS,
  FAMILY_KEYS,
  format,
  KIND_NAMES,
  ROLE_KEYS,
  type CopyKey,
  type ProtoLang,
} from './analytics.copy';
import {
  CURRENT_SPRINT,
  dateOfDay,
  FAMILIES,
  MODEL_NAMES,
  PROJECTS,
  RUNNERS,
  type Family,
  type GateRole,
  type ItemMock,
  type ModelKey,
  type Scenario,
  type Viewer,
} from './analytics.mock';
import { analyticsOf, weekdayOf, type Bucket, type RangeKey, type RankRow } from './analytics.model';

// Design prototype for #783 (metrics and UX spec on the issue, owner's answers of 2026-12-03). Not wired to any API
// and never exported from the lib: the «Design/783» stories are its only consumer. Charts are hand-drawn SVG over the
// chart tokens of #783 (`--chart-*`), the hero is the «Пульт» monitor of #781 (`--night-*`), and every chart has a
// table twin, a one-sentence summary for screen readers, a hover/focus tooltip and a drill-down.

export type ProtoDevice = 'mac' | 'phone';
type Section = 'delivery' | 'spend' | 'quality' | 'capacity';
type Direction = 'up' | 'down' | 'flat';
type Tone = 'good' | 'bad' | 'neutral';

interface DeltaView {
  readonly arrow: string;
  readonly text: string;
  readonly word: string;
  readonly tone: Tone;
  readonly sr: string;
}

interface KpiView {
  readonly id: 'spend' | 'merged' | 'lead' | 'rework' | 'firstPass';
  readonly label: string;
  readonly value: string;
  readonly delta: DeltaView | null;
  readonly sparkPath: string;
  readonly sparkArea: string;
  readonly sparkEnd: { readonly x: number; readonly y: number };
  readonly hue: 'plan' | 'ship' | 'build' | 'check';
  readonly locked: boolean;
}

interface Seg {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly d: string;
  readonly cls: string;
}

interface TipRow {
  readonly swatch: string | null;
  readonly label: string;
  readonly value: string;
}

interface Tip {
  readonly section: Section;
  readonly x: number;
  readonly y: number;
  readonly title: string;
  readonly rows: readonly TipRow[];
}

interface PanelRow {
  readonly key: string;
  readonly title: string;
  readonly meta: string;
  readonly value: string;
  readonly stages: readonly { readonly cls: string; readonly share: number }[] | null;
}

interface Panel {
  readonly title: string;
  readonly subtitle: string;
  readonly rows: readonly PanelRow[];
}

const W_MAC = 600;
const W_PHONE = 300;
const RU_MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FAMILY_CLASS: Readonly<Record<Family, string>> = {
  build: 'an-m--build',
  check: 'an-m--check',
  plan: 'an-m--plan',
  other: 'an-m--other',
};
/** Stacked lead-time stages map onto the families of the team graph: the queue is planning, review is checks. */
const STAGE_CLASSES = ['an-m--plan', 'an-m--build', 'an-m--check'] as const;
const PANEL_ROWS_MAX = 12;
const LIVE_PROJECT = 'Team Console';
const UPDATED_AT = '15:11';
const ERROR_AT = '14:52';

/** A bar whose data end (right or top) is rounded and whose baseline end is square. */
function barPath(x: number, y: number, w: number, h: number, end: 'right' | 'top' | 'none'): string {
  if (w <= 0 || h <= 0) return '';
  const r = Math.min(4, end === 'right' ? w / 2 : h / 2, end === 'right' ? h / 2 : w / 2);
  if (end === 'none' || r <= 0) return `M${x},${y}h${w}v${h}h${-w}Z`;
  if (end === 'right') {
    return `M${x},${y}h${w - r}a${r},${r} 0 0 1 ${r},${r}v${h - 2 * r}a${r},${r} 0 0 1 ${-r},${r}h${-(w - r)}Z`;
  }
  return `M${x},${y + h}v${-(h - r)}a${r},${r} 0 0 1 ${r},${-r}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${h - r}Z`;
}

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(value)));
  const f = value / exp;
  const nice = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((step) => f <= step) ?? 10;
  return nice * exp;
}

function isReducedMotion(doc: Document): boolean {
  const forced = doc.documentElement.getAttribute('data-motion');
  if (forced === 'reduce') return true;
  if (forced === 'full') return false;
  return doc.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches ?? false;
}

@Component({
  selector: 'tc-analytics-proto',
  imports: [Button, Icon, LiveDot, NgTemplateOutlet, Segment, SegmentedRadio],
  templateUrl: './analytics-proto.html',
  styleUrl: './analytics-proto.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.an--phone]': 'device() === "phone"',
    '[class.an--mac]': 'device() === "mac"',
    '[class.an--entered]': 'entered()',
    '[attr.lang]': 'langKey()',
    '(document:keydown.escape)': 'closePanel()',
  },
})
export class AnalyticsProto {
  readonly scenario = input<Scenario>('ready');
  readonly device = input<ProtoDevice>('mac');
  readonly viewer = input<Viewer>('owner');
  readonly initialScope = input<string | null>(null);
  readonly initialRange = input<RangeKey>('30d');
  readonly initialTables = input<readonly Section[]>([]);
  readonly initialPanel = input<'lead' | 'spend' | null>(null);
  readonly initialByProject = input(false);
  readonly animate = input(true);

  private readonly doc = inject(DOCUMENT);
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly transloco = inject(TranslocoService);
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });
  protected readonly langKey = computed<ProtoLang>(() => (this.lang() === 'en' ? 'en' : 'ru'));

  protected readonly scope = linkedSignal(() => this.initialScope());
  protected readonly range = linkedSignal(() => this.initialRange());
  protected readonly tables = linkedSignal(() => new Set<Section>(this.initialTables()));
  protected readonly byProject = linkedSignal(() => this.initialByProject());
  protected readonly tip = signal<Tip | null>(null);
  protected readonly panel = signal<Panel | null>(null);
  protected readonly progress = signal(1);
  protected readonly entered = signal(false);
  protected readonly stampShown = signal(false);
  private panelOpener: HTMLElement | SVGElement | null = null;
  private readonly panelClose = viewChild<ElementRef<HTMLButtonElement>>('panelClose');

  protected readonly projects = PROJECTS;
  protected readonly families = FAMILIES;
  protected readonly ranges: readonly RangeKey[] = ['7d', '30d', '90d', 'sprint'];
  protected readonly isOwner = computed(() => this.viewer() === 'owner');
  protected readonly isPhone = computed(() => this.device() === 'phone');
  protected readonly W = computed(() => (this.isPhone() ? W_PHONE : W_MAC));
  protected readonly project = computed(() => PROJECTS.find((p) => p.slug === this.scope()) ?? null);
  protected readonly onTracker = computed(() => this.project()?.tracker !== 'github');
  protected readonly isSubscription = computed(() => this.project()?.access === 'subscription');
  protected readonly historyFrom = computed(() => (this.scenario() === 'short' ? -10 : -179));
  protected readonly v = computed(() => analyticsOf(this.scope(), this.range(), this.historyFrom()));
  protected readonly canCompare = computed(() => this.scenario() !== 'short');

  constructor() {
    const destroyRef = inject(DestroyRef);
    const win = this.doc.defaultView;
    if (win === null) return;
    const start = win.performance.now();
    let frame = 0;
    const step = (now: number): void => {
      const t = Math.min(1, (now - start) / 900);
      this.progress.set(1 - Math.pow(1 - t, 3));
      if (t < 1) {
        frame = win.requestAnimationFrame(step);
      } else {
        this.stampShown.set(true);
      }
    };
    // One frame later so the entrance classes have a "from" state to transition out of.
    const kick = win.setTimeout(() => {
      this.entered.set(true);
      if (this.animate() && !isReducedMotion(this.doc)) {
        this.progress.set(0);
        frame = win.requestAnimationFrame(step);
      } else {
        this.stampShown.set(true);
      }
      this.openInitialPanel();
    }, 30);
    destroyRef.onDestroy(() => {
      win.clearTimeout(kick);
      win.cancelAnimationFrame(frame);
    });
  }

  protected t(key: CopyKey, values?: Readonly<Record<string, string | number>>): string {
    return format(COPY[this.langKey()][key], values);
  }

  // Numbers --------------------------------------------------------------------------------------------------------

  protected num(value: number, digits = 0): string {
    return new Intl.NumberFormat(this.langKey() === 'ru' ? 'ru-RU' : 'en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value);
  }

  protected usd(value: number, digits = 0): string {
    return this.t('usd', { n: this.num(value, digits) });
  }

  protected pct(rate: number): string {
    return this.t('percent', { n: this.num(rate * 100) });
  }

  protected daysText(value: number): string {
    return this.t('days', { n: this.num(value, 1) });
  }

  private month(date: Date): string {
    return (this.langKey() === 'ru' ? RU_MONTHS : EN_MONTHS)[date.getUTCMonth()] ?? '';
  }

  protected bucketLabel(b: Bucket): string {
    const from = dateOfDay(b.from);
    if (b.from === b.to) {
      const wd = this.t('weekdays').split(',')[weekdayOf(b.from)];
      return this.isPhone() ? String(from.getUTCDate()) : `${wd} ${from.getUTCDate()}`;
    }
    const to = dateOfDay(b.to);
    // A phone axis has room for the span's last day only; the tooltip and the table carry the full span.
    if (this.isPhone()) return `${to.getUTCDate()} ${this.month(to)}`;
    return from.getUTCMonth() === to.getUTCMonth()
      ? `${from.getUTCDate()}–${to.getUTCDate()} ${this.month(to)}`
      : `${from.getUTCDate()} ${this.month(from)}–${to.getUTCDate()} ${this.month(to)}`;
  }

  /** «на неделе 24–30 ноя» / «30 ноя» for drill-down titles. */
  protected bucketWhen(b: Bucket): string {
    const dayMonth = (day: number): string => {
      const d = dateOfDay(day);
      return `${d.getUTCDate()} ${this.month(d)}`;
    };
    return b.from === b.to
      ? dayMonth(b.from)
      : this.t('inWeek', { from: dayMonth(b.from), to: dayMonth(b.to) });
  }

  protected rangeText(range: RangeKey): string {
    const keys: Readonly<Record<RangeKey, CopyKey>> = {
      '7d': 'range7d',
      '30d': 'range30d',
      '90d': 'range90d',
      sprint: 'rangeSprint',
    };
    return this.t(keys[range]);
  }

  protected readonly compareText = computed(() => {
    const keys: Readonly<Record<RangeKey, CopyKey>> = {
      '7d': 'compare7d',
      '30d': 'compare30d',
      '90d': 'compare90d',
      sprint: 'compareSprint',
    };
    return this.t(keys[this.range()], { n: CURRENT_SPRINT - 1 });
  });

  protected readonly scopeName = computed(() => this.project()?.name ?? this.t('scopeAll'));

  protected readonly monitorCaption = computed(() => {
    const range =
      this.range() === 'sprint' ? this.t('sprintN', { n: CURRENT_SPRINT }) : this.rangeText(this.range());
    return this.t('monitorCaption', { range: range.toLowerCase(), scope: this.scopeName() });
  });

  protected readonly moneyNote = computed(() => {
    if (this.isSubscription()) return this.t('subscriptionNote');
    if (this.scope() === null) {
      const sub = PROJECTS.find((p) => p.access === 'subscription');
      return sub === undefined ? null : this.t('mixedNote', { project: sub.name });
    }
    return null;
  });

  // Deltas: direction × whether up is good. Colour never says it alone: an arrow and a word go with it.

  private delta(
    current: number,
    previous: number,
    opts: { upIsGood: boolean; kind: 'pct' | 'pp' | 'abs-days' },
  ): DeltaView | null {
    if (!this.canCompare() || previous === 0) return null;
    let text: string;
    let dir: Direction;
    if (opts.kind === 'pp') {
      const diff = (current - previous) * 100;
      dir = Math.abs(diff) < 0.5 ? 'flat' : diff > 0 ? 'up' : 'down';
      text = `${this.num(Math.abs(diff))} ${this.t('pp')}`;
    } else if (opts.kind === 'abs-days') {
      const diff = current - previous;
      dir = Math.abs(diff) < 0.05 ? 'flat' : diff > 0 ? 'up' : 'down';
      text = this.daysText(Math.abs(diff));
    } else {
      const rel = (current - previous) / previous;
      dir = Math.abs(rel) < 0.005 ? 'flat' : rel > 0 ? 'up' : 'down';
      text = this.pct(Math.abs(rel));
    }
    const good = dir === 'flat' ? null : (dir === 'up') === opts.upIsGood;
    const word =
      dir === 'flat'
        ? this.t('same')
        : opts.kind === 'abs-days'
          ? this.t(dir === 'up' ? 'slower' : 'faster')
          : opts.kind === 'pp'
            ? this.t(good ? 'better' : 'worse')
            : this.t(dir === 'up' ? 'more' : 'less');
    return {
      arrow: dir === 'up' ? '↑' : dir === 'down' ? '↓' : '→',
      text,
      word,
      tone: good === null ? 'neutral' : good ? 'good' : 'bad',
      sr: this.t('deltaSr', { dir: word, delta: text, compare: this.compareText() }),
    };
  }

  private spark(values: readonly number[]): Pick<KpiView, 'sparkPath' | 'sparkArea' | 'sparkEnd'> {
    const w = 120;
    const h = 32;
    const max = Math.max(...values, 0.0001);
    const min = Math.min(...values, 0);
    const n = Math.max(values.length - 1, 1);
    const pts = values.map((value, i) => ({
      x: (i / n) * w,
      y: h - 2 - ((value - min) / (max - min || 1)) * (h - 6),
    }));
    const path = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('');
    const last = pts[pts.length - 1] ?? { x: w, y: h };
    return { sparkPath: path, sparkArea: `${path}L${w},${h}L0,${h}Z`, sparkEnd: last };
  }

  protected readonly kpis = computed<readonly KpiView[]>(() => {
    const v = this.v();
    const p = this.progress();
    const tracker = this.onTracker();
    const tiles: KpiView[] = [];
    if (this.isOwner()) {
      tiles.push({
        id: 'spend',
        label: this.t('kpiSpend'),
        value: this.usd(v.spend.value * p),
        delta: this.delta(v.spend.value, v.spend.previous, { upIsGood: false, kind: 'pct' }),
        hue: 'plan',
        locked: false,
        ...this.spark(v.spend.spark),
      });
    }
    tiles.push({
      id: 'merged',
      label: this.t(tracker ? 'kpiMerged' : 'kpiMergedPrs'),
      value: this.num(Math.round(v.merged.value * p)),
      delta: this.delta(v.merged.value, v.merged.previous, { upIsGood: true, kind: 'pct' }),
      hue: 'ship',
      locked: false,
      ...this.spark(v.merged.spark),
    });
    tiles.push({
      id: 'lead',
      label: this.t('kpiLead'),
      value: tracker ? this.t('kpiLeadValue', { n: this.num(v.leadMedianD.value * p, 1) }) : '—',
      delta: tracker
        ? this.delta(v.leadMedianD.value, v.leadMedianD.previous, { upIsGood: false, kind: 'abs-days' })
        : null,
      hue: 'build',
      locked: !tracker,
      ...this.spark(tracker ? v.leadMedianD.spark : [0, 0]),
    });
    tiles.push({
      id: 'rework',
      label: this.t('kpiRework'),
      value: this.pct(v.rework.value * p),
      delta: this.delta(v.rework.value, v.rework.previous, { upIsGood: false, kind: 'pp' }),
      hue: 'check',
      locked: false,
      ...this.spark(v.rework.spark),
    });
    if (!this.isOwner()) {
      tiles.push({
        id: 'firstPass',
        label: this.t('kpiFirstPass'),
        value: this.pct(v.firstPassQa.value * p),
        delta: this.delta(v.firstPassQa.value, v.firstPassQa.previous, { upIsGood: true, kind: 'pp' }),
        hue: 'check',
        locked: false,
        ...this.spark(v.firstPassQa.spark),
      });
    }
    return tiles;
  });

  // Delivery ---------------------------------------------------------------------------------------------------------

  protected readonly lead = computed(() => {
    const v = this.v();
    const W = this.W();
    const labelW = this.isPhone() ? 40 : 84;
    const valueW = 52;
    const rowH = v.stages.length > 10 ? 20 : 26;
    const barH = Math.min(14, rowH - 8);
    const plotW = W - labelW - valueW;
    const max = niceMax(Math.max(...v.stages.map((s) => s.waitD + s.buildD + s.reviewD), 0.1));
    const rows = v.stages.map((s, i) => {
      const parts = [s.waitD, s.buildD, s.reviewD];
      const total = parts.reduce((a, b) => a + b, 0);
      let x = labelW;
      const y = 8 + i * rowH;
      const lastIndex = parts.reduce((last, value, idx) => (value > 0 ? idx : last), -1);
      const segs: Seg[] = parts.map((value, idx): Seg => {
        const fullW = (value / max) * plotW;
        // The 2px surface gap between touching segments comes out of the earlier segment.
        const w = idx < lastIndex ? Math.max(0, fullW - 2) : fullW;
        const seg = {
          x,
          y,
          w,
          h: barH,
          d: barPath(x, y, w, barH, idx === lastIndex ? 'right' : 'none'),
          cls: STAGE_CLASSES[idx] ?? 'an-m--build',
        };
        x += fullW;
        return seg;
      });
      return {
        bucket: s.bucket,
        label: this.bucketLabel(s.bucket),
        y,
        midY: y + barH / 2,
        segs,
        total,
        endX: labelW + (total / max) * plotW,
        count: s.items.length,
        hitW: plotW + valueW,
      };
    });
    const step = max <= 2 ? 0.5 : max <= 5 ? 1 : max / 4;
    const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, k) => k * step).map((value) => ({
      x: labelW + (value / max) * plotW,
      label: this.num(value, step < 1 ? 1 : 0),
    }));
    const height = 8 + rows.length * rowH + 18;
    const slowestIdx = (() => {
      const sums = [0, 1, 2].map((idx) =>
        v.stages.reduce((a, s) => a + ([s.waitD, s.buildD, s.reviewD][idx] ?? 0), 0),
      );
      return sums.indexOf(Math.max(...sums));
    })();
    return { rows, ticks, height, labelW, plotW, barH, slowestIdx, axisY: height - 14 };
  });

  protected readonly stageNames = computed(() => [
    this.t('stageWait'),
    this.t('stageBuild'),
    this.t('stageReview'),
  ]);

  protected readonly sprintsChart = computed(() => {
    const v = this.v();
    const W = this.W();
    const H = 170;
    const top = 22;
    const base = H - 26;
    const n = v.sprints.length;
    const band = (W - 16) / Math.max(n, 1);
    const colW = Math.min(24, band * 0.5);
    const max = niceMax(Math.max(...v.sprints.map((s) => s.done + s.carried), 1));
    const cols = v.sprints.map((s, i) => {
      const cx = 8 + band * i + band / 2;
      const hDone = ((base - top) * s.done) / max;
      const hCarry = ((base - top) * s.carried) / max;
      const yDone = base - hDone;
      return {
        s,
        cx,
        x: cx - colW / 2,
        doneD: barPath(cx - colW / 2, yDone, colW, hDone, s.carried > 0 ? 'none' : 'top'),
        carry:
          s.carried > 0
            ? {
                x: cx - colW / 2 + 0.75,
                y: yDone - hCarry - 2 + 0.75,
                w: colW - 1.5,
                h: Math.max(0, hCarry - 1.5),
              }
            : null,
        capY: yDone - hCarry - (s.carried > 0 ? 2 : 0) - 6,
        label: this.t('sprintShort', { n: s.sprint }),
        hitX: cx - band / 2,
        hitW: band,
      };
    });
    return { cols, H, base, top, colW, gridY: [top, (top + base) / 2] };
  });

  // Spend ------------------------------------------------------------------------------------------------------------

  protected readonly spendChart = computed(() => {
    const v = this.v();
    const W = this.W();
    const H = 190;
    const top = 24;
    const base = H - 24;
    const left = 36;
    const n = v.spendBars.length;
    const band = (W - left - 4) / Math.max(n, 1);
    const colW = Math.min(24, band * 0.62);
    const max = niceMax(Math.max(...v.spendBars.map((b) => b.total), 1));
    const maxIdx = v.spendBars.reduce(
      (best, b, i) => (b.total > (v.spendBars[best]?.total ?? 0) ? i : best),
      0,
    );
    const cols = v.spendBars.map((b, i) => {
      const cx = left + band * i + band / 2;
      let y = base;
      const present = FAMILIES.filter((f) => b.byFamily[f] > 0);
      const topFamily = present[present.length - 1];
      const segs: Seg[] = present.map((f) => {
        const fullH = ((base - top) * b.byFamily[f]) / max;
        const isTop = f === topFamily;
        const h = isTop ? fullH : Math.max(0, fullH - 2);
        const segY = y - fullH + (isTop ? 0 : 2);
        const seg = {
          x: cx - colW / 2,
          y: segY,
          w: colW,
          h,
          d: barPath(cx - colW / 2, segY, colW, h, isTop ? 'top' : 'none'),
          cls: FAMILY_CLASS[f],
        };
        y -= fullH;
        return seg;
      });
      const showLabel = i === maxIdx || i === n - 1;
      return {
        b,
        cx,
        segs,
        capY: y - 6,
        showLabel,
        label: this.bucketLabel(b.bucket),
        hitX: cx - band / 2,
        hitW: band,
        showX: this.showAxisLabel(i, n),
      };
    });
    const ticks = [0, 0.5, 1].map((f) => ({ y: base - f * (base - top), label: this.usd(f * max) }));
    return { cols, ticks, H, base, left };
  });

  protected readonly modelRows = computed(() =>
    this.rankRows(this.v().byModel, (k) => MODEL_NAMES[k as ModelKey]),
  );
  protected readonly projectRows = computed(() =>
    this.rankRows(this.v().byProject, (k) => PROJECTS.find((p) => p.slug === k)?.name ?? k),
  );

  private rankRows(rows: readonly RankRow[], nameOf: (key: string) => string) {
    const max = Math.max(...rows.map((r) => r.value), 0.0001);
    return rows.map((r) => ({ ...r, name: nameOf(r.key), width: (r.value / max) * 100 }));
  }

  protected readonly familyShares = computed(() => {
    const byFamily = this.v().byFamily;
    return FAMILIES.map((f) => ({ f, share: byFamily.find((r) => r.key === f)?.share ?? 0 }));
  });

  // Quality ----------------------------------------------------------------------------------------------------------

  protected readonly reworkChart = computed(() => {
    const v = this.v();
    const W = this.W();
    const H = 150;
    const top = 14;
    const base = H - 24;
    const left = 36;
    const right = 44;
    const pts = v.reworkPoints;
    const n = Math.max(pts.length - 1, 1);
    const max = 0.5;
    const xy = pts.map((p, i) => ({
      x: left + ((W - left - right) * i) / n,
      y: p.rate === null ? null : base - ((base - top) * Math.min(p.rate, max)) / max,
      p,
    }));
    const drawn = xy.filter((q): q is { x: number; y: number; p: (typeof pts)[number] } => q.y !== null);
    const path = drawn.map((q, i) => `${i === 0 ? 'M' : 'L'}${q.x.toFixed(1)},${q.y.toFixed(1)}`).join('');
    const first = drawn[0];
    const last = drawn[drawn.length - 1];
    const area =
      first === undefined || last === undefined ? '' : `${path}L${last.x},${base}L${first.x},${base}Z`;
    const ticks = [0, 0.25, 0.5].map((f) => ({ y: base - ((base - top) * f) / max, label: this.pct(f) }));
    const band = (W - left - right) / Math.max(pts.length, 1);
    return { path, area, last, ticks, H, base, left, right, points: drawn, band, xy };
  });

  protected readonly roleRows = computed(() => {
    const r = this.v().reworkByRole;
    const rows = (['qa', 'reviewer', 'security'] as const).map((role) => ({
      role,
      rate: r[role],
      name: this.t(ROLE_KEYS[role]),
    }));
    const max = Math.max(...rows.map((x) => x.rate), 0.0001);
    return rows.map((x) => ({ ...x, width: (x.rate / max) * 100 }));
  });

  protected readonly firstPassRows = computed(() =>
    this.v().firstPassByModel.map((r) => ({
      ...r,
      name: MODEL_NAMES[r.key as ModelKey],
      width: r.value * 100,
    })),
  );

  protected readonly roundsChart = computed(() => {
    const dist = this.v().roundsDistribution;
    const W = this.isPhone() ? W_PHONE : 260;
    const H = 120;
    const top = 18;
    const base = H - 22;
    const band = W / dist.length;
    const colW = Math.min(24, band * 0.5);
    const max = Math.max(...dist, 1);
    const total = dist.reduce((a, b) => a + b, 0);
    return {
      W,
      H,
      base,
      cols: dist.map((count, i) => {
        const cx = band * i + band / 2;
        const h = ((base - top) * count) / max;
        return {
          i,
          count,
          share: total === 0 ? 0 : count / total,
          cx,
          d: barPath(cx - colW / 2, base - h, colW, h, 'top'),
          capY: base - h - 6,
          label: i === 3 ? this.t('roundMore') : this.t('roundN', { n: i + 1 }),
          hitX: cx - band / 2,
          hitW: band,
        };
      }),
    };
  });

  // Capacity ---------------------------------------------------------------------------------------------------------

  protected readonly queueChart = computed(() => {
    const v = this.v();
    const W = this.W();
    const H = 160;
    const top = 14;
    const base = H - 24;
    const left = 36;
    const right = 64;
    const pts = v.queuePoints;
    const n = Math.max(pts.length - 1, 1);
    const max = niceMax(Math.max(...pts.map((p) => p.p90), 1));
    const x = (i: number): number => left + ((W - left - right) * i) / n;
    const y = (value: number): number => base - ((base - top) * value) / max;
    const line = (pick: (p: (typeof pts)[number]) => number): string =>
      pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(pick(p)).toFixed(1)}`).join('');
    const lastI = pts.length - 1;
    const lastP = pts[lastI];
    // The runner outage of days −16…−12 as a quiet band, where the range shows it.
    const outIdx = pts
      .map((p, i) => (p.bucket.to >= -16 && p.bucket.from <= -12 ? i : -1))
      .filter((i) => i >= 0);
    const firstOut = outIdx[0];
    const lastOut = outIdx[outIdx.length - 1];
    const outage =
      firstOut === undefined || lastOut === undefined
        ? null
        : { x: x(firstOut) - (outIdx.length === 1 ? 6 : 0), w: Math.max(12, x(lastOut) - x(firstOut)) };
    const medianEnd = lastP === undefined ? null : { x: x(lastI), y: y(lastP.median), value: lastP.median };
    const p90End = lastP === undefined ? null : { x: x(lastI), y: y(lastP.p90), value: lastP.p90 };
    // End labels must not collide: push them apart by at least a line.
    const labelGap = 14;
    const medianLabelY =
      medianEnd === null || p90End === null ? 0 : Math.max(medianEnd.y + 4, p90End.y + 4 + labelGap);
    return {
      H,
      base,
      left,
      right,
      median: line((p) => p.median),
      p90: line((p) => p.p90),
      medianEnd,
      p90End,
      medianLabelY,
      outage,
      ticks: [0, 0.5, 1].map((f) => ({ y: base - f * (base - top), label: this.num(f * max) })),
      xs: pts.map((p, i) => ({ x: x(i), p })),
      band: (W - left - right) / Math.max(pts.length, 1),
    };
  });

  protected readonly runners = computed(() =>
    RUNNERS.map((r, idx) => ({
      ...r,
      shown: this.isOwner() ? r.name : `${this.langKey() === 'ru' ? 'Раннер' : 'Runner'} ${idx + 1}`,
      cells: r.heat.flatMap((row, d) =>
        row.map((minutes, h) => ({ d, h, minutes, step: Math.min(4, Math.floor(minutes / 12.5)) })),
      ),
      busiest: r.heat.flat().reduce((a, b) => a + b, 0),
    })),
  );

  protected readonly busiestRunner = computed(
    () => [...this.runners()].sort((a, b) => b.busiest - a.busiest)[0]?.shown ?? '',
  );
  protected readonly weekdays = computed(() => this.t('weekdays').split(','));
  protected readonly hourTicks = [0, 6, 12, 18, 23];
  protected readonly peakText = computed(() =>
    this.t('peak', {
      peak: RUNNERS.reduce((a, r) => a + r.peak, 0) - 1,
      limit: RUNNERS.reduce((a, r) => a + r.limit, 0),
    }),
  );

  protected readonly outcomes = computed(() => {
    const o = this.v().outcomes;
    const total = o.finished + o.failed + o.lost + o.cancelled;
    const rows: { key: string; label: string; count: number; icon: IconName; cls: string }[] = [
      {
        key: 'finished',
        label: this.t('outFinished'),
        count: o.finished,
        icon: 'check',
        cls: 'an-out--good',
      },
      { key: 'failed', label: this.t('outFailed'), count: o.failed, icon: 'x', cls: 'an-out--bad' },
      { key: 'lost', label: this.t('outLost'), count: o.lost, icon: 'alert', cls: 'an-out--warn' },
      {
        key: 'cancelled',
        label: this.t('outCancelled'),
        count: o.cancelled,
        icon: 'minus',
        cls: 'an-out--muted',
      },
    ];
    return { rows, rate: total === 0 ? 0 : o.finished / total };
  });

  // Screen-reader summaries ------------------------------------------------------------------------------------------

  protected readonly srLead = computed(() =>
    this.t('srLead', {
      median: this.num(this.v().leadMedianD.value, 1),
      cmp: this.kpis().find((k) => k.id === 'lead')?.delta?.sr ?? this.t('noCompare'),
      slowest: this.stageNames()[this.lead().slowestIdx] ?? '',
    }),
  );

  protected readonly srThroughput = computed(() => {
    const s = this.v().sprints;
    const cur = s[s.length - 1];
    const prev = s[s.length - 2];
    return this.t('srThroughput', {
      n: cur?.sprint ?? CURRENT_SPRINT,
      done: cur?.done ?? 0,
      prev: prev?.done ?? 0,
    });
  });

  protected readonly srSpend = computed(() => {
    const top = this.v().byFamily[0];
    return this.t('srSpend', {
      total: this.usd(this.v().spend.value),
      cmp: this.kpis().find((k) => k.id === 'spend')?.delta?.sr ?? this.t('noCompare'),
      family: top === undefined ? '—' : this.t(FAMILY_KEYS[top.key as Family]).toLowerCase(),
      share: top === undefined ? '—' : this.pct(top.share),
    });
  });

  protected readonly srModels = computed(() =>
    this.t('srModels', {
      list: this.modelRows()
        .map((r) => `${r.name} ${this.usd(r.value)}`)
        .join(', '),
    }),
  );

  protected readonly srRework = computed(() =>
    this.t('srRework', {
      rate: this.pct(this.v().rework.value),
      cmp: this.kpis().find((k) => k.id === 'rework')?.delta?.sr ?? this.t('noCompare'),
    }),
  );

  protected readonly srRounds = computed(() =>
    this.t('srRounds', {
      list: this.roundsChart()
        .cols.map((c) => `${c.label}: ${c.count}`)
        .join(', '),
    }),
  );

  protected readonly srQueue = computed(() =>
    this.t('srQueue', { median: this.num(this.v().queueMedian.value, 1), p90: this.num(this.v().queueP90) }),
  );

  // Interaction ------------------------------------------------------------------------------------------------------

  protected onScopeChange(event: Event): void {
    if (event.target instanceof HTMLSelectElement) this.setScope(event.target.value);
  }

  /** Every label on a Mac up to 8 buckets; otherwise every other one, always keeping the latest. */
  protected showAxisLabel(index: number, count: number): boolean {
    const max = this.isPhone() ? 4 : 8;
    return count <= max || index % 2 === (count - 1) % 2;
  }

  protected sumOf(values: readonly number[]): number {
    return values.reduce((a, b) => a + b, 0);
  }

  protected slotsOf(limit: number): readonly number[] {
    return Array.from({ length: limit }, (_, i) => i);
  }

  protected setScope(value: string): void {
    this.scope.set(value === '' ? null : value);
    this.tip.set(null);
  }

  protected setRange(value: RangeKey): void {
    this.range.set(value);
    this.tip.set(null);
  }

  protected isTable(section: Section): boolean {
    return this.tables().has(section);
  }

  protected toggleTable(section: Section): void {
    const next = new Set(this.tables());
    if (next.has(section)) {
      next.delete(section);
    } else {
      next.add(section);
    }
    this.tables.set(next);
    this.tip.set(null);
  }

  protected showTip(event: Event, section: Section, title: string, rows: readonly TipRow[]): void {
    const target = event.currentTarget;
    if (!(target instanceof Element)) return;
    const card = target.closest('.an-card');
    if (card === null) return;
    const cardRect = card.getBoundingClientRect();
    let x: number;
    let y: number;
    if (event instanceof MouseEvent && event.type === 'mousemove') {
      x = event.clientX - cardRect.left;
      y = event.clientY - cardRect.top;
    } else {
      const r = target.getBoundingClientRect();
      x = r.left + r.width / 2 - cardRect.left;
      y = r.top - cardRect.top;
    }
    this.tip.set({ section, x, y, title, rows });
  }

  protected hideTip(): void {
    this.tip.set(null);
  }

  protected tipFlip(tip: Tip): boolean {
    const card = this.host.nativeElement.querySelector(`.an-card--${tip.section}`);
    return card !== null && tip.x > card.clientWidth * 0.6;
  }

  protected leadTip(row: ReturnType<typeof this.lead>['rows'][number]): TipRow[] {
    const names = this.stageNames();
    return [
      ...row.segs.map((s, i): TipRow => ({
        swatch: s.cls,
        label: names[i] ?? '',
        value: this.daysText(this.stageValue(row.bucket, i)),
      })),
      {
        swatch: null,
        label: this.t('tooltipTotal'),
        value: `${this.daysText(row.total)} · ${this.t('prsN', { n: row.count })}`,
      },
    ];
  }

  private stageValue(bucket: Bucket, idx: number): number {
    const s = this.v().stages.find((x) => x.bucket.from === bucket.from);
    return s === undefined ? 0 : ([s.waitD, s.buildD, s.reviewD][idx] ?? 0);
  }

  protected spendTip(col: ReturnType<typeof this.spendChart>['cols'][number]): TipRow[] {
    return [
      ...[...FAMILIES]
        .reverse()
        .map((f) => ({
          swatch: FAMILY_CLASS[f],
          label: this.t(FAMILY_KEYS[f]),
          value: this.usd(col.b.byFamily[f]),
        })),
      { swatch: null, label: this.t('tooltipTotal'), value: this.usd(col.b.total) },
    ];
  }

  protected sprintTip(col: ReturnType<typeof this.sprintsChart>['cols'][number]): TipRow[] {
    return [
      { swatch: 'an-m--other', label: this.t('done'), value: this.num(col.s.done) },
      ...(col.s.carried > 0
        ? [{ swatch: 'an-m--carry', label: this.t('carried'), value: this.num(col.s.carried) }]
        : []),
    ];
  }

  protected reworkTip(q: ReturnType<typeof this.reworkChart>['points'][number]): TipRow[] {
    return [
      { swatch: 'an-m--check', label: this.t('reworkTitle'), value: this.pct(q.p.rate ?? 0) },
      { swatch: null, label: this.t('panelPrs'), value: this.num(q.p.prs) },
    ];
  }

  protected queueTip(q: ReturnType<typeof this.queueChart>['xs'][number]): TipRow[] {
    return [
      { swatch: 'an-m--plan', label: this.t('p90'), value: this.t('minutes', { n: this.num(q.p.p90) }) },
      {
        swatch: 'an-m--check',
        label: this.t('median'),
        value: this.t('minutes', { n: this.num(q.p.median, 1) }),
      },
    ];
  }

  protected heatTip(runner: string, d: number, h: number, minutes: number): TipRow[] {
    return [
      {
        swatch: null,
        label: `${runner} · ${this.weekdays()[d]} ${h}:00`,
        value: this.t('minutes', { n: minutes }),
      },
    ];
  }

  // Drill-down -------------------------------------------------------------------------------------------------------

  private itemRow(i: ItemMock): PanelRow {
    const p = PROJECTS.find((x) => x.slug === i.project);
    const total = i.waitH + i.buildH + i.reviewH;
    const onTracker = p?.tracker === 'console';
    const who = i.changesBy.map((r) => this.t(ROLE_KEYS[r])).join(', ');
    return {
      key: onTracker ? `${p?.key ?? ''}-${i.number}` : `PR #${i.pr}`,
      title: i.title,
      meta: [
        onTracker ? `PR #${i.pr}` : null,
        KIND_NAMES[this.langKey()][i.kind],
        MODEL_NAMES[i.devModel],
        i.rounds === 0 ? this.t('panelFirstPass') : this.t('panelReturned', { who: who || '—' }),
        this.scope() === null ? (p?.name ?? '') : null,
      ]
        .filter((x): x is string => x !== null && x !== '')
        .join(' · '),
      value: this.isOwner() ? this.usd(i.costUsd, 2) : this.daysText(total / 24),
      stages: onTracker
        ? [
            { cls: STAGE_CLASSES[0], share: i.waitH / total },
            { cls: STAGE_CLASSES[1], share: i.buildH / total },
            { cls: STAGE_CLASSES[2], share: i.reviewH / total },
          ]
        : null,
    };
  }

  protected openPanel(event: Event, panel: Panel): void {
    const opener = event.currentTarget;
    // Chart marks are SVG elements; both kinds take focus back when the panel closes.
    this.panelOpener = opener instanceof HTMLElement || opener instanceof SVGElement ? opener : null;
    this.tip.set(null);
    this.panel.set(panel);
    this.focusPanel();
  }

  private focusPanel(): void {
    this.doc.defaultView?.setTimeout(() => this.panelClose()?.nativeElement.focus(), 0);
  }

  protected closePanel(): void {
    if (this.panel() === null) return;
    this.panel.set(null);
    this.panelOpener?.focus();
    this.panelOpener = null;
  }

  protected leadPanel(bucket: Bucket, items: readonly ItemMock[]): Panel {
    return {
      title: this.t('panelLead', { when: this.bucketWhen(bucket) }),
      subtitle: this.t('panelTotal', { n: items.length }),
      rows: [...items]
        .sort((a, b) => b.waitH + b.buildH + b.reviewH - (a.waitH + a.buildH + a.reviewH))
        .map((i) => this.itemRow(i)),
    };
  }

  protected sprintPanel(sprint: number, items: readonly ItemMock[]): Panel {
    return {
      title: this.t('panelSprint', { n: sprint }),
      subtitle: this.t('panelTotal', { n: items.length }),
      rows: items.map((i) => this.itemRow(i)),
    };
  }

  protected spendPanel(bucket: Bucket): Panel {
    const items = this.v().prs.filter((i) => i.mergedDay >= bucket.from && i.mergedDay <= bucket.to);
    return {
      title: this.t('panelSpend', { when: this.bucketWhen(bucket) }),
      subtitle: this.t('panelTotal', { n: items.length }),
      rows: [...items].sort((a, b) => b.costUsd - a.costUsd).map((i) => this.itemRow(i)),
    };
  }

  protected reworkPanel(bucket: Bucket): Panel {
    const prs = this.v().prs.filter(
      (i) => i.mergedDay >= bucket.from && i.mergedDay <= bucket.to && i.rounds > 0,
    );
    return {
      title: this.t('panelRework', { when: this.bucketWhen(bucket) }),
      subtitle: this.t('panelTotal', { n: prs.length }),
      rows: [...prs].sort((a, b) => b.rounds - a.rounds).map((i) => this.itemRow(i)),
    };
  }

  protected modelPanel(model: string): Panel {
    const prs = this.v().prs.filter((i) => i.devModel === model);
    return {
      title: this.t('panelModel', { model: MODEL_NAMES[model as ModelKey] }),
      subtitle: this.t('panelTotal', { n: prs.length }),
      rows: [...prs].sort((a, b) => b.costUsd - a.costUsd).map((i) => this.itemRow(i)),
    };
  }

  protected itemPanel(i: ItemMock): Panel {
    return { title: this.t('panelItem'), subtitle: i.title, rows: [this.itemRow(i)] };
  }

  protected panelRows(panel: Panel): readonly PanelRow[] {
    return panel.rows.slice(0, PANEL_ROWS_MAX);
  }

  protected panelMore(panel: Panel): number {
    return Math.max(0, panel.rows.length - PANEL_ROWS_MAX);
  }

  private openInitialPanel(): void {
    const which = this.initialPanel();
    if (which === null || this.scenario() !== 'ready') return;
    const v = this.v();
    if (which === 'lead') {
      const stage = [...v.stages].reverse().find((s) => s.items.length > 0);
      if (stage !== undefined) this.panel.set(this.leadPanel(stage.bucket, stage.items));
    } else {
      const last = v.spendBars[v.spendBars.length - 1];
      if (last !== undefined) this.panel.set(this.spendPanel(last.bucket));
    }
  }

  // Template helpers -------------------------------------------------------------------------------------------------

  protected familyName(f: Family): string {
    return this.t(FAMILY_KEYS[f]);
  }

  protected familyHint(f: Family): string {
    return this.t(FAMILY_HINT_KEYS[f]);
  }

  protected familyClass(f: Family): string {
    return FAMILY_CLASS[f];
  }

  protected roleName(role: GateRole): string {
    return this.t(ROLE_KEYS[role]);
  }

  protected itemKey(i: ItemMock): string {
    const p = PROJECTS.find((x) => x.slug === i.project);
    return p?.tracker === 'console' ? `${p.key}-${i.number}` : `PR #${i.pr}`;
  }

  protected readonly liveRun = computed(() =>
    this.scope() === null || this.scope() === 'team-console'
      ? this.t('liveRun', { project: LIVE_PROJECT, n: 3, max: 20 })
      : null,
  );

  protected readonly updatedText = computed(() => this.t('updated', { time: UPDATED_AT }));
  protected readonly errorText = computed(() => this.t('sectionErrorBody', { time: ERROR_AT }));
  protected readonly liveRegion = computed(() =>
    this.t('liveRegion', { scope: this.scopeName(), range: this.rangeText(this.range()).toLowerCase() }),
  );
}
