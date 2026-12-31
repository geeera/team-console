import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { ADD_PROJECT_FRAGMENT, ADD_PROJECT_PATH, ProjectsStore } from '@console/entities/project';
import { BatchApprove, type BatchApproved } from '@console/features/batch-approve';
import { NewTaskButton } from '@console/features/create-task';
import { InstallCard, InstallOffer } from '@console/features/install-app';
import { PushNudge } from '@console/features/push-subscribe';
import { TranslocoPipe } from '@console/shared/i18n';
import {
  ActionBar,
  ActionBarItem,
  Button,
  isPhoneSignal,
  Receipt,
  SrOnlyWithTopBar,
  StateBlock,
  TopBarAction,
} from '@console/shared/ui';
import type { QuestionItem } from '@console/entities/question';
import { AnswerQueueButton, AnswerQueueOpener } from '@console/widgets/answer-queue';
import { QuestionList } from '@console/widgets/question-list';

/**
 * `/needs-you` (ADR 0001 decision 24, #16): every active project's waiting items, each tagged with its project and
 * answerable in place. With no registered project it is the shell's empty state and points to New project (#24).
 * While push is off on this device, the #36 nudge says so above the list, unless the install card (#761) has this
 * launch: one prompt per launch. "Approve team recommendations" (#220)
 * sits by the title on wider screens and above the list on the phone, where the title is for assistive tech only;
 * «Ответить по очереди» (#1323) beside it.
 */
@Component({
  selector: 'tc-needs-you-page',
  imports: [
    ActionBar,
    ActionBarItem,
    AnswerQueueButton,
    BatchApprove,
    Button,
    InstallCard,
    NewTaskButton,
    PushNudge,
    QuestionList,
    Receipt,
    RouterLink,
    SrOnlyWithTopBar,
    StateBlock,
    TopBarAction,
    TranslocoPipe,
  ],
  template: `
    <div class="tc-page needs-you">
      <!-- #1549: the title with its summary as the subtitle, the actions grouped at the end in one height. -->
      <header class="needs-you__head">
        <div class="needs-you__titles">
          <h1 #heading tcSrOnlyWithTopBar class="tc-page__title" tabindex="-1">
            {{ 'needsYou.title' | transloco }}
          </h1>
          @if (list()?.lead(); as lead) {
            <p class="needs-you__summary" data-testid="lead">
              {{ 'needsYou.lead' | transloco: { n: lead.n, k: lead.k } }}
            </p>
          }
        </div>
        <tc-action-bar class="needs-you__actions" [collapse]="false">
          @if (list(); as questions) {
            <tc-answer-queue-button size="md" [source]="questions" />
            <tc-batch-approve size="md" [items]="questions.waitingItems()" (closed)="onBatch($event)" />
          }
          @if (!isPhone()) {
            <tc-new-task-button />
          }
        </tc-action-bar>
      </header>
      @if (isPhone()) {
        <!-- Outside the bar: the top bar's own bar takes this action, never the header's. -->
        <ng-template tcTopBarAction>
          <tc-new-task-button
            #newTask
            compact
            tcActionPinned
            [tcAction]="'quickTask.new' | transloco"
            [tcActionPending]="newTask.mayStillShow()"
          />
        </ng-template>
      }
      @if (batchDone(); as done) {
        <tc-receipt #batchReceipt data-testid="batch-receipt">
          <span tc-receipt-verb>{{ 'commands.batch.done' | transloco: { n: done } }}</span>
        </tc-receipt>
      }
      <tc-install-card [ready]="projects.status() === 'ready'" (dismissed)="focusHeading()" />
      @if (
        projects.status() === 'ready' &&
        projects.hasProjects() &&
        !installOffer.holdsPushNudgeOn(installOffer.screen())
      ) {
        <tc-push-nudge (dismissed)="focusHeading()" />
      }
      @if (projects.status() !== 'ready') {
        <tc-state-block kind="loading" [title]="'shell.loading' | transloco" />
      } @else if (projects.hasProjects()) {
        <tc-question-list (queueRequested)="openQueueAfter($event)" />
      } @else {
        <tc-state-block
          kind="empty"
          start
          data-testid="no-projects"
          [title]="'shell.noProjects' | transloco"
          [description]="'shell.noProjectsHint' | transloco"
        >
          <a
            tc-button
            tc-state-action
            variant="primary"
            [routerLink]="addProjectPath"
            [fragment]="addProjectFragment"
            >{{ 'shell.addProject' | transloco }}</a
          >
        </tc-state-block>
      }
    </div>
  `,
  styles: `
    /* #1549: an install card or push nudge with nothing to say is an empty grid item, and each one still took a page
       gap: with the ink band gone that left about three gaps between the header and the first row. */
    .needs-you > :empty {
      display: none;
    }

    .needs-you__head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-3);
    }

    .needs-you__titles {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-1);
      min-width: 0;
    }

    .needs-you__summary {
      margin: 0;
      color: var(--text-2);
      font-size: var(--fs-sm);
    }

    /* The phone: the title is the top bar's, the summary then the actions, each a full-width row. */
    @media (max-width: 519.98px) {
      .needs-you__head {
        flex-direction: column;
        align-items: stretch;
      }

      .needs-you__actions {
        flex: none;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NeedsYouPage {
  protected readonly projects = inject(ProjectsStore);
  protected readonly installOffer = inject(InstallOffer);
  private readonly injector = inject(Injector);
  private readonly queue = inject(AnswerQueueOpener);
  /** New task (#107) is a button by the title on wider screens and `+` in the shell's top bar on the phone. */
  protected readonly isPhone = isPhoneSignal();
  protected readonly addProjectPath = ADD_PROJECT_PATH;
  protected readonly addProjectFragment = ADD_PROJECT_FRAGMENT;

  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  protected readonly list = viewChild(QuestionList);
  private readonly batchReceipt = viewChild('batchReceipt', { read: ElementRef<HTMLElement> });
  /** How many the last batch approved; its receipt stays until the page is left. */
  protected readonly batchDone = signal<number | null>(null);

  /** A receipt's «ответить по очереди»: the rest of the list, after the item just answered (#1323). */
  protected openQueueAfter(answered: QuestionItem): void {
    const list = this.list();
    if (list !== undefined) {
      void this.queue.openAfter(list, answered);
    }
  }

  /** The nudge or the install card went away by the owner's choice: keyboard users continue from the heading. */
  protected focusHeading(): void {
    this.heading().nativeElement.focus();
  }

  /**
   * The dialog closed: its approved cards play their exit in the list (#248), staggered, while focus already moves
   * to the receipt that says so, not to the page.
   */
  protected onBatch(result: BatchApproved): void {
    if (result.approved.length > 0) {
      this.batchDone.set((this.batchDone() ?? 0) + result.approved.length);
      this.list()?.foldOutBatch(result.approved);
      afterNextRender(() => this.batchReceipt()?.nativeElement.focus(), { injector: this.injector });
    }
    if (result.hasChanged) {
      void this.list()?.reload();
    }
  }
}
