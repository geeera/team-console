import { markdownToPlainText } from '@shared/plain-text';
import {
  appIconDirOf,
  environmentLabelOf,
  isValidSlug,
  type AccountStopTrigger,
  type Environment,
} from '@shared/contracts';
import { PUSH_COPY, type PushLanguage } from './copy';

/** Title and body are cut to this many characters, the ellipsis included (threat model on #11, row 6). */
export const PUSH_TEXT_MAX_LENGTH = 120;

/** Where the test notification leads: the cross-project Needs you list. */
export const PUSH_TEST_URL = '/needs-you';

/**
 * Where an account notice's push and its digest lead (#793 slice 5): the console's notice list, which the console's
 * `push-target.ts` allow-list admits as this exact path. A fixed path, never server-supplied.
 */
export const ACCOUNT_NOTICE_PUSH_URL = '/notices';

const iconOf = (environment: Environment): string => `${appIconDirOf(environment)}/icon-192.png`;
const ICON = iconOf('production');

/**
 * The Angular service worker's `notification` payload: ngsw shows it and, on a tap, runs `onActionClick.default`
 * with no code of ours (ADR 0001 decision 3). The URL is always a same-origin path built here.
 */
export interface PushNotification {
  readonly notification: {
    readonly title: string;
    readonly body: string;
    readonly tag: string;
    readonly icon: string;
    readonly lang: PushLanguage;
    /**
     * #1323: a button beside the notification where the platform draws one (Android and desktop Chrome / Edge; iOS and
     * Safari show none and the tap alone works). Each `action` has its own `onActionClick` entry.
     */
    readonly actions?: readonly PushAction[];
    readonly data: {
      readonly onActionClick: {
        readonly default: PushNavigation;
        readonly recommended?: PushNavigation;
      };
    };
  };
}

/** What ngsw does on a tap: only ever navigate to a same-origin path built here, never `sendRequest`. */
export interface PushNavigation {
  readonly operation: 'navigateLastFocusedOrOpen';
  readonly url: string;
}

export interface PushAction {
  readonly action: 'recommended';
  readonly title: string;
}

export class InvalidPushTargetError extends Error {
  constructor(what: 'slug' | 'number' | 'url') {
    super(`a push target needs a valid project ${what}`);
    this.name = 'InvalidPushTargetError';
  }
}

// Bidi marks, overrides and isolates are dropped: they can make the text read differently from what it is.
const BIDI = /[؜‎‏‪-‮⁦-⁩]/g;

// Invisible characters that let a title hide or smuggle text (security review of #165): zero-width space, joiners
// and the LRM/RLM marks, word joiner and invisible operators, the BOM, and the Unicode tag block.
const INVISIBLE = /[\u200B-\u200F\u2060-\u2064\uFEFF]|\u{E0000}|[\u{E0001}-\u{E007F}]/gu;

function isControl(char: string): boolean {
  const code = char.charCodeAt(0);
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

/** One line of plain text for a lock screen: no controls, no bidi tricks, no invisibles, at most 120 characters. */
export function cleanPushText(text: string): string {
  const spaced = [...text.replace(BIDI, '').replace(INVISIBLE, '')]
    .map((char) => (isControl(char) ? ' ' : char))
    .join('');
  const flat = spaced.replace(/\s+/g, ' ').trim();
  const chars = [...flat];
  return chars.length <= PUSH_TEXT_MAX_LENGTH
    ? flat
    : `${chars
        .slice(0, PUSH_TEXT_MAX_LENGTH - 1)
        .join('')
        .trimEnd()}…`;
}

function assertTarget(slug: string, number: number): void {
  if (!isValidSlug(slug)) {
    throw new InvalidPushTargetError('slug');
  }
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new InvalidPushTargetError('number');
  }
}

/** `/p/{slug}/questions#{n}`: a relative path to the item in its project space, never another origin. */
export function questionPushUrl(slug: string, number: number): string {
  assertTarget(slug, number);
  return `/p/${slug}/questions#${String(number)}`;
}

/**
 * `/p/{slug}/questions/recommended#{n}` (#1323): the item with the confirmation of the recommended answer open. The
 * console's `push-target.ts` admits exactly this form; opening it writes nothing, only «Подтвердить» on the page does.
 */
export function recommendedPushUrl(slug: string, number: number): string {
  assertTarget(slug, number);
  return `/p/${slug}/questions/recommended#${String(number)}`;
}

