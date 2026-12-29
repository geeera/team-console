import { isPushLanguage, LANGUAGE_INFO, type PushLanguage } from '@shared/contracts';

/**
 * Notification copy. The Worker has no Transloco, so every product language lives here (architect note
 * on #11); the wording follows the approved #36 design, with the polite «вы» (owner decision 2026-10-01).
 */

// The type and its guard moved to @shared/contracts with #793 (a device stores its language); re-exported so the
// Workers keep importing them from here.
export { isPushLanguage, type PushLanguage };

interface PushCopy {
  readonly questionTitle: (project: string) => string;
  /** #1323: an item the owner decides (a question, a design, a release); the body stays «#n title». */
  readonly decisionTitle: (project: string) => string;
  /** #1323: the notification's button where the platform draws one; it only opens the confirmation. */
  readonly recommendedAction: string;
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
  /** #1559: all work of the account was stopped, or resumed. Neither says who pressed. */
  readonly accountStoppedTitle: string;
  readonly accountResumedTitle: string;
  readonly accountStopBody: string;
  /** #1612: a runner refused the project's repository. */
  readonly repositoryRefusedTitle: string;
  readonly repositoryRefusedBody: (project: string) => string;
  /**
   * The digest of notices pushed as none under the spam cap (#793, security pass; decision 6a). Neutral about the kind
   * (owner, 2026-11-30, on #1085): one digest may hold notices about runners and about a stop (#1559) alike.
   */
  readonly noticeDigestTitle: (count: number) => string;
  readonly noticeDigestBody: string;
  /** A PM chat reply (#17, owner-approved copy 2026-11-30). */
  readonly chatReplyTitle: (project: string) => string;
}

/**
 * The counted form of a noun in `language`, by CLDR's rules (`Intl.PluralRules`, available in Workers): the console's
 * Transloco does this client-side, the Worker has no i18n runtime. A category the copy gives no form for reads as
 * `other`, so every language states at least that one.
 */
export function pluralOf(
  language: PushLanguage,
  count: number,
  forms: Readonly<Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }>,
): string {
  const category = new Intl.PluralRules(LANGUAGE_INFO[language].intlLocale).select(
    Math.abs(Math.trunc(count)),
  );
  return forms[category] ?? forms.other;
}

