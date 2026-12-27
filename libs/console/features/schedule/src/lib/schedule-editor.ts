import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SCHEDULE_ENTRIES_MAX, WEEKDAYS, type ScheduleDto, type Weekday } from '@shared/contracts';
import { ScheduleApi, needsConsent, scheduleLineOf, type ScheduleFailure } from '@console/entities/schedule';
import { LocalDayPipe, LocalTimePipe, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import {
  Button,
  Callout,
  Field,
  Icon,
  Select,
  Sheet,
  Switch,
  TickConfirmSheet,
  TimeField,
  ToggleChip,
  ToggleChipGroup,
  type TickConfirmData,
} from '@console/shared/ui';
import { firstValueFrom } from 'rxjs';
import {
  draftOf,
  draftProblemOf,
  entryErrorOf,
  inputOf,
  isDraftChanged,
  timezonesWith,
  withDayToggled,
  withEntryAdded,
  withEntryRemoved,
  withTime,
  type DraftEntry,
  type ScheduleDraft,
} from './schedule-draft';

type EditorState =
  | { readonly kind: 'loading' }
  /** A 403/404 draws nothing: the section is not this caller's to see. */
  | { readonly kind: 'hidden' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly schedule: ScheduleDto };

/**
 * Settings › Team › «Расписание» (#1037, owner decisions Q1–Q7): when the team starts a run by itself. The owner edits
 * a draft (on/off, timezone, up to seven times of the week) and saves it explicitly; switching it on under a Claude
 * subscription asks for the unattended-use consent first (the Worker judges it again). A member reads the times as
 * text. Refusals stay on screen, never swallowed; the polite status line says what a save did.
 */
@Component({
  selector: 'tc-schedule-editor',
  imports: [
    Button,
    Callout,
    Field,
    FormsModule,
    Icon,
    LocalDayPipe,
    LocalTimePipe,
    Select,
    Switch,
    TimeField,
    ToggleChip,
    ToggleChipGroup,
    TranslocoPipe,
  ],
  templateUrl: './schedule-editor.html',
  styleUrl: './schedule-editor.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ScheduleEditor {
  private readonly api = inject(ScheduleApi);
  private readonly sheet = inject(Sheet);
  private readonly transloco = inject(TranslocoService);

  readonly slug = input.required<string>();
  /** All work of the project's account is stopped (#1559): a slot that comes due is skipped. */
  readonly isStopped = input(false);

  protected readonly weekdays = WEEKDAYS;
  protected readonly entriesMax = SCHEDULE_ENTRIES_MAX;
  protected readonly state = signal<EditorState>({ kind: 'loading' });
  protected readonly draft = signal<ScheduleDraft | null>(null);
  protected readonly saving = signal(false);
  protected readonly saveError = signal<string | null>(null);
  protected readonly announcement = signal('');

  protected readonly schedule = computed(() => {
    const state = this.state();
    return state.kind === 'ready' ? state.schedule : null;
  });
  protected readonly canManage = computed(() => this.schedule()?.canManage === true);
  protected readonly timezoneOptions = computed(() =>
    timezonesWith(this.draft()?.timezone ?? 'UTC').map((zone) => ({ value: zone, label: zone })),
  );
  protected readonly problem = computed(() => {
    const draft = this.draft();
    return draft === null ? null : draftProblemOf(draft);
  });
  protected readonly changed = computed(() => {
    const draft = this.draft();
    const schedule = this.schedule();
    return draft !== null && schedule !== null && isDraftChanged(draft, schedule);
  });
  protected readonly line = computed(() => {
    const schedule = this.schedule();
    return schedule === null ? null : scheduleLineOf(schedule);
  });

  constructor() {
    effect(() => {
      const slug = this.slug();
      untracked(() => void this.load(slug));
    });
  }

  protected entryError(entry: DraftEntry): string | null {
    const error = entryErrorOf(entry);
    return error === null ? null : this.transloco.translate(`schedule.error.${error}`);
  }

  protected daysText(entry: DraftEntry): string {
    return entry.days.map((day) => this.transloco.translate(`schedule.day.${day}`)).join(', ');
  }

  protected setEnabled(enabled: boolean): void {
    this.edit((draft) => ({ ...draft, enabled }));
  }

  protected setTimezone(timezone: string): void {
    this.edit((draft) => ({ ...draft, timezone }));
  }

  protected toggleDay(index: number, day: Weekday): void {
    this.edit((draft) => withDayToggled(draft, index, day));
  }

  /** The kit time field holds `HH:MM` or nothing; an emptied entry is nothing, so the field keeps what is typed. */
  protected timeOf(time: string): string | null {
    return time === '' ? null : time;
  }

  protected setTime(index: number, time: string): void {
    this.edit((draft) => withTime(draft, index, time));
  }

  protected addEntry(): void {
    this.edit(withEntryAdded);
  }

  protected removeEntry(index: number): void {
    this.edit((draft) => withEntryRemoved(draft, index));
  }

  protected discard(): void {
    const schedule = this.schedule();
    if (schedule !== null) {
      this.draft.set(draftOf(schedule));
      this.saveError.set(null);
    }
  }

  protected async save(): Promise<void> {
    const draft = this.draft();
    const schedule = this.schedule();
    if (draft === null || schedule === null || this.saving() || this.problem() !== null) {
      return;
    }
    const consent = needsConsent(schedule, draft.enabled) ? await this.askConsent() : false;
    if (needsConsent(schedule, draft.enabled) && !consent) {
      return;
    }
    await this.send(draft, consent, true);
  }

  private async send(draft: ScheduleDraft, consent: boolean, mayAsk: boolean): Promise<void> {
    const slug = this.slug();
    this.saving.set(true);
    this.saveError.set(null);
    const result = await this.api.save(slug, inputOf(draft, consent));
    this.saving.set(false);
    if (slug !== this.slug()) {
      return;
    }
    if (result.ok) {
      this.state.set({ kind: 'ready', schedule: result.value });
      this.draft.set(draftOf(result.value));
      this.announcement.set(this.transloco.translate('schedule.saved'));
      return;
    }
    // The access source moved to a subscription since the read: ask now, once, and send the same draft again.
    if (result.failure.kind === 'consent-required' && mayAsk && (await this.askConsent())) {
      await this.send(draft, true, false);
      return;
    }
    this.saveError.set(this.transloco.translate(saveErrorKeyOf(result.failure)));
  }

  private async askConsent(): Promise<boolean> {
    const t = (key: string): string => this.transloco.translate(key);
    const data: TickConfirmData = {
      warning: t('teamConfig.access.risk'),
      lines: [t('schedule.consent.body')],
      tick: t('schedule.consent.tick'),
      missing: t('schedule.consent.missing'),
      confirm: t('schedule.consent.confirm'),
      cancel: t('schedule.cancel'),
      testIds: { tick: 'schedule-consent-tick', confirm: 'schedule-consent-ok' },
    };
    const ref = this.sheet.open<boolean, TickConfirmData>(TickConfirmSheet, {
      title: t('schedule.consent.title'),
      role: 'alertdialog',
      data,
    });
    return (await firstValueFrom(ref.closed)) === true;
  }

  private edit(change: (draft: ScheduleDraft) => ScheduleDraft): void {
    const draft = this.draft();
    if (draft !== null) {
      this.draft.set(change(draft));
      this.saveError.set(null);
    }
  }

  protected async load(slug: string): Promise<void> {
    this.state.set({ kind: 'loading' });
    const result = await this.api.read(slug);
    if (slug !== this.slug()) {
      return;
    }
    if (result.ok) {
      this.state.set({ kind: 'ready', schedule: result.value });
      this.draft.set(draftOf(result.value));
    } else {
      this.state.set(
        result.failure.kind === 'forbidden' || result.failure.kind === 'not-found'
          ? { kind: 'hidden' }
          : { kind: 'failed' },
      );
    }
  }
}

function saveErrorKeyOf(failure: ScheduleFailure): string {
  switch (failure.kind) {
    case 'forbidden':
      return 'schedule.refused.forbidden';
    case 'consent-required':
      return 'schedule.refused.consent';
    case 'invalid':
      return 'schedule.refused.invalid';
    case 'offline':
    case 'timeout':
      return 'schedule.refused.offline';
    default:
      return 'schedule.refused.error';
  }
}
