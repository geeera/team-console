import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  untracked,
  viewChild,
} from '@angular/core';
import { localTimeOf, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button, Callout, CopyCode, Icon, Spinner } from '@console/shared/ui';
import {
  CLAUDE_INSTALL_COMMAND,
  LINUX_LOG_COMMAND,
  LINUX_STATUS_COMMAND,
  RUNBOOK_LINUX_URL,
  RUNBOOK_UPDATE_URL,
  RUNNER_LOG_PATH,
  SELF_CHECK_COMMAND,
  SETUP_CREDENTIAL_COMMAND,
  SETUP_CREDENTIAL_REPLACE_COMMAND,
  SETUP_TOOLCHAIN_COMMAND,
  type RunnerPlatform,
} from './runner-host';
import {
  checkTitleKeyOf,
  checkToneOf,
  isCheckInFlight,
  offersCheckRetry,
  type CheckView,
} from './runner-check-view';

/** Stands in for `{{version}}` while the sentence is split around it; never in a translation. */
const VERSION_SLOT = '';

let nextPanelId = 0;

/**
 * «Проверка раннера» on the wizard's step 4b (#1059 PR 3, UX §12.3–12.6) and in the runner card's check sheet
 * (#1062): one state at a time, C0–C9, with the fix for the runner's platform and one retry button that stays in
 * place (`aria-disabled`, never `disabled`), so focus never drops while a check runs. Presentational: a
 * `RunnerCheckFlow` decides the state. Nothing from the wire is rendered but `claudeVersion`, as a text node inside
 * `<bdi>`; a failure is a result, never a `danger` callout.
 */
