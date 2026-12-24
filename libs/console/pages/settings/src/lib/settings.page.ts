import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { AppInfoStore, DeploymentStore } from '@console/entities/app-info';
import { EnvironmentCopy, EnvironmentStatusStore, entryChipOf } from '@console/entities/environment';
import { connectOutcomeOf } from '@console/entities/github-connection';
import { ADD_PROJECT_URL, projectSetupRouteOf, ProjectsStore } from '@console/entities/project';
import { GitHubConnectionCard } from '@console/features/connect-github';
import { InstallSettings } from '@console/features/install-app';
import { FOCUS_APP_SETTINGS_STATE, PushSettingsCard } from '@console/features/push-subscribe';
import { SkinSetting } from '@console/features/skin-setting';
import {
  CONSOLE_LANGS,
  ConsoleLanguage,
  isConsoleLang,
  nativeNameOf,
  TranslocoPipe,
} from '@console/shared/i18n';
import {
  Button,
  Chip,
  Field,
  Icon,
  isPhoneSignal,
  List,
  ListRow,
  Select,
  type SelectOption,
  SplitSection,
  SrOnlyWithTopBar,
  StateBlock,
} from '@console/shared/ui';
import { CONSOLE_ENVIRONMENT_PATH } from './environment/environment-paths';
import { readNavigationState } from './settings-navigation';

/** The row groups above the operator section, named so `@for` can track and reorder them (#1544 rework). */
export type SettingsGroupKey = 'connections' | 'device' | 'projects';

/**
 * `/settings` (#24): a «Проекты» group (#1547 P1-4) leading to each project's own settings, then the GitHub
 * connection, installing the app (#761) and the look (#1179), notifications, Runners, the language switch, the
 * console operator's environment row (#750, operator only) and the build facts. Adding a project is still All
 * projects' job (#194, `ADD_PROJECT_URL`); this group only points at a project already registered.
 */
