import { ChangeDetectionStrategy, Component, inject, Injector, type Signal } from '@angular/core';
import { Router } from '@angular/router';
import { ADD_PROJECT_URL, NeedsYouCounts, ProjectsStore } from '@console/entities/project';
import { ProjectSwitcher } from '@console/features/project-switcher';
import { LocalNumberPipe, TranslocoPipe, TranslocoPluralPipe, TranslocoService } from '@console/shared/i18n';
import {
  Button,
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

export interface ProjectsSheetData {
  /** The caller owns an account (the shell's live notices signal): the «Лимиты» row shows (#1326). Live, because the sheet can open before the first notices read lands (#1493). */
  readonly showsLimits: Signal<boolean>;
  /** The sidebar's «Уведомления» row, the same signal (#793 slice 5): `null` until the notices read answered. */
  readonly notices: Signal<SheetNotices | null>;
}

/** The notices row's badge: the unread count and its text as the shell formats it. */
export interface SheetNotices {
  readonly count: number;
  readonly text: string;
}

/**
 * The phone's «Меню» sheet (#1518, UX audit P3-5): the sidebar's rows in its order (Needs you, Notices, Decisions,
 * All projects, Analytics, Limits), the switcher, then Add project (All projects, #194) and Settings.
 */
@Component({
  selector: 'tc-projects-sheet',
  imports: [
    Button,
    CountBadge,
    Icon,
    List,
    ListRow,
    LocalNumberPipe,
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

  protected close(): void {
    this.ref.close();
  }

  protected async go(url: string): Promise<void> {
    this.ref.close();
    await this.router.navigateByUrl(url);
  }

  protected retry(): void {
    void this.projects.load();
  }
}

/** Opens the sheet; `AppShell` reaches it through a dynamic import, so neither it nor `Sheet` is in the initial bundle. */
export function openProjectsSheet(injector: Injector, data: ProjectsSheetData): void {
  // The title is read here, in the sheet's own chunk, rather than by the shell (#1423 S9b: the first download).
  const title = injector.get(TranslocoService).translate('shell.menu');
  injector.get(Sheet).open<unknown, ProjectsSheetData>(ProjectsSheet, { title, data });
}
