import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LimitsFormat, RunnerLimitsStore } from '@console/entities/runner-limits';
import { NetworkStatus } from '@console/shared/api';
import { localDayOf } from '@console/shared/i18n';
import {
  Button,
  Chip,
  ConfirmFailure,
  focusAfterRender,
  NumberInput,
  numberInputValueOf,
  NumberStepper,
  SaveBar,
  Sheet,
  Switch,
  Toaster,
} from '@console/shared/ui';
import { DEFAULT_LIMIT_POLICY, type LimitPolicyDto, type LimitsRunnerDto } from '@shared/contracts';
import {
  changesOf,
  draftErrorsOf,
  draftOf,
  policyOfDraft,
  previewOf,
  type DraftChange,
  type DraftField,
  type PolicyDraft,
} from './policy-draft';

const SAVE_FAILURE_KEYS = {
  stale: 'limits.policy.error.stale',
  forbidden: 'limits.policy.error.forbidden',
  offline: 'limits.policy.error.offline',
  invalid: 'limits.policy.error.failed',
  error: 'limits.policy.error.failed',
} as const;

/**
 * «Сколько сессий одновременно» (#1326 UX §8): the account's usage → sessions rule. Nothing saves on change: edits make
 * a draft, the shared save bar opens a confirm with «было → стало», and the save is compare-and-set — a rule changed in
 * another window refuses with 409, keeps the draft and saves over the new version on «Повторить».
 */