export const PUSH_COPY: Readonly<Record<PushLanguage, PushCopy>> = {
  ru: {
    questionTitle: (project) => `${project} · нужен ваш ответ`,
    decisionTitle: (project) => `${project} · нужно ваше решение`,
    recommendedAction: 'Как рекомендовано',
    testTitle: 'Тестовое уведомление',
    testBody: 'Работает. Нажмите, чтобы открыть «Ждут вас».',
    runnerScopeTitle: 'Новый проект на общих раннерах',
    runnerScopeBody: (project) => `Проект «${project}»: подробности в консоли.`,
    runnerWidenedTitle: 'Раннер получил доступ ко всем проектам',
    runnerWidenedBody: (project, more) =>
      more === 0
        ? `Проект «${project}»: подробности в консоли.`
        : `Проект «${project}» и ещё ${String(more)}: подробности в консоли.`,
    accountStoppedTitle: 'Вся работа остановлена',
    accountResumedTitle: 'Работа возобновлена',
    accountStopBody: 'Подробности в консоли.',
    repositoryRefusedTitle: 'Раннер не принял репозиторий проекта',
    repositoryRefusedBody: (project) => `Проект «${project}»: подробности в консоли.`,
    noticeDigestTitle: (count) =>
      `${String(count)} ${pluralOf('ru', count, {
        one: 'уведомление',
        few: 'уведомления',
        many: 'уведомлений',
        other: 'уведомления',
      })}`,
    noticeDigestBody: 'Подробности в консоли.',
    chatReplyTitle: (project) => `PM ответил · ${project}`,
  },
  en: {
    questionTitle: (project) => `${project} · your answer is needed`,
    decisionTitle: (project) => `${project} · your decision is needed`,
    recommendedAction: 'As recommended',
    testTitle: 'Test notification',
    testBody: 'It works. Tap to open Needs you.',
    runnerScopeTitle: 'New project on account-wide runners',
    runnerScopeBody: (project) => `Project “${project}”: details in the console.`,
    runnerWidenedTitle: 'A runner now has access to all projects',
    runnerWidenedBody: (project, more) =>
      more === 0
        ? `Project “${project}”: details in the console.`
        : `Project “${project}” and ${String(more)} more: details in the console.`,
    accountStoppedTitle: 'All work is stopped',
    accountResumedTitle: 'Work is resumed',
    accountStopBody: 'Details in the console.',
    repositoryRefusedTitle: 'A runner refused a project’s repository',
    repositoryRefusedBody: (project) => `Project “${project}”: details in the console.`,
    noticeDigestTitle: (count) =>
      `${String(count)} ${pluralOf('en', count, { one: 'notice', other: 'notices' })}`,
    noticeDigestBody: 'Details in the console.',
    chatReplyTitle: (project) => `PM replied · ${project}`,
  },
  uk: {
    questionTitle: (project) => `${project} · потрібна ваша відповідь`,
    decisionTitle: (project) => `${project} · потрібне ваше рішення`,
    recommendedAction: 'Як рекомендовано',
    testTitle: 'Тестове сповіщення',
    testBody: 'Працює. Натисніть, щоб відкрити «Чекають вас».',
    runnerScopeTitle: 'Новий проєкт на спільних раннерах',
    runnerScopeBody: (project) => `Проєкт «${project}»: подробиці в консолі.`,
    runnerWidenedTitle: 'Раннер отримав доступ до всіх проєктів',
    runnerWidenedBody: (project, more) =>
      more === 0
        ? `Проєкт «${project}»: подробиці в консолі.`
        : `Проєкт «${project}» і ще ${String(more)}: подробиці в консолі.`,
    accountStoppedTitle: 'Усю роботу зупинено',
    accountResumedTitle: 'Роботу відновлено',
    accountStopBody: 'Подробиці в консолі.',
    repositoryRefusedTitle: 'Раннер не прийняв репозиторій проєкту',
    repositoryRefusedBody: (project) => `Проєкт «${project}»: подробиці в консолі.`,
    noticeDigestTitle: (count) =>
      `${String(count)} ${pluralOf('uk', count, {
        one: 'сповіщення',
        few: 'сповіщення',
        many: 'сповіщень',
        other: 'сповіщення',
      })}`,
    noticeDigestBody: 'Подробиці в консолі.',
    chatReplyTitle: (project) => `PM відповів · ${project}`,
  },
  de: {
    questionTitle: (project) => `${project} · Ihre Antwort wird benötigt`,
    decisionTitle: (project) => `${project} · Ihre Entscheidung wird benötigt`,
    recommendedAction: 'Wie empfohlen',
    testTitle: 'Testmitteilung',
    testBody: 'Es funktioniert. Tippen Sie, um „Wartet auf Sie“ zu öffnen.',
    runnerScopeTitle: 'Neues Projekt auf kontoweiten Runnern',
    runnerScopeBody: (project) => `Projekt „${project}“: Details in der Konsole.`,
    runnerWidenedTitle: 'Ein Runner hat jetzt Zugriff auf alle Projekte',
    runnerWidenedBody: (project, more) =>
      more === 0
        ? `Projekt „${project}“: Details in der Konsole.`
        : `Projekt „${project}“ und ${String(more)} weitere: Details in der Konsole.`,
    accountStoppedTitle: 'Die gesamte Arbeit ist gestoppt',
    accountResumedTitle: 'Die Arbeit läuft wieder',
    accountStopBody: 'Details in der Konsole.',
    repositoryRefusedTitle: 'Ein Runner hat das Repository eines Projekts abgelehnt',
    repositoryRefusedBody: (project) => `Projekt „${project}“: Details in der Konsole.`,
    noticeDigestTitle: (count) =>
      `${String(count)} ${pluralOf('de', count, { one: 'Hinweis', other: 'Hinweise' })}`,
    noticeDigestBody: 'Details in der Konsole.',
    chatReplyTitle: (project) => `PM hat geantwortet · ${project}`,
  },
  es: {
    questionTitle: (project) => `${project} · se necesita su respuesta`,
    decisionTitle: (project) => `${project} · se necesita su decisión`,
    recommendedAction: 'Como se recomienda',
    testTitle: 'Notificación de prueba',
    testBody: 'Funciona. Toque para abrir «Pendientes».',
    runnerScopeTitle: 'Proyecto nuevo en runners de la cuenta',
    runnerScopeBody: (project) => `Proyecto «${project}»: detalles en la consola.`,
    runnerWidenedTitle: 'Un runner ahora tiene acceso a todos los proyectos',
    runnerWidenedBody: (project, more) =>
      more === 0
        ? `Proyecto «${project}»: detalles en la consola.`
        : `Proyecto «${project}» y ${String(more)} más: detalles en la consola.`,
    accountStoppedTitle: 'Todo el trabajo está detenido',
    accountResumedTitle: 'El trabajo se ha reanudado',
    accountStopBody: 'Detalles en la consola.',
    repositoryRefusedTitle: 'Un runner ha rechazado el repositorio de un proyecto',
    repositoryRefusedBody: (project) => `Proyecto «${project}»: detalles en la consola.`,
    noticeDigestTitle: (count) =>
      `${String(count)} ${pluralOf('es', count, { one: 'aviso', other: 'avisos' })}`,
    noticeDigestBody: 'Detalles en la consola.',
    chatReplyTitle: (project) => `El PM respondió · ${project}`,
  },
  pl: {
    questionTitle: (project) => `${project} · wymagana odpowiedź`,
    decisionTitle: (project) => `${project} · wymagana decyzja`,
    recommendedAction: 'Zgodnie z zaleceniem',
    testTitle: 'Powiadomienie testowe',
    testBody: 'Działa. Stuknij, aby otworzyć „Do odpowiedzi”.',
    runnerScopeTitle: 'Nowy projekt na runnerach konta',
    runnerScopeBody: (project) => `Projekt „${project}”: szczegóły w konsoli.`,
    runnerWidenedTitle: 'Runner ma teraz dostęp do wszystkich projektów',
    runnerWidenedBody: (project, more) =>
      more === 0
        ? `Projekt „${project}”: szczegóły w konsoli.`
        : `Projekt „${project}” i ${String(more)} więcej: szczegóły w konsoli.`,
    accountStoppedTitle: 'Cała praca jest zatrzymana',
    accountResumedTitle: 'Praca została wznowiona',
    accountStopBody: 'Szczegóły w konsoli.',
    repositoryRefusedTitle: 'Runner odrzucił repozytorium projektu',
    repositoryRefusedBody: (project) => `Projekt „${project}”: szczegóły w konsoli.`,
    noticeDigestTitle: (count) =>
      `${String(count)} ${pluralOf('pl', count, {
        one: 'komunikat',
        few: 'komunikaty',
        many: 'komunikatów',
        other: 'komunikatu',
      })}`,
    noticeDigestBody: 'Szczegóły w konsoli.',
    chatReplyTitle: (project) => `Odpowiedź od PM · ${project}`,
  },
  'pt-BR': {
    questionTitle: (project) => `${project} · precisa da sua resposta`,
    decisionTitle: (project) => `${project} · precisa da sua decisão`,
    recommendedAction: 'Como recomendado',
    testTitle: 'Notificação de teste',
    testBody: 'Funcionou. Toque para abrir “Pendências”.',
    runnerScopeTitle: 'Novo projeto nos runners da conta',
    runnerScopeBody: (project) => `Projeto “${project}”: detalhes no console.`,
    runnerWidenedTitle: 'O runner agora tem acesso a todos os projetos',
    runnerWidenedBody: (project, more) =>
      more === 0
        ? `Projeto “${project}”: detalhes no console.`
        : `Projeto “${project}” e mais ${String(more)}: detalhes no console.`,
    accountStoppedTitle: 'Todo o trabalho está parado',
    accountResumedTitle: 'O trabalho foi retomado',
    accountStopBody: 'Detalhes no console.',
    repositoryRefusedTitle: 'Um runner recusou o repositório de um projeto',
    repositoryRefusedBody: (project) => `Projeto “${project}”: detalhes no console.`,
    noticeDigestTitle: (count) =>
      `${String(count)} ${pluralOf('pt-BR', count, {
        one: 'aviso',
        other: 'avisos',
      })}`,
    noticeDigestBody: 'Detalhes no console.',
    chatReplyTitle: (project) => `Resposta do PM · ${project}`,
  },
};
