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
import {
  SHADOW_WINDOW_MIN_DAYS,
  SHADOW_WINDOW_MIN_MERGED_PRS,
  type GateSource,
  gateSwitchBlockersOf,
  type GateSourceStatusDto,
  type GateSwitchBlocker,
  type ReviewJobRole,
} from '@shared/contracts';
import { GateApi, gateRoleOf, type GateFailure } from '@console/entities/gate';
import { LocalTimePipe, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button, Callout, Chip, ConfirmFailure, Sheet } from '@console/shared/ui';

/**
 * Nothing is drawn until the owner-only read answered: a member's 403 and a failed first read look the same from
 * here, and a member must never see the section, so neither draws it. A failed re-read keeps the last answer.
 */
type SwitchState =
  { readonly kind: 'pending' } | { readonly kind: 'ready'; readonly status: GateSourceStatusDto };

/**
 * Settings › Team › «Источник гейта» (#1106, owner decisions D5 (a) and Q3 (a)): which gate decides the project's
 * merges. Shown only once the Worker answered the owner-only read, so a member never sees it (not even loading). The
 * switch to the console is held back until every runner a review may land on holds every review key and the D1
 * shadow window is met; going back to GitHub is always open. A refusal stays in the confirm dialog, never swallowed.
 */
@Component({
  selector: 'tc-gate-source-switch',
  imports: [Button, Callout, Chip, LocalTimePipe, TranslocoPipe],
  templateUrl: './gate-source-switch.html',
  styleUrl: './gate-source-switch.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GateSourceSwitch {
  private readonly api = inject(GateApi);
  private readonly sheet = inject(Sheet);
  private readonly transloco = inject(TranslocoService);

  readonly slug = input.required<string>();

  protected readonly state = signal<SwitchState>({ kind: 'pending' });
  protected readonly announcement = signal('');
  protected readonly status = computed(() => {
    const state = this.state();
    return state.kind === 'ready' ? state.status : null;
  });
  protected readonly blockers = computed(() => {
    const status = this.status();
    return status === null ? [] : gateSwitchBlockersOf(status);
  });
  protected readonly minPrs = SHADOW_WINDOW_MIN_MERGED_PRS;
  protected readonly minDays = SHADOW_WINDOW_MIN_DAYS;

  constructor() {
    effect(() => {
      const slug = this.slug();
      untracked(() => void this.load(slug));
    });
  }

  protected rolesOf(roles: readonly ReviewJobRole[]): string {
    return roles.map((role) => gateRoleOf(role)).join(', ');
  }

  /** Held back: the reasons are already on screen under the button (its `aria-describedby`); say them once more. */
  protected toConsole(): void {
    const blockers = this.blockers();
    const status = this.status();
    if (blockers.length === 0) {
      void this.switchTo('console');
      return;
    }
    if (status !== null) {
      this.announcement.set(this.blockedText(blockers, status.shadow.mergedPrs, status.shadow.days));
    }
  }

  private blockedText(blockers: readonly GateSwitchBlocker[], prs: number, days: number): string {
    const params = { prs, minPrs: this.minPrs, days, minDays: this.minDays };
    return blockers
      .map((blocker) => this.transloco.translate(`gate.switch.blocked.${blocker}`, params))
      .join(' ');
  }

  protected async switchTo(target: GateSource): Promise<void> {
    const t = (key: string, params?: Record<string, unknown>): string =>
      this.transloco.translate(key, params);
    const slug = this.slug();
    const toConsole = target === 'console';
    const isDone = await this.sheet.confirm({
      title: t(toConsole ? 'gate.switch.confirm.consoleTitle' : 'gate.switch.confirm.githubTitle'),
      message: t(toConsole ? 'gate.switch.confirm.consoleBody' : 'gate.switch.confirm.githubBody'),
      confirmLabel: t(toConsole ? 'gate.switch.confirm.consoleAction' : 'gate.switch.confirm.githubAction'),
      errorMessage: t('gate.switch.refused.error'),
      action: async () => {
        const result = await this.api.setSource(slug, target);
        if (!result.ok) {
          const { held } = result.failure;
          if (held !== undefined) {
            // The Worker's hold outranks this page's last read (a key revoked since): show its reasons, re-read.
            void this.load(slug);
            throw new ConfirmFailure(this.blockedText(held.blockers, held.mergedPrs, held.days));
          }
          throw new ConfirmFailure(t(refusalKeyOf(result.failure)));
        }
      },
    });
    if (isDone) {
      this.announcement.set(t(toConsole ? 'gate.switch.saved.console' : 'gate.switch.saved.github'));
      await this.load(slug);
    }
  }

  private async load(slug: string): Promise<void> {
    const result = await this.api.status(slug);
    if (slug !== this.slug()) {
      return;
    }
    if (result.ok) {
      this.state.set({ kind: 'ready', status: result.value });
    } else if (result.failure.kind === 'forbidden' || result.failure.kind === 'not-found') {
      this.state.set({ kind: 'pending' });
    }
  }
}

function refusalKeyOf(failure: GateFailure): string {
  switch (failure.kind) {
    case 'forbidden':
      return 'gate.switch.refused.forbidden';
    case 'offline':
    case 'timeout':
      return 'gate.switch.refused.offline';
    default:
      return 'gate.switch.refused.error';
  }
}
