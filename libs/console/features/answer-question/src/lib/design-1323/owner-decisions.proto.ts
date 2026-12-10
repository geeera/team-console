import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  signal,
  type WritableSignal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@console/shared/i18n';
import { Button, isPhoneSignal, LiveDot, Monitor, Sheet, type CardStamp } from '@console/shared/ui';
import { PROTO_COPY, fill, type ProtoLang } from './owner-decisions.copy';
import { isSensitive, PROTO_ITEMS, QUEUE_ORDER, type ProtoItem } from './owner-decisions.mock';
import { ProtoAnswerQueue, type AnswerQueueData, type QueuePhase } from './answer-queue.proto';
import { ProtoDecisionConfirm, type DecisionConfirmData } from './decision-confirm.proto';
import {
  changesOf,
  type CardBanner,
  type CardFailure,
  type CardMode,
  type Choices,
  ProtoDecidedReceipt,
  ProtoOptionCard,
  recommendedChoices,
} from './option-answer.proto';
import { ProtoPushPreview, type PushPlatform } from './push-preview.proto';

export type Scene =
  | 'card'
  | 'changed'
  | 'sending'
  | 'stamp'
  | 'receipt'
  | 'question-changed'
  | 'already-answered'
  | 'offline'
  | 'member'
  | 'confirm-money'
  | 'confirm-access'
  | 'confirm-legal'
  | 'confirm-release'
  | 'confirm-push'
  | 'queue'
  | 'queue-stamp'
  | 'queue-leave'
  | 'queue-end-clear'
  | 'queue-end-skipped'
  | 'push-android'
  | 'push-ios'
  | 'push-desktop';

const STAMP_HOLD_MS = 900;

interface ListCard {
  readonly proto: ProtoItem;
  readonly choices: WritableSignal<Choices>;
  readonly comment: WritableSignal<string>;
  readonly stamp: WritableSignal<CardStamp | null>;
  readonly answered: WritableSignal<boolean>;
  readonly pending: WritableSignal<boolean>;
  readonly banner: CardBanner;
  readonly failure: CardFailure;
}

/**
 * #1323 design prototype: «Ждут вас» with option cards, the category confirmation, the queue and the push, over mock
 * items. Every state of the UX spec is a `scene`; the kit `Sheet` opens the confirmation and the queue for real, so
 * the phone gets the bottom sheet / full layer and the Mac the dialog. Theme, skin, motion and language come from the
 * Storybook toolbar.
 */