@Component({
  selector: 'tc-settings-page',
  imports: [
    Button,
    Chip,
    Field,
    GitHubConnectionCard,
    Icon,
    InstallSettings,
    List,
    ListRow,
    NgTemplateOutlet,
    PushSettingsCard,
    Select,
    SkinSetting,
    SplitSection,
    SrOnlyWithTopBar,
    StateBlock,
    TranslocoPipe,
  ],
  templateUrl: './settings.page.html',
  styleUrl: './settings.page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SettingsPage {
  private readonly language = inject(ConsoleLanguage);
  private readonly router = inject(Router);

  /**
   * #1544: on a phone, «Это устройство» (push included) goes first so the switch is on the first screen; desktop
   * keeps Подключения first. A `@media` + CSS `order` would move the groups visually only, leaving the tab/reading
   * order as Подключения-then-device under a visual device-then-Подключения — a mismatch (WCAG 2.4.3). So the DOM
   * itself is reordered from this signal instead, the shared `isPhoneSignal()` the overview, needs-you and
   * project-space pages already use.
   */
  protected readonly isPhone = isPhoneSignal();
  /**
   * Which group's `ng-template` comes first, as a `@for` track value (#1544 rework): on `isPhone()` toggling across a
   * resize or a rotation, `@for` tracks the group keys themselves, so Angular moves the existing views instead of
   * destroying and recreating them — crossing the breakpoint must not lose the GitHub card's post-disconnect
   * `manageUrl`, replay the OAuth outcome, close an open install guide, or drop focus. «Проекты» (#1547 P1-4) leads
   * on the desktop, where it is the page's prominent entry point, but trails behind «Это устройство» on the phone so
   * the push switch still needs no scroll on the first screen (#1544).
   */
  protected readonly groupOrder = computed<readonly SettingsGroupKey[]>(() =>
    this.isPhone() ? ['device', 'connections', 'projects'] : ['projects', 'connections', 'device'],
  );

  /** «Проекты» (#1547 P1-4): every project leads to its own settings page from here, next to Add project. */
  protected readonly projects = inject(ProjectsStore);
  protected readonly addProjectUrl = ADD_PROJECT_URL;
  protected readonly settingsRouteOf = projectSetupRouteOf;

  protected readonly appInfo = inject(AppInfoStore);
  private readonly deployment = inject(DeploymentStore);
  private readonly environmentStatus = inject(EnvironmentStatusStore);
  /** Its `env.*` copy is a lazy chunk; when it failed, the row is a readable error with Try again instead. */
  protected readonly environmentCopy = inject(EnvironmentCopy);

  /**
   * The operator section (#750): shown only once the console's environment status answered 200 in this session —
   * never after a 403 (a customer, a member, the service identity). The row opens `/admin/environment/:env`.
   */
  protected readonly isOperator = computed(() => this.environmentStatus.snapshot() !== null);
  /** Its row's chip (#104): the same status call as the screen it opens. */
  protected readonly entryChip = computed(() =>
    entryChipOf(this.environmentStatus.state(), this.environmentStatus.snapshot()),
  );
  protected readonly entryMissing = computed(() => {
    const chip = this.entryChip();
    return chip.kind === 'missing' ? chip.n : 0;
  });
  private readonly thisEnvironment = computed(
    () => this.environmentStatus.snapshot()?.environment ?? this.deployment.environment(),
  );
  protected readonly environmentName = computed(() => this.thisEnvironment() ?? '…');
  protected readonly environmentLink = computed(() => {
    const environment = this.thisEnvironment();
    return environment === null ? [CONSOLE_ENVIRONMENT_PATH] : [CONSOLE_ENVIRONMENT_PATH, environment];
  });

  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly appHeading = viewChild.required<ElementRef<HTMLElement>>('appHeading');
  private readonly installSettings = viewChild.required(InstallSettings);

  private readonly query = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });
  /** The OAuth callback's `?github=` outcome, read once; the query is then dropped so a reload does not repeat it. */
  protected readonly outcome = signal(
    connectOutcomeOf(this.query().get('github'), this.query().get('login')),
  );

  protected readonly active = this.language.active;
  /** Every language in its own tongue, whatever the active one, marked with its `lang` for speech. */
  protected readonly languageOptions: readonly SelectOption[] = CONSOLE_LANGS.map((lang) => ({
    value: lang,
    label: nativeNameOf(lang),
    lang,
  }));
  private readonly languageSelect = viewChild.required(Select);

  constructor() {
    void this.projects.ready();
    void this.deployment.ensureLoaded();
    void this.environmentStatus.ensureLoaded();
    // "How to turn on" from the Needs you nudge on iPhone Safari: install first, so the App section's steps (#761).
    const toApp = readNavigationState(this.router, FOCUS_APP_SETTINGS_STATE) === true;

    if (toApp) {
      afterNextRender(() => this.openInstallGuide());
    } else if (this.outcome() !== null) {
      void this.router.navigate([], {
        queryParams: { github: null, login: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
    } else {
      afterNextRender(() => this.heading().nativeElement.focus());
    }
  }

  /** The Home Screen steps live once on the page, in App: open them there and land on its heading. */
  protected openInstallGuide(): void {
    this.installSettings().openGuide();
    const heading = this.appHeading().nativeElement;
    heading.scrollIntoView({ block: 'start' });
    heading.focus({ preventScroll: true });
  }

  protected focusAppHeading(): void {
    this.appHeading().nativeElement.focus();
  }

  protected retryEnvironmentCopy(): void {
    void this.environmentCopy.ready();
  }

  protected retryProjects(): void {
    void this.projects.load();
  }

  /** `ADD_PROJECT_URL` carries a `#` fragment, which `routerLink` would otherwise encode into the path. */
  protected async goToAddProject(): Promise<void> {
    await this.router.navigateByUrl(this.addProjectUrl);
  }

  /** The whole interface follows at once, and the choice is remembered on this device (#4, #125). */
  protected async choose(value: string): Promise<void> {
    if (!isConsoleLang(value)) {
      return;
    }
    await this.language.use(value);
    // When the switch did not apply (its dictionary could not load) the picker must show the language the interface
    // is actually in; the Select keeps a pick its value input did not echo, so it is put back here.
    this.languageSelect().selected.set(this.active());
  }
}
