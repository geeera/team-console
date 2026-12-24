import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { AttachmentFiles, type AttachmentOpened } from '@console/entities/attachment';
import type { HistoryEntry } from '@console/entities/item';
import { LocalDayPipe, LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { RouterLink } from '@angular/router';
import { Button, glyphHueOf } from '@console/shared/ui';
import { ATTACHMENT_ONLY_BODY, type ActorDto, type AttachmentDto } from '@shared/contracts';
import { actorGlyphOf } from './task-actor';
import type { TaskNames } from './task-names';

/** History shows the newest this many entries; "Show earlier: N" opens the rest. */
export const HISTORY_SHOWN = 20;

/** A press on a file, with the files shown beside it. */
export interface OpenedFile {
  readonly opened: AttachmentOpened;
  readonly files: readonly AttachmentDto[];
}

/** `historyOf` names a comment's entry `c<id>`. */
const COMMENT_ENTRY = /^c(\d+)$/;
const NO_FILES: readonly AttachmentDto[] = [];

/** A task's History (#409 §3, §5): an `ol`, oldest first, each entry's author and time first. */
@Component({
  selector: 'tc-task-history',
  imports: [AttachmentFiles, Button, LocalDayPipe, LocalTimePipe, RouterLink, TranslocoPipe],
  template: `
    @if (earlierCount() > 0) {
      <button
        tc-button
        variant="quiet"
        size="sm"
        type="button"
        class="tc-task-history__earlier"
        (click)="isFull.set(true)"
      >
        {{ 'item.earlier' | transloco: { n: earlierCount() } }}
      </button>
    }
    <ol class="tc-task-history__list" data-testid="task-history">
      @for (entry of shown(); track entry.id) {
        @let hue = hueOf(entry.actor);
        <li
          [class.tc-task-history__entry--owner]="entry.isOwner"
          [class.tc-task-history__entry--hued]="hue !== null"
          [style.--role-hue]="hue"
          [attr.data-kind]="entry.line.kind"
        >
          <span class="tc-task-history__who">
            <b>{{ names().who(entry.actor) }}</b>
            <span>{{ entry.at | localDay }}, {{ entry.at | localTime }}</span>
          </span>
          @if (entry.line.kind === 'comment') {
            @let files = filesOf(entry);
            @if (entry.line.text !== onlyFiles) {
              <p class="tc-task-history__text" dir="auto">{{ entry.line.text }}</p>
            } @else if (files.length === 0) {
              <p class="tc-task-history__what">{{ 'attachments.onlyFiles' | transloco }}</p>
            }
            @if (slug(); as project) {
              @if (files.length > 0) {
                <tc-attachment-files
                  class="tc-task-history__files"
                  [slug]="project"
                  [files]="files"
                  [canRemove]="canRemoveFiles()"
                  (opened)="fileOpened.emit({ opened: $event, files })"
                  (removed)="fileRemoved.emit($event)"
                />
              }
            }
          } @else if (entry.line.kind === 'pr-linked' && entry.line.number !== null && slug() !== null) {
            <!-- #1106: the pull request's console page, with its gate and verdicts. -->
            <p class="tc-task-history__what">
              {{ names().line(entry) }}
              <a [routerLink]="['/p', slug(), 'prs', entry.line.number]" data-testid="task-history-pr">{{
                'item.prLink' | transloco: { n: entry.line.number }
              }}</a>
            </p>
          } @else {
            <p class="tc-task-history__what">{{ names().line(entry) }}</p>
          }
        </li>
      }
    </ol>
  `,
  styleUrl: './task-history.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-task-history' },
})
export class TaskHistory {
  readonly history = input.required<readonly HistoryEntry[]>();
  readonly names = input.required<TaskNames>();
  /** The project, for the linked pull request's console page (#1106); `null` shows the line alone. */
  readonly slug = input<string | null>(null);
  /** The files of each comment, by its id (#1555); empty while files are off. */
  readonly filesByComment = input<ReadonlyMap<number, readonly AttachmentDto[]>>(new Map());
  readonly canRemoveFiles = input(false);
  /** A picture or video to show, with the comment's other files to turn through. */
  readonly fileOpened = output<OpenedFile>();
  readonly fileRemoved = output<string>();

  /** A comment that carries files and no text stores this constant; it is never drawn. */
  protected readonly onlyFiles = ATTACHMENT_ONLY_BODY;

  protected readonly hueOf = (actor: ActorDto): string | null => glyphHueOf(actorGlyphOf(actor));
  protected readonly isFull = signal(false);
  protected readonly shown = computed(() => {
    const all = this.history();
    return this.isFull() ? all : all.slice(Math.max(0, all.length - HISTORY_SHOWN));
  });

  protected filesOf(entry: HistoryEntry): readonly AttachmentDto[] {
    const comment = COMMENT_ENTRY.exec(entry.id)?.[1];
    return comment === undefined ? NO_FILES : (this.filesByComment().get(Number(comment)) ?? NO_FILES);
  }

  protected readonly earlierCount = computed(() => this.history().length - this.shown().length);
}