function notification(
  language: PushLanguage,
  title: string,
  body: string,
  tag: string,
  url: string,
): PushNotification {
  return {
    notification: {
      title: cleanPushText(title),
      body: cleanPushText(body),
      tag,
      icon: ICON,
      lang: language,
      data: { onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url } } },
    },
  };
}

/**
 * #1323: `decision` is an item the owner decides (a question, a design, a release), titled «… · нужно ваше решение»;
 * `answer` is any other waiting item («… · нужен ваш ответ», answered «Готово»).
 */
export type QuestionPushKind = 'answer' | 'decision';

export interface QuestionPushInput {
  readonly language: PushLanguage;
  readonly slug: string;
  /** What the owner calls the project; untrusted text, cleaned like the title. */
  readonly projectName: string;
  readonly number: number;
  /** The issue title from GitHub: untrusted. */
  readonly issueTitle: string;
  readonly kind: QuestionPushKind;
  /**
   * #1323: the team's valid option card, so the «Как рекомендовано» button may lead to its confirmation. The caller
   * decides it from the trusted author and the parsed body; nothing of the body reaches the payload.
   */
  readonly recommendedAction: boolean;
}

/**
 * An item that waits for the owner's answer (built by the hooks Worker in #12). The lock screen shows the project,
 * the number and the issue title, never an option, a recommendation, a category or a cost (#1323).
 */
export function questionNotification(input: QuestionPushInput): PushNotification {
  const copy = PUSH_COPY[input.language];
  const project = cleanPushText(input.projectName);
  const built = notification(
    input.language,
    input.kind === 'decision' ? copy.decisionTitle(project) : copy.questionTitle(project),
    `#${String(input.number)} ${input.issueTitle}`,
    `p/${input.slug}/questions/${String(input.number)}`,
    questionPushUrl(input.slug, input.number),
  );
  if (!input.recommendedAction) {
    return built;
  }
  const { notification: shown } = built;
  return {
    notification: {
      ...shown,
      actions: [{ action: 'recommended', title: copy.recommendedAction }],
      data: {
        onActionClick: {
          ...shown.data.onActionClick,
          recommended: {
            operation: 'navigateLastFocusedOrOpen',
            url: recommendedPushUrl(input.slug, input.number),
          },
        },
      },
    },
  };
}

