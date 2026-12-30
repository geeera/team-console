import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  Injector,
  linkedSignal,
  type Signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { ADD_PROJECT_URL, NeedsYouCounts, ProjectsStore } from '@console/entities/project';
import { ProjectSwitcher } from '@console/features/project-switcher';
import { LocalNumberPipe, TranslocoPipe, TranslocoPluralPipe, TranslocoService } from '@console/shared/i18n';
import {
  Button,
  Chip,
  CountBadge,
  DIALOG_DATA,
  DialogRef,
  Icon,
  List,
  ListRow,
  Sheet,
  SheetFooter,
  StateBlock,
} from '@console/shared/ui';
import type { ShellStop } from './app-shell';
import type { ShellArea } from './shell-location';

export interface ProjectsSheetData {
  /** The caller owns an account (the shell's live notices signal): the «Лимиты» row shows (#1326). Live, because the sheet can open before the first notices read lands (#1493). */
  readonly showsLimits: Signal<boolean>;
  /** The sidebar's «Уведомления» row, the same signal (#793 slice 5): `null` until the notices read answered. */
  readonly notices: Signal<SheetNotices | null>;
  /** Whether the owner's rows may still arrive (#1689), decided at opening: nothing in an open menu closes up. */
  readonly keepsOwnerPlaces: boolean;
  /** The same for the stop row (#1693): whether this device saw it last. */
  readonly keepsStopPlace: boolean;
  /** The shell's own area signal, so the sheet's rows mark the one already open (#1548), like the sidebar's. */
  readonly area: Signal<ShellArea>;
  /** The sidebar's «Остановить всё» row, the same signal (#1559). */
  readonly stop: Signal<ShellStop | null>;
  readonly openStop: () => void;
}

interface StopArrival {
  readonly isShown: boolean;
  readonly isListDone: boolean;
}

/** The notices row's badge: the unread count and its text as the shell formats it. */
export interface SheetNotices {
  readonly count: number;
  readonly text: string;
}

/**
 * The phone's «Меню» sheet (#1518, UX audit P3-5): the sidebar's rows in its order (Needs you, Notices, Decisions,
 * All projects, Analytics, Limits, Stop everything), the switcher, then Add project (All projects, #194) and Settings.
 */
@Component({
  selector: 'tc-projects-sheet',
  imports: [
    Button,
    Chip,
    CountBadge,
    Icon,
    List,
    ListRow,
    LocalNumberPipe,
    NgTemplateOutlet,
    ProjectSwitcher,
    SheetFooter,
    StateBlock,
    TranslocoPipe,
    TranslocoPluralPipe,
  ],
  templateUrl: './projects-sheet.html',
  styleUrl: './projects-sheet.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProjectsSheet {
  private readonly router = inject(Router);
  private readonly ref = inject(DialogRef);
  protected readonly data = inject<ProjectsSheetData>(DIALOG_DATA);

  protected readonly projects = inject(ProjectsStore);
  protected readonly needsYou = inject(NeedsYouCounts);
  protected readonly addProjectUrl = ADD_PROJECT_URL;

  /**
   * #1693: no answer moves a row of the open menu. The owner's rows stand between others, so they show only in places
   * kept since the menu opened; without them they wait for its next opening.
   */
  protected readonly hasOwnerPlaces = this.data.keepsOwnerPlaces || this.data.notices() !== null;
  protected readonly notices = computed(() => (this.hasOwnerPlaces ? this.data.notices() : null));
  protected readonly showsLimits = computed(() => this.hasOwnerPlaces && this.data.showsLimits());
  /** The stop row is always reachable: above the projects, or under them when they were on screen before it. */
  protected readonly stopPlace = linkedSignal<StopArrival, 'above' | 'below' | null>({
    source: () => ({ isShown: this.data.stop() !== null, isListDone: this.isListDone() }),
    computation: ({ isShown, isListDone }, previous) => {
      if (previous === undefined) {
        return isShown || this.data.keepsStopPlace ? 'above' : null;
      }
      return previous.value ?? (isShown ? (isListDone ? 'below' : 'above') : null);
    },
  });
  private readonly isListDone = computed(() => ['ready', 'error'].includes(this.projects.status()));

  protected close(): void {
    this.ref.close();
  }

  protected async go(url: string): Promise<void> {
    this.ref.close();
    await this.router.navigateByUrl(url);
  }

  /**
   * The area rows are links (#1548, like the sidebar's own since #1520): the row navigates itself, and a plain
   * click also closes the sheet. A click that opens a new tab (a modifier, the middle button) leaves this tab and
   * the sheet as they are.
   */
  protected pick(event: MouseEvent): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    this.ref.close();
  }

  /** One sheet at a time: the confirmation opens once this one is gone and focus is back on the bar's title. */
  protected openStop(): void {
    this.ref.closed.subscribe(() => this.data.openStop());
    this.ref.close();
  }

  protected retry(): void {
    void this.projects.load();
  }
}

/** Opens the sheet; `AppShell` reaches it through a dynamic import, so neither it nor `Sheet` is in the initial bundle. */
export function openProjectsSheet(injector: Injector, data: ProjectsSheetData): void {
  // The title is read here, in the sheet's own chunk, rather than by the shell (#1423 S9b: the first download).
  const title = injector.get(TranslocoService).translate('shell.menu');
  injector.get(Sheet).open<unknown, ProjectsSheetData>(ProjectsSheet, { title, data, size: 'tall' });
}
