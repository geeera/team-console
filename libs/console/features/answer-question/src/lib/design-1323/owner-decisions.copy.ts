// Prototype copy for #1323 (UX spec §10). Kept local so the design PR does not touch the shipped catalogues; the
// production slices move these strings to the `questions.options.*`, `answer.*` and `queue.*` keys of all 7 catalogues.

export type ProtoLang = 'ru' | 'en';

const RU = {
  pageTitle: 'Ждут вас',
  lead: 'Ждут ответа: {n} · проектов: {k}',
  queueStart: 'Ответить по очереди · {n}',
  batch: 'Одобрить советы команды ({n})',
  number: 'Вопрос {n}.',
  recommended: 'Рекомендуем',
  changed: 'Изменено. Команда рекомендовала ({letter}).',
  restore: 'Вернуть ({letter})',
  summaryTitle: 'Ваш выбор отличается от рекомендованного:',
  summaryLine: 'Вопрос {n}: ({chosen}) вместо ({recommended})',
  comment: 'Комментарий для команды',
  commentHint: 'Необязательно. Команда прочитает его вместе с вашим выбором.',
  memberNote: 'Решает владелец аккаунта.',
  asRecommended: 'Как рекомендовано',
  answerThisWay: 'Ответить так',
  reject: 'Отклонить',
  details: 'Подробнее',
  busy: 'Записываем ответ на #{n}…',
  decided: 'Решено',
  receiptRecommended: 'Как рекомендовано',
  receiptChangedOne: 'Изменено: вопрос {n} — ({letter})',
  receiptMeta: '#{n} · {time} · ждёт команду',
  receiptOpen: 'Комментарий на GitHub',
  moreWaiting: 'Ещё ждут: {n} — ответить по очереди',
  confirmRecommendedTitle: 'Ответить как рекомендовано?',
  yourAnswer: 'Ваш ответ:',
  choiceLine: 'Вопрос {n} → ({letter}) {text}',
  wasRecommended: '(рекомендовали ({letter}))',
  ifApproved: 'Если одобрите:',
  cost: 'Цена и риск:',
  confirmOk: 'Подтвердить',
  confirmBack: 'Вернуться к вопросу',
  changedTitle: 'Вопрос изменился',
  changedBody:
    'Команда изменила вопросы, пока карточка была открыта. Ничего не записано. Ниже — текущая версия, выбран рекомендованный вариант.',
  alreadyTitle: 'На этот вопрос уже ответили',
  alreadyBody: 'Ответ записан {time}. Новый ответ не нужен.',
  refresh: 'Обновить список',
  next: 'Дальше',
  queueTitle: 'По очереди',
  position: '{pos} из {total}',
  skip: 'Пропустить',
  close: 'Закрыть',
  endSkipped: 'Отвечено: {answered}. Пропущено: {skipped} — они остались в «Ждут вас».',
  reviewSkipped: 'Пройти пропущенные',
  newArrived: 'Пока вы отвечали, пришло ещё: {n}',
  answerNew: 'Ответить и на них',
  leaveTitle: 'Выйти без ответа?',
  leaveMessage: 'Ваш выбор в этом вопросе не сохранится.',
  leaveOk: 'Выйти',
  leaveStay: 'Остаться',
  clearStamp: 'Всё решено',
  clearTitle: 'Стол чист. Команда работает',
  pushTitle: '{project} · нужно ваше решение',
  pushAction: 'Как рекомендовано',
  pushNow: 'сейчас',
  pushApp: 'Team Console',
  pushIcon: 'TC',
  pushAndroidNote:
    'Android и Chrome на компьютере: кнопка «Как рекомендовано» открывает карточку с подтверждением.',
  pushIosNote: 'iPhone и Safari: кнопок нет — нажатие открывает карточку.',
  lockTime: '9:41',
  lockDate: 'среда, 10 декабря',
  category: { money: 'деньги', access: 'доступы', legal: 'юридическое', release: 'релиз' },
  confirm: {
    money: {
      title: 'Подтвердите решение о деньгах',
      effect:
        'После ответа команда сможет тратить деньги так, как вы выбрали: оплатить, подключить или сменить тариф. Отменить можно только новым решением.',
    },
    legal: {
      title: 'Подтвердите юридическое решение',
      effect:
        'Этот ответ команда примет как ваше юридическое согласие: условия, лицензию или обработку данных. Действовать будет от вашего имени.',
    },
    access: {
      title: 'Подтвердите решение о доступе',
      effect:
        'После ответа команда выдаст или изменит доступ так, как вы выбрали: к репозиторию, аккаунту или секретам.',
    },
    release: {
      title: 'Подтвердите решение о релизе',
      effect:
        'После ответа команда выпустит или задержит релиз так, как вы выбрали. Пользователи увидят результат.',
    },
  },
};