@Component({
  selector: 'tc-proto-owner-decisions',
  imports: [Button, LiveDot, Monitor, ProtoDecidedReceipt, ProtoOptionCard, ProtoPushPreview],
  template: `
    @if (pushPlatforms(); as platforms) {
      <div class="push-scene" [class.push-scene--desk]="platforms.length > 1">
        @for (platform of platforms; track platform) {
          <tc-proto-push-preview [platform]="platform" [proto]="items().storage" [copy]="copy()" />
        }
      </div>
    } @else {
      <main class="tc-page tc-page--cards page">
        <div class="page__head">
          <h1 class="tc-page__title">{{ copy().pageTitle }}</h1>
          @if (!isMember()) {
            <div class="page__actions">
              <button tc-button type="button" (click)="openQueue('card')">
                {{ fill(copy().queueStart, { n: waiting() }) }}
              </button>
              <button tc-button variant="quiet" type="button">{{ fill(copy().batch, { n: 2 }) }}</button>
            </div>
          }
        </div>
        <p tc-monitor paper="plain" class="page__lead">
          <tc-live-dot class="tc-pult-only" />{{ fill(copy().lead, { n: waiting(), k: 3 }) }}
        </p>
        <ul class="page__list">
          @for (card of cards(); track card.proto.item.number) {
            <li>
              @if (card.answered()) {
                <tc-proto-decided-receipt
                  [proto]="card.proto"
                  [copy]="copy()"
                  [changed]="firstChange(card)"
                  [moreWaiting]="waiting()"
                />
              } @else {
                <tc-proto-option-card
                  [proto]="card.proto"
                  [copy]="copy()"
                  [(choices)]="card.choices"
                  [(comment)]="card.comment"
                  [stamp]="card.stamp()"
                  [pending]="card.pending()"
                  [mode]="mode()"
                  [banner]="card.banner"
                  [failure]="card.failure"
                  (primary)="answer(card)"
                />
              }
            </li>
          }
        </ul>
      </main>
    }
  `,
  styles: `
    :host {
      display: block;
      min-height: 100dvh;
      background: var(--bg);
      color: var(--text);
    }

    .page__head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-3);
    }

    .page__actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
    }

    .page__lead {
      margin: 0;
      color: var(--text-2);
      font-size: var(--fs-sm);
    }

    .page__lead tc-live-dot {
      margin-inline-end: var(--space-2);
    }

    .page__list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, var(--card-min-w)), 1fr));
      align-items: start;
      gap: var(--gap-log);
      margin: 0;
      padding: 0;
      list-style: none;
    }

    /* Phone: the queue entry takes the full width under the lead (UX spec §4.1); the shell's top bar carries the
       title there, as on «Ждут вас» today. */
    @media (max-width: 519.98px) {
      .tc-page__title {
        position: absolute;
        width: var(--space-px);
        height: var(--space-px);
        overflow: hidden;
        clip: rect(0 0 0 0);
      }

      .page__actions,
      .page__actions > * {
        width: 100%;
      }
    }

    .push-scene {
      display: grid;
      min-height: 100dvh;
    }

    .push-scene--desk {
      grid-template-columns: 1fr 1fr;
      align-content: start;
      gap: var(--space-6);
      padding: var(--space-8);
      background: var(--bg);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProtoOwnerDecisions {
  readonly scene = input<Scene>('card');

  private readonly transloco = inject(TranslocoService);
  private readonly sheet = inject(Sheet);
  protected readonly isPhone = isPhoneSignal();
  protected readonly fill = fill;

  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });
  protected readonly protoLang = computed((): ProtoLang => (this.lang() === 'ru' ? 'ru' : 'en'));
  protected readonly copy = computed(() => PROTO_COPY[this.protoLang()]);
  protected readonly items = computed(() => PROTO_ITEMS[this.protoLang()]);

  protected readonly isMember = computed(() => this.scene() === 'member');
  protected readonly mode = computed((): CardMode => (this.isMember() ? 'member' : 'owner'));
  protected readonly waiting = computed(() => (this.scene() === 'receipt' ? 4 : 5));

  protected readonly pushPlatforms = computed((): readonly PushPlatform[] | null => {
    switch (this.scene()) {
      case 'push-android':
        return ['android'];
      case 'push-ios':
        return ['ios'];
      case 'push-desktop':
        return ['chrome', 'safari'];
      default:
        return null;
    }
  });

  protected readonly cards = computed((): readonly ListCard[] => {
    const scene = this.scene();
    const items = this.items();
    const first = this.firstItemOf(scene);
    const rest = (['storage', 'billing', 'access'] as const).filter((key) => key !== first).slice(0, 1);
    return [first, ...rest].map((key, index) => {
      const proto = items[key];
      const choices = recommendedChoices(proto.questions);
      const isLead = index === 0;
      const changed =
        isLead && (scene === 'changed' || scene === 'sending' || scene === 'receipt' || scene === 'offline');
      return {
        proto,
        choices: signal<Choices>(changed ? { ...choices, 2: 'b' } : choices),
        comment: signal(changed ? this.sampleComment() : ''),
        stamp: signal<CardStamp | null>(isLead && scene === 'stamp' ? 'positive' : null),
        answered: signal(isLead && scene === 'receipt'),
        pending: signal(isLead && scene === 'sending'),
        banner:
          isLead && scene === 'question-changed'
            ? 'changed'
            : isLead && scene === 'already-answered'
              ? 'already'
              : null,
        failure: isLead && scene === 'offline' ? 'offline' : null,
      };
    });
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => this.openSceneSheet());
    destroyRef.onDestroy(() => this.sheet.closeAll());
  }

  protected firstChange(card: ListCard): ReturnType<typeof changesOf>[number] | null {
    return changesOf(card.proto.questions, card.choices())[0] ?? null;
  }

  protected async answer(card: ListCard): Promise<void> {
    const category = card.proto.item.category;
    if (isSensitive(category)) {
      const confirmed = await this.confirm(card.proto, card.choices(), card.comment(), category);
      if (!confirmed) {
        return;
      }
    }
    card.stamp.set('positive');
    setTimeout(() => card.answered.set(true), STAMP_HOLD_MS);
  }

  protected openQueue(phase: QueuePhase, choices?: Choices, comment?: string): ProtoAnswerQueue | null {
    const items = QUEUE_ORDER.map((key) => this.items()[key]);
    const position = signal('');
    const ref = this.sheet.open<void, AnswerQueueData>(ProtoAnswerQueue, {
      title: this.copy().queueTitle,
      subtitle: position,
      size: this.isPhone() ? 'full' : 'default',
      width: 'wide',
      headAction: true,
      data: { copy: this.copy(), items, start: 1, phase, choices, comment, position },
    });
    return ref.componentInstance instanceof ProtoAnswerQueue ? ref.componentInstance : null;
  }

  private firstItemOf(scene: Scene): 'storage' | 'billing' | 'access' {
    if (scene === 'confirm-money') {
      return 'billing';
    }
    if (scene === 'confirm-access') {
      return 'access';
    }
    return 'storage';
  }

  private sampleComment(): string {
    return this.protoLang() === 'ru' ? 'Давайте сначала без approver' : 'Let’s start without the approver';
  }

  private confirm(
    proto: ProtoItem,
    choices: Choices,
    comment: string,
    category: DecisionConfirmData['category'],
  ): Promise<boolean> {
    const copy = this.copy();
    const ref = this.sheet.open<boolean, DecisionConfirmData>(ProtoDecisionConfirm, {
      title: category === null ? copy.confirmRecommendedTitle : copy.confirm[category].title,
      role: 'alertdialog',
      ...(category === null ? {} : { describedBy: 'tc-proto-dc-effect' }),
      data: { copy, proto, choices, comment, category },
    });
    return new Promise((resolve) => ref.closed.subscribe((value) => resolve(value === true)));
  }

  private openSceneSheet(): void {
    const items = this.items();
    switch (this.scene()) {
      case 'confirm-money':
        void this.confirm(items.billing, recommendedChoices(items.billing.questions), '', 'money');
        return;
      case 'confirm-access': {
        const choices = { ...recommendedChoices(items.access.questions), 1: 'b' };
        void this.confirm(items.access, choices, '', 'access');
        return;
      }
      case 'confirm-legal':
        void this.confirm(items.legal, recommendedChoices(items.legal.questions), '', 'legal');
        return;
      case 'confirm-release':
        void this.confirm(items.release, recommendedChoices(items.release.questions), '', 'release');
        return;
      case 'confirm-push':
        void this.confirm(items.storage, recommendedChoices(items.storage.questions), '', null);
        return;
      case 'queue':
        this.openQueue('card');
        return;
      case 'queue-stamp':
        this.openQueue('stamp');
        return;
      case 'queue-leave': {
        const queue = this.openQueue('card', { ...recommendedChoices(items.storage.questions), 2: 'b' });
        setTimeout(() => void queue?.requestClose(), 400);
        return;
      }
      case 'queue-end-clear':
        this.openQueue('end-clear');
        return;
      case 'queue-end-skipped':
        this.openQueue('end-skipped');
        return;
      default:
        return;
    }
  }
}