@Component({
  selector: 'tc-runner-check-panel',
  imports: [Button, Callout, CopyCode, Icon, NgTemplateOutlet, Spinner, TranslocoPipe],
  template: `
    <section
      class="check"
      data-testid="runner-check"
      [attr.data-state]="view().kind"
      [attr.aria-labelledby]="panelId + '-heading'"
      [attr.aria-busy]="inFlight() ? 'true' : null"
    >
      <!-- One level under the step's h3 in the wizard, under the sheet's h2 on the runner card (#1062). -->
      @if (headingLevel() === 3) {
        <h3 class="check__heading" tabindex="-1" #heading [id]="panelId + '-heading'">
          {{ 'runners.check.heading' | transloco }}
        </h3>
      } @else {
        <h4 class="check__heading" tabindex="-1" #heading [id]="panelId + '-heading'">
          {{ 'runners.check.heading' | transloco }}
        </h4>
      }
      @if (tone(); as tone) {
        <div tc-callout class="check__result" [tone]="tone">
          <ng-container *ngTemplateOutlet="state" />
        </div>
      } @else {
        <div class="check__result">
          <ng-container *ngTemplateOutlet="state" />
        </div>
      }
      @if (showsRetry()) {
        <p class="check__retry">
          <button
            tc-button
            size="sm"
            type="button"
            data-testid="runner-check-start"
            [loading]="inFlight()"
            [attr.aria-disabled]="retryDisabled() ? 'true' : null"
            [attr.aria-describedby]="retryReasonId()"
            (click)="press()"
            (focus)="retryFocus($event)"
            (blur)="retryFocus($event)"
          >
            {{ retryLabelKey() | transloco }}
          </button>
          @if (!browserOnline()) {
            <span class="tc-sr-only" [id]="panelId + '-offline'">{{
              'runners.wizard.offlineReason' | transloco
            }}</span>
          }
        </p>
      }
    </section>

    <ng-template #state>
      <p
        class="check__status"
        data-testid="runner-check-title"
        [id]="panelId + '-status'"
        [class.check__status--plain]="view().kind === 'idle'"
      >
        @if (inFlight()) {
          <tc-spinner />
        } @else if (view().kind === 'passed') {
          <tc-icon name="check" size="sm" />
        } @else if (tone() !== null) {
          <tc-icon name="alert" size="sm" />
        }
        <span>{{ title() }}</span>
      </p>
      @switch (view().kind) {
        @case ('queued') {
          <p class="check__line">
            {{ (queuedSlow() ? 'runners.check.queuedSlow' : 'runners.check.queuedSub') | transloco }}
          </p>
        }
        @case ('running') {
          <p class="check__line">{{ 'runners.check.runningSub' | transloco }}</p>
        }
        @case ('passed') {
          <p class="check__line" data-testid="runner-check-passed">
            @if (version(); as version) {
              {{ passedSentence()[0] }}<bdi dir="auto" data-testid="runner-check-version">{{ version }}</bdi
              >{{ passedSentence()[1] }}
            } @else {
              {{ passedSentence()[0].trimEnd() }}{{ passedSentence()[1] }}
            }
          </p>
          <p class="check__line check__quiet">{{ 'runners.check.passed.note' | transloco }}</p>
        }
        @case ('offline') {
          <p class="check__line">{{ 'runners.check.offline.' + cause() | transloco }}</p>
          <p class="check__line">{{ 'runners.check.offline.fix' | transloco }}</p>
          <ng-container *ngTemplateOutlet="machineFix" />
          @if (cause() === 'notPickedUp') {
            <p class="check__line">
              {{ 'runners.check.offline.update' | transloco }}
              <ng-container *ngTemplateOutlet="updateLink" />
            </p>
          }
        }
        @case ('claude') {
          <p class="check__line">{{ 'runners.check.claude.' + cause() | transloco }}</p>
          <p class="check__line">{{ 'runners.check.claude.fix' + platformSuffix() | transloco }}</p>
          @if (platform() === 'linux') {
            <ng-container *ngTemplateOutlet="linuxLink" />
          } @else {
            <tc-copy-code
              data-testid="runner-check-toolchain"
              [code]="claudeInstall"
              [regionLabel]="'runners.check.region.toolchain' | transloco"
              [ariaLabel]="'runners.check.copyAria.toolchain' | transloco"
              [copyLabel]="'runners.enrol.copy' | transloco"
              [copiedLabel]="'runners.enrol.copied' | transloco"
              [failedNote]="'runners.enrol.copyFailed' | transloco"
            />
            <ng-container *ngTemplateOutlet="setupFix; context: { $implicit: setupToolchain }" />
          }
        }
        @case ('credential') {
          <p class="check__line">
            {{ 'runners.check.credential.' + cause() + platformSuffix() | transloco }}
          </p>
          @if (platform() === 'linux') {
            <p class="check__line">{{ 'runners.check.credential.fixLinux' | transloco }}</p>
            <ng-container *ngTemplateOutlet="linuxLink" />
          } @else if (cause() === 'missing') {
            <p class="check__line">{{ 'runners.check.credential.fixMac' | transloco }}</p>
            <ng-container *ngTemplateOutlet="setupFix; context: { $implicit: setupCredential }" />
          } @else {
            <!-- A saved sign-in that is unreadable or refused is kept by setup unless it is replaced. -->
            <p class="check__line">{{ 'runners.check.credential.fixMacReplace' | transloco }}</p>
            <ng-container *ngTemplateOutlet="setupFix; context: { $implicit: setupCredentialReplace }" />
          }
        }
        @case ('host') {
          <p class="check__line">{{ 'runners.check.host.body' + platformSuffix() | transloco }}</p>
          <ng-container *ngTemplateOutlet="machineFix" />
        }
        @case ('unknown') {
          <p class="check__line">{{ 'runners.check.unknown.body' | transloco }}</p>
        }
        @case ('outdated') {
          <p class="check__line">{{ 'runners.check.outdated.body' | transloco }}</p>
          <p class="check__line"><ng-container *ngTemplateOutlet="updateLink" /></p>
        }
        @case ('idle') {}
        @case ('starting') {}
        @case ('rateLimited') {}
        @default {
          <p class="check__line">{{ 'runners.check.' + view().kind + '.body' | transloco }}</p>
        }
      }
    </ng-template>

    <ng-template #machineFix>
      <tc-copy-code
        data-testid="runner-check-self-check"
        [code]="selfCheck()"
        [regionLabel]="'runners.wizard.slow.region' | transloco"
        [ariaLabel]="'runners.wizard.slow.copyAria' | transloco"
        [copyLabel]="'runners.enrol.copy' | transloco"
        [copiedLabel]="'runners.enrol.copied' | transloco"
        [failedNote]="'runners.enrol.copyFailed' | transloco"
      />
      <p class="check__line">{{ 'runners.wizard.slow.log' | transloco: { path: logPath() } }}</p>
    </ng-template>

    <ng-template #setupFix let-command>
      <tc-copy-code
        data-testid="runner-check-setup"
        [code]="command"
        [regionLabel]="'runners.check.region.setup' | transloco"
        [ariaLabel]="'runners.check.copyAria.setup' | transloco"
        [copyLabel]="'runners.enrol.copy' | transloco"
        [copiedLabel]="'runners.enrol.copied' | transloco"
        [failedNote]="'runners.enrol.copyFailed' | transloco"
      />
    </ng-template>

    <ng-template #linuxLink>
      <p class="check__line">
        <a [href]="linuxUrl" target="_blank" rel="noopener noreferrer"
          >{{ 'runners.check.claude.linuxLink' | transloco }} <tc-icon name="external" size="sm" /><span
            class="tc-sr-only"
          >
            {{ 'runners.wizard.newTab' | transloco }}</span
          ></a
        >
      </p>
    </ng-template>

    <ng-template #updateLink>
      <a [href]="updateUrl" target="_blank" rel="noopener noreferrer" data-testid="runner-check-update"
        >{{ 'runners.wizard.online.update' | transloco }} <tc-icon name="external" size="sm" /><span
          class="tc-sr-only"
        >
          {{ 'runners.wizard.newTab' | transloco }}</span
        ></a
      >
    </ng-template>
  `,
  styleUrl: './runner-check-panel.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunnerCheckPanel {
  private readonly transloco = inject(TranslocoService);
  private readonly injector = inject(Injector);

  readonly view = input.required<CheckView>();
  readonly platform = input<RunnerPlatform>('mac');
  /** Whether this caller may start a check: an owner of the account (a 403 takes it away, §6 state 20). */
  readonly canStart = input(true);
  readonly browserOnline = input(true);
  /** C9: false until the 429's `Retry-After` has passed; the button stays where it is, `aria-disabled`. */
  readonly retryReady = input(true);
  /** C2's sub-line after `CHECK_QUEUED_SLOW_MS` in `queued`. */
  readonly queuedSlow = input(false);
  /** The panel's heading level: 4 inside the wizard's step (h3), 3 as the body of its own sheet (h2). */
  readonly headingLevel = input<3 | 4>(4);
  readonly start = output();

  protected readonly panelId = `tc-check-panel-${nextPanelId++}`;
  protected readonly claudeInstall = CLAUDE_INSTALL_COMMAND;
  protected readonly setupToolchain = SETUP_TOOLCHAIN_COMMAND;
  protected readonly setupCredential = SETUP_CREDENTIAL_COMMAND;
  protected readonly setupCredentialReplace = SETUP_CREDENTIAL_REPLACE_COMMAND;
  protected readonly linuxUrl = RUNBOOK_LINUX_URL;
  protected readonly updateUrl = RUNBOOK_UPDATE_URL;

  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  /** Whether focus was on the retry button when it last moved; not a signal, read only once the button goes. */
  private retryFocused = false;

  protected readonly inFlight = computed(() => isCheckInFlight(this.view()));
  protected readonly tone = computed(() => checkToneOf(this.view()));
  protected readonly platformSuffix = computed(() => (this.platform() === 'linux' ? 'Linux' : 'Mac'));
  protected readonly showsRetry = computed(() => this.canStart() && offersCheckRetry(this.view()));
  protected readonly retryDisabled = computed(
    () => this.inFlight() || !this.browserOnline() || !this.retryReady(),
  );
  protected readonly retryLabelKey = computed(() => {
    const kind = this.view().kind;
    if (this.inFlight()) {
      return 'runners.check.busy';
    }
    return kind === 'idle' ? 'runners.check.start' : 'runners.check.again';
  });
  protected readonly retryReasonId = computed((): string | null => {
    if (!this.browserOnline()) {
      return `${this.panelId}-offline`;
    }
    return this.view().kind === 'rateLimited' ? `${this.panelId}-status` : null;
  });
  protected readonly cause = computed(() => {
    const view = this.view();
    return 'cause' in view ? view.cause : '';
  });
  protected readonly version = computed(() => {
    const view = this.view();
    return view.kind === 'passed' ? view.version : null;
  });
  protected readonly title = computed(() => {
    const view = this.view();
    const key = checkTitleKeyOf(view, this.platform());
    return view.kind === 'rateLimited'
      ? this.transloco.translate(key, { time: localTimeOf(view.until, this.transloco.getActiveLang()) })
      : this.transloco.translate(key);
  });
  /** The pass sentence as text around the version, so the version alone sits in `<bdi>` (N11). */
  protected readonly passedSentence = computed((): readonly [string, string] => {
    const sentence = this.transloco.translate(`runners.check.passed.body${this.platformSuffix()}`, {
      version: VERSION_SLOT,
    });
    const [before = '', after = ''] = sentence.split(VERSION_SLOT);
    return [before, after];
  });
  protected readonly selfCheck = computed(() =>
    this.platform() === 'linux' ? LINUX_STATUS_COMMAND : SELF_CHECK_COMMAND,
  );
  protected readonly logPath = computed(() =>
    this.platform() === 'linux' ? LINUX_LOG_COMMAND : RUNNER_LOG_PATH,
  );

  constructor() {
    // §12.5: in C7 revoked, C7 unsupported and C8 the button goes; focus on it moves to the panel's heading.
    effect(() => {
      if (this.showsRetry() || !this.retryFocused) {
        return;
      }
      untracked(() =>
        afterNextRender(
          () => {
            const heading = this.heading().nativeElement;
            const active = heading.ownerDocument.activeElement;
            if (this.retryFocused && (active === null || active === heading.ownerDocument.body)) {
              heading.focus();
            }
            this.retryFocused = false;
          },
          { injector: this.injector },
        ),
      );
    });
  }

  /**
   * Chromium fires `blur` on a focused button as it is removed, before the effect above runs, and with no
   * `relatedTarget`. Only a blur that hands focus to another element clears the mark, so removal never does.
   */
  protected retryFocus(event: FocusEvent): void {
    if (event.type === 'focus') {
      this.retryFocused = true;
    } else if (event.relatedTarget !== null) {
      this.retryFocused = false;
    }
  }

  protected press(): void {
    if (!this.retryDisabled()) {
      this.start.emit();
    }
  }
}