export type ProtoCopy = typeof RU;

const EN: ProtoCopy = {
  pageTitle: 'Needs you',
  lead: 'Waiting for an answer: {n} · projects: {k}',
  queueStart: 'Answer one by one · {n}',
  batch: 'Approve the team’s advice ({n})',
  number: 'Question {n}.',
  recommended: 'Recommended',
  changed: 'Changed. The team recommended ({letter}).',
  restore: 'Back to ({letter})',
  summaryTitle: 'Your choice differs from the recommendation:',
  summaryLine: 'Question {n}: ({chosen}) instead of ({recommended})',
  comment: 'Comment for the team',
  commentHint: 'Optional. The team reads it with your choice.',
  memberNote: 'The account owner decides.',
  asRecommended: 'As recommended',
  answerThisWay: 'Answer this way',
  reject: 'Reject',
  details: 'Details',
  busy: 'Posting your answer to #{n}…',
  decided: 'Decided',
  receiptRecommended: 'As recommended',
  receiptChangedOne: 'Changed: question {n} — ({letter})',
  receiptMeta: '#{n} · {time} · waiting for the team',
  receiptOpen: 'Comment on GitHub',
  moreWaiting: '{n} more waiting — answer one by one',
  confirmRecommendedTitle: 'Answer as recommended?',
  yourAnswer: 'Your answer:',
  choiceLine: 'Question {n} → ({letter}) {text}',
  wasRecommended: '(recommended: ({letter}))',
  ifApproved: 'If you approve:',
  cost: 'Cost and risk:',
  confirmOk: 'Confirm',
  confirmBack: 'Back to the question',
  changedTitle: 'The question changed',
  changedBody:
    'The team changed the questions while the card was open. Nothing was recorded. Below is the current version, with the recommended option selected.',
  alreadyTitle: 'This question is already answered',
  alreadyBody: 'An answer was recorded at {time}. No new answer is needed.',
  refresh: 'Refresh the list',
  next: 'Next',
  queueTitle: 'One by one',
  position: '{pos} of {total}',
  skip: 'Skip',
  close: 'Close',
  endSkipped: 'Answered: {answered}. Skipped: {skipped} — they stay in Needs you.',
  reviewSkipped: 'Go through the skipped',
  newArrived: 'While you answered, more arrived: {n}',
  answerNew: 'Answer those too',
  leaveTitle: 'Leave without answering?',
  leaveMessage: 'Your choice on this question is not saved.',
  leaveOk: 'Leave',
  leaveStay: 'Stay',
  clearStamp: 'All decided',
  clearTitle: 'Clear desk. The team is working',
  pushTitle: '{project} · your decision is needed',
  pushAction: 'As recommended',
  pushNow: 'now',
  pushApp: 'Team Console',
  pushIcon: 'TC',
  pushAndroidNote: 'Android and desktop Chrome: «As recommended» opens the card with the confirmation.',
  pushIosNote: 'iPhone and Safari: no buttons — a tap opens the card.',
  lockTime: '9:41',
  lockDate: 'Wednesday, 10 December',
  category: { money: 'money', access: 'access', legal: 'legal', release: 'release' },
  confirm: {
    money: {
      title: 'Confirm a money decision',
      effect:
        'Once you answer, the team can spend money as you chose: pay for, add or change a plan. Only a new decision undoes it.',
    },
    legal: {
      title: 'Confirm a legal decision',
      effect:
        'The team takes this answer as your legal consent: terms, a licence or data processing. It acts in your name.',
    },
    access: {
      title: 'Confirm an access decision',
      effect:
        'Once you answer, the team grants or changes access as you chose: to a repository, an account or secrets.',
    },
    release: {
      title: 'Confirm a release decision',
      effect: 'Once you answer, the team ships or holds the release as you chose. Users see the result.',
    },
  },
};

export const PROTO_COPY: Readonly<Record<ProtoLang, ProtoCopy>> = { ru: RU, en: EN };

/** `{name}` placeholders, filled as plain text (the prototype interpolates only). */
export function fill(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}