/** A same-origin path, optionally with a digits-only fragment: never another origin, scheme or query. */
const SAME_ORIGIN_PATH = /^\/[a-z0-9-]+(?:\/[a-z0-9-]+)*(?:#[0-9]+)?$/;

export interface LinkNotificationInput {
  readonly language: PushLanguage;
  /** May carry untrusted text; cleaned like every notification text. */
  readonly title: string;
  readonly body: string;
  /** A path the caller built from trusted parts, e.g. `/p/{slug}/board`. */
  readonly url: string;
}

/**
 * Any other notification of the hooks Worker (#12): PM replied, team paused, release ready, deploy failed, access
 * lost. The tag is the url, so a repeat of the same event replaces the earlier notification on the device.
 */
export function linkNotification(input: LinkNotificationInput): PushNotification {
  if (!SAME_ORIGIN_PATH.test(input.url)) {
    throw new InvalidPushTargetError('url');
  }
  return notification(input.language, input.title, input.body, input.url, input.url);
}

/**
 * The notification as the environment that sends it shows it (#237): outside production the title starts with
 * `[Dev] ` / `[Stage] ` / `[Local] ` and the icon is that environment's, so a lock screen never passes a dev item off
 * as a production one. Production's is returned unchanged.
 */
export function forEnvironment(message: PushNotification, environment: Environment): PushNotification {
  const label = environmentLabelOf(environment);
  if (label === null) {
    return message;
  }
  return {
    notification: {
      ...message.notification,
      // Cleaned again so the prefixed title still fits the 120-character cut.
      title: cleanPushText(`[${label}] ${message.notification.title}`),
      icon: iconOf(environment),
    },
  };
}

export interface RunnerScopeNoticeInput {
  readonly language: PushLanguage;
  /** What the owner calls the project; untrusted text, cleaned like the title. */
  readonly projectName: string;
}

/**
 * An account notice that an `all`-scope runner serves a new or newly-subscription project (#793, decision 5a): a
 * generic title and the project name, nothing else — no runner, actor, repository or installation (security pass
 * "Data minimisation"). The tag keeps one card per notice kind on the device; the push service's `Topic` is the
 * caller's (`PushSendOptions`), the notice id.
 */
export function runnerScopeNotification(input: RunnerScopeNoticeInput): PushNotification {
  const copy = PUSH_COPY[input.language];
  return notification(
    input.language,
    copy.runnerScopeTitle,
    copy.runnerScopeBody(cleanPushText(input.projectName)),
    'account-notice',
    ACCOUNT_NOTICE_PUSH_URL,
  );
}

export interface RunnerWidenedNoticeInput {
  readonly language: PushLanguage;
  /** The first project the runner now serves, by what the owner calls it; untrusted text, cleaned like the title. */
  readonly projectName: string;
  /** How many other projects it now serves besides that one. */
  readonly moreProjects: number;
}

/**
 * An account notice that a runner now serves every project of the account (#1085): enrolled with `all` or re-scoped
 * to it. As `runnerScopeNotification`, a generic title and a project name, plus how many more — never the runner.
 */
export function runnerWidenedNotification(input: RunnerWidenedNoticeInput): PushNotification {
  if (!Number.isInteger(input.moreProjects) || input.moreProjects < 0) {
    throw new RangeError(`more projects is a count: ${String(input.moreProjects)}`);
  }
  const copy = PUSH_COPY[input.language];
  return notification(
    input.language,
    copy.runnerWidenedTitle,
    copy.runnerWidenedBody(cleanPushText(input.projectName), input.moreProjects),
    'account-notice',
    ACCOUNT_NOTICE_PUSH_URL,
  );
}

/** An account notice of a stop or a resume of all its work (#1559): fixed text, no person and no project. */
export function accountStopNotification(
  language: PushLanguage,
  trigger: AccountStopTrigger,
): PushNotification {
  const copy = PUSH_COPY[language];
  return notification(
    language,
    trigger === 'stopped' ? copy.accountStoppedTitle : copy.accountResumedTitle,
    copy.accountStopBody,
    'account-notice',
    ACCOUNT_NOTICE_PUSH_URL,
  );
}

/** An account notice that a runner refused a project's repository (#1612): the project's name, never the repository. */
export function repositoryRefusedNotification(input: RunnerScopeNoticeInput): PushNotification {
  const copy = PUSH_COPY[input.language];
  return notification(
    input.language,
    copy.repositoryRefusedTitle,
    copy.repositoryRefusedBody(cleanPushText(input.projectName)),
    'account-notice',
    ACCOUNT_NOTICE_PUSH_URL,
  );
}

/** How many notices one digest can name: anything larger is "many" by any reading, and the number stays short. */
export const NOTICE_DIGEST_COUNT_MAX = 9999;

/**
 * The digest of notices the spam cap held back from pushing (#793, decision 6a): the count only. Replaces an earlier
 * digest on the device (same tag) so a long burst leaves one card.
 */
export function noticeDigestNotification(language: PushLanguage, count: number): PushNotification {
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`a digest counts at least one notice: ${String(count)}`);
  }
  const copy = PUSH_COPY[language];
  return notification(
    language,
    copy.noticeDigestTitle(Math.min(count, NOTICE_DIGEST_COUNT_MAX)),
    copy.noticeDigestBody,
    'account-notice-digest',
    ACCOUNT_NOTICE_PUSH_URL,
  );
}

/** "Send a test" from Settings (#36): fixed text, opens Needs you. */
export function testNotification(language: PushLanguage): PushNotification {
  const copy = PUSH_COPY[language];
  return notification(language, copy.testTitle, copy.testBody, 'test', PUSH_TEST_URL);
}

export interface ChatReplyPushInput {
  readonly language: PushLanguage;
  readonly slug: string;
  /** What the owner calls the project; untrusted text, cleaned like the title. */
  readonly projectName: string;
  /** The PM's reply as stored (markdown): shown as plain text, cut to the push length. */
  readonly reply: string;
}

/** `/p/{slug}/chat`: the project's chat, never another origin. */
export function chatPushUrl(slug: string): string {
  if (!isValidSlug(slug)) {
    throw new InvalidPushTargetError('slug');
  }
  return `/p/${slug}/chat`;
}

/**
 * A PM chat reply (#17, ADR 0011 decision 5): the project in the title and the start of the reply as plain text. The
 * tag is the chat's path, so a second reply replaces the first card on the device.
 */
export function chatReplyNotification(input: ChatReplyPushInput): PushNotification {
  const url = chatPushUrl(input.slug);
  return notification(
    input.language,
    PUSH_COPY[input.language].chatReplyTitle(cleanPushText(input.projectName)),
    markdownToPlainText(input.reply),
    url,
    url,
  );
}
