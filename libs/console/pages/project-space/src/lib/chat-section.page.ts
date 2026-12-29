import { BreakpointObserver } from '@angular/cdk/layout';
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import { injectCanWriteProject, projectPauseOf, RunnersStore } from '@console/entities/runner';
import { TeamStatusStore } from '@console/entities/team-run';
import { localTimeOf, TranslocoService } from '@console/shared/i18n';
import { ChatRailWaits, ChatRailWork, ChatThread, type ChatPauseLine } from '@console/widgets/chat-thread';
import { map } from 'rxjs';

/**
 * The window from which `chat-section.page.css` can show a rail: its 800 px container, the sidebar (`--sidebar-w`) and
 * the body's padding.
 */
const RAILS_FROM = '(min-width: 1120px)';

/**
 * `/p/:slug/chat` (#17): the project's PM chat. The slug is the parent route's parameter; the `canMatch` guard has
 * already checked it is an active project. A member of the project's account reads the thread and never writes it
 * (owner decision 2026-11-30): the caller's role in that account (`injectCanWriteProject`, #870) hides the composer up
 * front, and the Worker's 403 hides it for anyone the role read could not place. The owner's runner pause comes from
 * the same `RunnersStore` the board reads (#571), so the paused line says until when. Where the window has room the
 * conversation gets its rails (#1643): what waits for the owner and what the team works on, each reading what the
 * console already reads for Questions and the board.
 */
@Component({
  selector: 'tc-chat-section-page',
  imports: [ChatRailWaits, ChatRailWork, ChatThread],
  template: `
    @if (project(); as project) {
      <div class="chat-page" data-testid="chat-page">
        <!-- #1643: the rails exist only where the layout has a place for them, so a phone makes none of their reads.
             One sticky column at the single-rail width; from the second rail's width the wrapper steps aside
             (display: contents) and each rail takes its own grid area. -->
        @if (showsRails()) {
          <div class="chat-page__rails">
            <tc-chat-rail-waits [project]="project" />
            <tc-chat-rail-work [slug]="project.slug" />
          </div>
        }
        <tc-chat-thread
          [slug]="project.slug"
          [name]="project.name"
          [repo]="project.repo"
          [canWrite]="canWrite()"
          [pause]="pauseLine()"
          [takesCommandWords]="project.takesCommandWords"
          (teamChanged)="refreshTeam(project.slug)"
        />
      </div>
    }
  `,
  // The body's height, handed on to the thread (#1518): its log sits on the composer at the bottom of the screen.
  styleUrl: './chat-section.page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatSectionPage {
  private readonly projects = inject(ProjectsStore);
  private readonly runners = inject(RunnersStore);
  private readonly route = inject(ActivatedRoute);
  private readonly transloco = inject(TranslocoService);
  private readonly teamStatus = inject(TeamStatusStore);

  private readonly slug = toSignal(
    (this.route.parent ?? this.route).paramMap.pipe(map((params) => params.get('slug'))),
    { initialValue: null },
  );
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });

  // Equal by value: a registry refresh must not reload the thread it feeds.
  protected readonly project = computed(
    () => {
      const slug = this.slug();
      const found = slug === null ? undefined : this.projects.bySlug(slug);
      return found === undefined
        ? null
        : {
            slug: found.slug,
            name: found.displayName,
            repo: found.repo,
            accountId: found.accountId ?? undefined,
            // The Worker runs a command word on `tracker = 'console'` alone; a cut-over project refuses it.
            takesCommandWords: found.tracker === 'console',
          };
    },
    {
      equal: (a, b) =>
        a?.slug === b?.slug &&
        a?.name === b?.name &&
        a?.repo === b?.repo &&
        a?.accountId === b?.accountId &&
        a?.takesCommandWords === b?.takesCommandWords,
    },
  );

  // Also reads the runners the paused line below comes from.
  protected readonly canWrite = injectCanWriteProject(this.project);

  /** Only a window that has room for a rail gets one: a narrower one shows a single column and makes no read for it. */
  private readonly breakpoints = inject(BreakpointObserver);
  protected readonly showsRails = toSignal(
    this.breakpoints.observe(RAILS_FROM).pipe(map((result) => result.matches)),
    { initialValue: this.breakpoints.isMatched(RAILS_FROM) },
  );

  /** The project's runners all paused on a limit: until when, in the reader's language. A member reads no runners. */
  protected readonly pauseLine = computed((): ChatPauseLine | null => {
    const project = this.project();
    if (project === null) {
      return null;
    }
    const pause = projectPauseOf(this.runners.runnersOfAccount(project.accountId), project.slug);
    return pause === null ? null : { reason: pause.reason, time: localTimeOf(pause.until, this.lang()) };
  });

  /** The space's banner and the board read the team's state from this store; the chat changed it (a failed read stays quiet). */
  protected refreshTeam(slug: string): void {
    void this.teamStatus.load(slug);
  }
}
