import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Markdown } from '@console/shared/markdown';
import { Button, Icon, Spinner } from '@console/shared/ui';
import type { ChatAuthorKind, ChatCommandRefusedDto } from '@shared/contracts';

/** What one row shows: a stored message (`ChatMessageDto` fits) or a send on its way, keyed by its client key. */
export interface ChatMessageView {
  readonly id: string;
  readonly authorKind: ChatAuthorKind;
  readonly body: string;
  readonly createdAt: string;
}

/** The marker of an owner row: the Worker's row is `sent`; a send on its way or one that failed says so. */
export type ChatSendState = 'sent' | 'sending' | 'failed';

/**
 * One message of the thread (#17; #1643, design 1618 §Chat): the PM's reply is plain text on the page — the name and
 * time over it, the body as sanitised markdown laid out as a reply through `<tc-markdown reply>` (team-authored
 * text, the renderer lazy) — and the owner's words sit at the end of the line on the sunken colour as plain text,
 * interpolated with `dir="auto"`, with their time and a sent / sending / not-sent marker under them. No raw HTML
 * anywhere: a hostile body is text or sanitised prose. A PM reply's action card is projected under its body, and so is
 * the receipt of the owner's own command word.
 */
@Component({
  selector: 'tc-chat-message',
  imports: [Button, Icon, LocalTimePipe, Markdown, NgTemplateOutlet, Spinner, TranslocoPipe],
  templateUrl: './chat-message-row.html',
  styleUrl: './chat-message-row.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-chat-message',
    '[class.tc-chat-message--pm]': 'isPm()',
    '[class.tc-chat-message--owner]': '!isPm()',
    '[attr.data-author]': 'message().authorKind',
    '[attr.data-state]': 'isPm() ? null : state()',
  },
})
export class ChatMessageRow {
  readonly message = input.required<ChatMessageView>();
  readonly state = input<ChatSendState>('sent');
  /**
   * The owner's command word ran nothing (#1553 slice 3): the line under the message says why and what to do instead,
   * in the console's own words keyed by the reason.
   */
  readonly commandRefused = input<ChatCommandRefusedDto | null>(null);
  /** A decision word alone (#1553 slice 4) has no line yet: the PM's reply with the card is the answer to it. */
  protected readonly shownRefusal = computed(() => {
    const refused = this.commandRefused();
    return refused?.reason === 'decision-needs-card' ? null : refused;
  });
  /** The owner tapped «Повторить» on a message that did not arrive. */
  readonly retry = output<void>();
  /** A PM reply's prose is on screen (the renderer is lazy): the thread places a long newest reply once it knows its height. */
  readonly rendered = output<void>();

  protected readonly isPm = computed(() => this.message().authorKind === 'pm');
}
