import { isPushLanguage, type PushLanguage } from '@shared/contracts';

/**
 * Notification copy. The Worker has no Transloco, so the two languages of `owner.language` live here (architect note
 * on #11); the wording follows the approved #36 design, with the polite «вы» (owner decision 2026-10-01).
 */

// The type and its guard moved to @shared/contracts with #793 (a device stores its language); re-exported so the
// Workers keep importing them from here.
export { isPushLanguage, type PushLanguage };

interface PushCopy {
  readonly questionTitle: (project: string) => string;
  readonly testTitle: string;
  readonly testBody: string;
  /** An account notice of an `all`-scope runner serving a project (#793, UX note "Push title"/"Push body"). */
  readonly runnerScopeTitle: string;
  readonly runnerScopeBody: (project: string) => string;
  /**
   * An account notice of a runner that now serves every project (#1085): enrolled with `all` or re-scoped to it. The
   * body names the first project and how many more; a single project reads as `runnerScopeBody`.
   */
  readonly runnerWidenedTitle: string;
  readonly runnerWidenedBody: (project: string, more: number) => string;
  /**
   * The digest of notices pushed as none under the spam cap (#793, security pass; decision 6a). Neutral about the kind
   * (owner, 2026-11-30, on #1085): one digest may hold new-project and widened-runner notices alike.
   */
  readonly noticeDigestTitle: (count: number) => string;
  readonly noticeDigestBody: string;
  /** A PM chat reply (#17, owner-approved copy 2026-11-30). */
  readonly chatReplyTitle: (project: string) => string;
}

/**
 * The Russian plural of a counted noun: 1 проект, 2–4 проекта, 5–20 проектов, then by the last two digits. The
 * console's Transloco does this client-side; the Worker has no i18n runtime, so the one rule it needs lives here.
 */
export function ruPlural(count: number, one: string, few: string, many: string): string {
  const n = Math.abs(Math.trunc(count));
  const lastTwo = n % 100;
  const last = n % 10;
  if (lastTwo >= 11 && lastTwo <= 19) {
    return many;
  }
  if (last === 1) {
    return one;
  }
  if (last >= 2 && last <= 4) {
    return few;
  }
  return many;
}

export const PUSH_COPY: Readonly<Record<PushLanguage, PushCopy>> = {
  ru: {
    questionTitle: (project) => `${project} · нужен ваш ответ`,
    testTitle: 'Тестовое уведомление',
    testBody: 'Работает. Нажмите, чтобы открыть «Ждут вас».',
    runnerScopeTitle: 'Новый проект на общих раннерах',
    runnerScopeBody: (project) => `Проект «${project}»: подробности в консоли.`,
    runnerWidenedTitle: 'Раннер получил доступ ко всем проектам',
    runnerWidenedBody: (project, more) =>
      more === 0
        ? `Проект «${project}»: подробности в консоли.`
        : `Проект «${project}» и ещё ${String(more)}: подробности в консоли.`,
    noticeDigestTitle: (count) =>
      `${String(count)} ${ruPlural(count, 'уведомление', 'уведомления', 'уведомлений')} о раннерах`,
    noticeDigestBody: 'Подробности в консоли.',
    chatReplyTitle: (project) => `PM ответил · ${project}`,
  },
  en: {
    questionTitle: (project) => `${project} · your answer is needed`,
    testTitle: 'Test notification',
    testBody: 'It works. Tap to open Needs you.',
    runnerScopeTitle: 'New project on account-wide runners',
    runnerScopeBody: (project) => `Project “${project}”: details in the console.`,
    runnerWidenedTitle: 'A runner now has access to all projects',
    runnerWidenedBody: (project, more) =>
      more === 0
        ? `Project “${project}”: details in the console.`
        : `Project “${project}” and ${String(more)} more: details in the console.`,
    noticeDigestTitle: (count) => `${String(count)} runner ${count === 1 ? 'notice' : 'notices'}`,
    noticeDigestBody: 'Details in the console.',
    chatReplyTitle: (project) => `PM replied · ${project}`,
  },
};