@Component({
  selector: 'tc-limit-policy-editor',
  imports: [Button, Chip, FormsModule, NumberInput, NumberStepper, SaveBar, Switch],
  templateUrl: './limit-policy-editor.html',
  styleUrl: './limit-policy-editor.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LimitPolicyEditor {
  private readonly store = inject(RunnerLimitsStore);
  private readonly sheet = inject(Sheet);
  private readonly toaster = inject(Toaster);
  private readonly network = inject(NetworkStatus);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly format = inject(LimitsFormat);
  private readonly injector = inject(Injector);

  /** The runners whose current readings the preview applies the draft to. */
  readonly runners = input<readonly LimitsRunnerDto[]>([]);

  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');

  protected readonly words = this.format.words;
  protected readonly stored = computed(() => this.store.data()?.policy ?? null);
  private readonly base = signal<LimitPolicyDto>(DEFAULT_LIMIT_POLICY);
  protected readonly draft = signal<PolicyDraft>(draftOf(DEFAULT_LIMIT_POLICY));
  private readonly touched = signal<ReadonlySet<DraftField>>(new Set());
  private readonly showsAllErrors = signal(false);

  protected readonly changes = computed(() => changesOf(this.base(), this.draft()));
  protected readonly isDirty = computed(() => this.changes().length > 0);
  private readonly errors = computed(() => draftErrorsOf(this.draft()));
  protected readonly preview = computed(() => {
    const policy = policyOfDraft(this.draft());
    return policy === null ? null : previewOf(policy, this.runners(), new Date());
  });
  protected readonly lastBoundary = computed(() => this.draft().boundaries.at(-1) ?? '');
  protected readonly offReason = computed(() => {
    if (!this.network.online()) {
      return this.words().t('limits.policy.offlineSave');
    }
    const count = this.errors().length;
    return count > 0 ? this.words().t('limits.policy.fix', { n: count }) : null;
  });

  constructor() {
    // A read brings the stored rule; it replaces the draft only while there is nothing unsaved in it.
    effect(() => {
      const stored = this.stored();
      if (stored === null) {
        return;
      }
      untracked(() => {
        if (!this.isDirty()) {
          this.base.set(stored.policy);
          this.draft.set(draftOf(stored.policy));
        }
      });
    });
  }

  protected boundaryOf(index: number): DraftField {
    return `boundary-${index}`;
  }

  protected sessionsOf(index: number): DraftField {
    return `sessions-${index}`;
  }

  protected errorOf(field: DraftField): string | null {
    if (!this.showsAllErrors() && !this.touched().has(field)) {
      return null;
    }
    const error = this.errors().find((candidate) => candidate.field === field);
    return error === undefined ? null : this.words().t(error.key, error.params);
  }

  protected errorId(field: DraftField): string {
    return `tc-limit-policy-error-${field}`;
  }

  protected bandLabel(index: number): string {
    const words = this.words();
    const boundaries = this.draft().boundaries;
    return index === 0
      ? words.t('limits.policy.band.first', { to: boundaries[0] ?? '' })
      : words.t('limits.policy.band.middle', {
          from: boundaries[index - 1] ?? '',
          to: boundaries[index] ?? '',
        });
  }

  protected sessionsText(n: number): string {
    return n === 0 ? this.words().t('limits.policy.wait') : this.words().plural('limits.policy.sessions', n);
  }

  protected setEnabled(enabled: boolean): void {
    this.draft.update((draft) => ({ ...draft, enabled }));
  }

  protected readonly boundaryNumberOf = numberInputValueOf;

  /** The field reads a number, or `null` (empty, or text that is no number): both are the boundary error. */
  protected setBoundaryNumber(index: number, read: number | null): void {
    this.setBoundary(index, read === null ? '' : String(read));
  }

  private setBoundary(index: number, text: string): void {
    this.draft.update((draft) => ({
      ...draft,
      boundaries: draft.boundaries.map((value, at) => (at === index ? text : value)),
    }));
  }

  protected setSessions(index: number, sessions: number): void {
    this.draft.update((draft) => ({
      ...draft,
      sessions: draft.sessions.map((value, at) => (at === index ? sessions : value)),
    }));
    this.touch(`sessions-${index}`);
  }

  protected setWarning(warning: number): void {
    this.draft.update((draft) => ({ ...draft, warning }));
  }

  protected touch(field: DraftField): void {
    this.touched.update((fields) => new Set([...fields, field]));
  }

  /** «Вернуть по умолчанию» fills the draft; it never saves on its own. */
  protected restoreDefaults(): void {
    this.draft.set(draftOf(DEFAULT_LIMIT_POLICY));
  }

  protected discard(): void {
    this.draft.set(draftOf(this.base()));
    this.touched.set(new Set());
    this.showsAllErrors.set(false);
  }

  protected changedText(): string {
    const stored = this.stored();
    const words = this.words();
    if (stored === null || stored.changed === null) {
      return words.t('limits.policy.default');
    }
    const { at, byYou } = stored.changed;
    const day = localDayOf(at, words.lang);
    return byYou
      ? words.t('limits.policy.changed', { who: words.t('limits.policy.you'), day, time: words.time(at) })
      : words.t('limits.policy.changedAnon', { day, time: words.time(at) });
  }

  protected previewText(): string {
    const rows = this.preview();
    const words = this.words();
    if (rows === null) {
      return '';
    }
    const list =
      rows.length === 0
        ? words.t('limits.policy.previewNone')
        : rows
            .map((row) => {
              if (row.cap === null) {
                return words.t('limits.policy.previewFree', { runner: row.runner });
              }
              return row.cap === 0
                ? words.t('limits.policy.previewWait', { runner: row.runner })
                : words.t('limits.policy.previewUpTo', { runner: row.runner, n: row.cap });
            })
            .join(', ');
    return words.t('limits.policy.preview', { list });
  }

  /** «Проверить и сохранить»: an invalid draft shows every message and focuses the first; a valid one asks first. */
  protected async review(): Promise<void> {
    const first = this.errors()[0];
    if (first !== undefined) {
      this.showsAllErrors.set(true);
      this.host.nativeElement.querySelector<HTMLElement>(`[data-field="${first.field}"]`)?.focus();
      return;
    }
    const policy = policyOfDraft(this.draft());
    if (policy === null) {
      return;
    }
    const words = this.words();
    const isSaved = await this.sheet.confirm({
      title: words.t('limits.policy.confirm.title'),
      message: words.t('limits.policy.confirm.body'),
      items: this.changes().map((change) => this.changeText(change)),
      confirmLabel: words.t('limits.policy.confirm.ok'),
      cancelLabel: words.t('limits.policy.confirm.cancel'),
      retryLabel: words.t('limits.policy.confirm.retry'),
      action: () => this.save(policy),
    });
    if (isSaved) {
      this.touched.set(new Set());
      this.showsAllErrors.set(false);
      focusAfterRender(() => this.heading(), { injector: this.injector });
      this.toaster.show(words.t('limits.policy.saved'));
    }
  }

  /** The route guard's question while a draft is unsaved. */
  async confirmLeave(): Promise<boolean> {
    if (!this.isDirty()) {
      return true;
    }
    const words = this.words();
    return this.sheet.confirm({
      title: words.t('limits.policy.leave'),
      message: words.plural('limits.policy.bar.count', this.changes().length),
      confirmLabel: words.t('limits.policy.leaveGo'),
      cancelLabel: words.t('limits.policy.leaveStay'),
      tone: 'danger',
    });
  }

  private async save(policy: LimitPolicyDto): Promise<void> {
    // The revision of the newest read: after a 409 the refresh below brings the one «Повторить» saves over.
    const revision = this.stored()?.revision ?? 0;
    const isDefault = JSON.stringify(policy) === JSON.stringify(DEFAULT_LIMIT_POLICY);
    const result = await this.store.savePolicy(isDefault ? null : policy, revision);
    if (result.ok) {
      this.base.set(result.value.policy);
      this.draft.set(draftOf(result.value.policy));
      return;
    }
    if (result.failure === 'stale') {
      await this.store.refresh();
    }
    throw new ConfirmFailure(this.words().t(SAVE_FAILURE_KEYS[result.failure]));
  }

  private changeText(change: DraftChange): string {
    const words = this.words();
    const row = (label: string, before: string, after: string): string =>
      words.t('limits.policy.confirm.row', { label, before, after });
    switch (change.kind) {
      case 'enabled':
        return row(
          words.t('limits.policy.enabled'),
          words.t(change.before ? 'limits.policy.on' : 'limits.policy.off'),
          words.t(change.after ? 'limits.policy.on' : 'limits.policy.off'),
        );
      case 'boundary':
        return row(
          words.t('limits.policy.boundaryAria', { n: change.index + 1 }),
          words.percent(change.before),
          words.percent(change.after),
        );
      case 'sessions':
        return row(
          this.bandLabel(change.index),
          this.sessionsText(change.before),
          this.sessionsText(change.after),
        );
      case 'warning':
        return row(
          words.t('limits.status.allowed_warning'),
          this.sessionsText(change.before),
          this.sessionsText(change.after),
        );
    }
  }
}
