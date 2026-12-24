import { LiveAnnouncer } from '@angular/cdk/a11y';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  OnInit,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { AttachButton, AttachField } from '@console/entities/attachment';
import { ItemsApi, looksLikeCommand, newIdempotencyKey, type FailedWrite } from '@console/entities/item';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { PersistedStateStore } from '@console/shared/persisted-state';
import { Button } from '@console/shared/ui';
import { COMMENT_BODY_MAX_LENGTH, type CommentDto } from '@shared/contracts';

let nextId = 0;

/** A send as it went out: a retry repeats exactly this text with the same key. */
interface PendingComment {
  readonly body: string;
  readonly key: string;
  /** The files' ids (#1555), part of the request the key stands for. */
  readonly attachments: readonly string[];
}

/**
 * The comment box under a task's History (#409 §2.1): the team reads it on its next run, sent as is. A comment is
 * never a decision, whatever its text — a line starting with `/word` gets the note that says so. The unsent text is
 * kept on the device per task. Send is a `POST` with an idempotency key; a retry after a drop reuses it.
 *
 * With files on (#1555) files alone are enough to send. Send waits for uploads still on their way and goes by itself
 * when the last one is ready; a failed one holds it until the owner retries or removes it.
 */
@Component({
  selector: 'tc-item-comment',
  imports: [AttachButton, AttachField, Button, TranslocoPipe],
  templateUrl: './item-comment.html',
  styleUrl: './item-comment.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-item-comment' },
})
export class ItemComment implements OnInit {
  private readonly api = inject(ItemsApi);
  private readonly drafts = inject(PersistedStateStore);
  private readonly transloco = inject(TranslocoService);
  private readonly announcer = inject(LiveAnnouncer);
  private readonly field = viewChild.required<ElementRef<HTMLTextAreaElement>>('field');
  private readonly files = viewChild.required(AttachField);

  readonly slug = input.required<string>();
  readonly number = input.required<number>();
  /** Picks the note's wording: "Use Approve or Reject above" only while a decision waits. */
  readonly isDecisionWaiting = input(false);
  readonly off = input<string | null>(null);
  /** The account's owner; nobody else is offered files. */
  readonly canAttach = input(false);
  readonly commented = output<CommentDto>();
  readonly failed = output<FailedWrite>();

  protected readonly id = `tc-item-comment-${nextId++}`;
  protected readonly text = signal('');
  protected readonly isSending = signal(false);
  /** Send was pressed while files are on their way. */
  protected readonly isWaiting = signal(false);
  protected readonly isCommandLike = computed(() => looksLikeCommand(this.text()));
  protected readonly isEmpty = computed(() => this.text().trim() === '');
  protected readonly describedBy = computed(() =>
    [
      `${this.id}-hint`,
      this.isCommandLike() ? `${this.id}-cmd` : null,
      this.off() !== null ? 'tc-task-off' : null,
    ]
      .filter((id) => id !== null)
      .join(' '),
  );
  private pending: PendingComment | null = null;

  ngOnInit(): void {
    this.text.set(this.drafts.taskDraftOf(this.slug(), this.number())?.comment ?? '');
  }

  protected setText(value: string): void {
    this.text.set(value);
    // A changed text is a new comment: never send it under the key of the one that failed.
    this.pending = null;
    this.drafts.setTaskDraft(this.slug(), this.number(), { comment: value });
  }

  async send(): Promise<void> {
    if (this.isSending() || this.isWaiting() || this.off() !== null) {
      return;
    }
    if (this.files().hasFailed()) {
      this.files().showProblem();
      return;
    }
    if (this.files().isBusy() && !(await this.areFilesReady())) {
      return;
    }
    const attachments = this.files().ids();
    if (this.isEmpty() && attachments.length === 0) {
      this.field().nativeElement.focus();
      return;
    }
    const body = this.text().slice(0, COMMENT_BODY_MAX_LENGTH);
    const { pending } = this;
    const isRepeat =
      pending !== null && pending.body === body && pending.attachments.join() === attachments.join();
    await this.write(isRepeat ? pending : { body, attachments, key: newIdempotencyKey() });
  }

  /** «Отправим после загрузки»: resolves with whether the comment can go now. */
  private async areFilesReady(): Promise<boolean> {
    const files = this.files();
    this.isWaiting.set(true);
    const outcome = await files.settled();
    this.isWaiting.set(false);
    if (outcome === 'failed') {
      files.showProblem();
    }
    return outcome === 'ready' && this.off() === null;
  }

  private async write(pending: PendingComment): Promise<void> {
    const files = this.files();
    this.pending = pending;
    this.isSending.set(true);
    if (pending.attachments.length > 0) {
      files.markSending();
    }
    const result = await this.api.comment(
      this.slug(),
      this.number(),
      pending.body,
      pending.key,
      pending.attachments,
    );
    this.isSending.set(false);
    if (!result.ok) {
      if (files.tookRefusal(result.failure.problem?.slug)) {
        this.pending = null;
        return;
      }
      this.failed.emit({ failure: result.failure, retry: () => this.write(pending) });
      return;
    }
    this.pending = null;
    files.clear();
    this.text.set('');
    this.drafts.setTaskDraft(this.slug(), this.number(), { comment: null });
    this.commented.emit(result.value);
    this.field().nativeElement.focus();
    void this.announcer.announce(this.transloco.translate('item.commentSent'), 'polite');
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void this.send();
    }
  }
}
