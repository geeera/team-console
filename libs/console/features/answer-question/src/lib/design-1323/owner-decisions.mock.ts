// Mock items for the #1323 prototype: the team's own questions with the canonical owner questions (#1321). Texts are
// in the owner's language, as the team writes the card's summary and questions.

import type { QuestionItem } from '@console/entities/question';
import type { OwnerCategory, OwnerQuestionDto } from '@shared/contracts';
import type { ProtoLang } from './owner-decisions.copy';

export type SensitiveCategory = Extract<OwnerCategory, 'money' | 'legal' | 'access' | 'release'>;

export function isSensitive(category: OwnerCategory | null): category is SensitiveCategory {
  return category === 'money' || category === 'legal' || category === 'access' || category === 'release';
}

export interface ProtoItem {
  /** The card as the console reads it; `ownerQuestions` stays off it — the prototype draws them as radios. */
  readonly item: QuestionItem;
  readonly questions: readonly OwnerQuestionDto[];
}

interface Draft {
  readonly slug: string;
  readonly name: string;
  readonly number: number;
  readonly category: OwnerCategory | null;
  readonly title: string;
  readonly summary: string;
  readonly why: string;
  readonly ifApproved: string | null;
  readonly ifRejected: string | null;
  readonly cost: string | null;
  readonly questions: readonly OwnerQuestionDto[];
}

function q(number: number, text: string, options: readonly string[], recommended: number): OwnerQuestionDto {
  return {
    number,
    text,
    options: options.map((option, index) => ({
      letter: String.fromCharCode(97 + index),
      text: option,
      recommended: index === recommended,
    })),
  };
}

function protoItem(draft: Draft): ProtoItem {
  return {
    questions: draft.questions,
    item: {
      project: { slug: draft.slug, name: draft.name },
      section: 'question',
      number: draft.number,
      key: null,
      askId: null,
      title: draft.title,
      url: `https://github.com/acme/${draft.slug}/issues/${draft.number}`,
      ask: null,
      body: null,
      authorTrusted: true,
      allowedCommands: ['approve', 'reject'],
      category: draft.category,
      recommendation: null,
      context: {
        summary: draft.summary,
        question: null,
        why: draft.why,
        ifApproved: draft.ifApproved,
        ifRejected: draft.ifRejected,
        costAndRisk: draft.cost,
        structured: true,
      },
      ownerQuestions: null,
    },
  };
}

const RU = {
  storage: protoItem({
    slug: 'team-console',
    name: 'team-console',
    number: 412,
    category: 'scope',
    title: 'Artifact storage for design previews',
    summary: 'Хранилище для артефактов',
    why: 'R2 бесплатно покрывает наш объём, и его не нужно сопровождать самим.',
    ifApproved: 'Превью дизайнов будут храниться 90 дней и открываться с телефона.',
    ifRejected: 'Превью остаются только в PR, как сейчас.',
    cost: null,
    questions: [
      q(
        1,
        'Какое хранилище берём?',
        ['Cloudflare R2, бесплатно до 10 ГБ', 'Свой SeaweedFS на сервере раннера'],
        0,
      ),
      q(2, 'Кто может отвечать с телефона?', ['Только владелец', 'Владелец и approver'], 0),
    ],
  }),
  billing: protoItem({
    slug: 'billing',
    name: 'billing',
    number: 88,
    category: 'money',
    title: 'Workers Paid plan',
    summary: 'Платный тариф Workers',
    why: 'На Free мы упираемся в лимит запросов в часы пик.',
    ifApproved: 'Лимит запросов вырастет до 10 млн в месяц, ошибки 429 уйдут.',
    ifRejected: 'Остаёмся на Free; в часы пик часть запросов будет отклонена.',
    cost: '$5 в месяц, списывается с карты аккаунта Cloudflare. Риск — рост счёта при всплеске трафика.',
    questions: [q(1, 'Переходим на Paid?', ['Да, $5 в месяц', 'Нет, остаёмся на Free'], 0)],
  }),
  access: protoItem({
    slug: 'team-console',
    name: 'team-console',
    number: 431,
    category: 'access',
    title: 'Deploy key for the staging runner',
    summary: 'Ключ деплоя для раннера stage',
    why: 'Раннеру нужен только деплой; запись в репозиторий ему не нужна.',
    ifApproved: 'Команда добавит ключ в секреты репозитория и в раннер.',
    ifRejected: 'Деплой на stage остаётся ручным.',
    cost: null,
    questions: [
      q(1, 'Какой доступ даём раннеру?', ['Только деплой (environment stage)', 'Запись в репозиторий'], 0),
      q(2, 'Где храним ключ?', ['GitHub Secrets', 'Cloudflare Secrets Store'], 0),
    ],
  }),
  legal: protoItem({
    slug: 'reader',
    name: 'reader',
    number: 57,
    category: 'legal',
    title: 'Font licence',
    summary: 'Лицензия шрифта для обложек',
    why: 'OFL разрешает встраивание без отчислений.',
    ifApproved: 'Шрифт войдёт в сборку, лицензия — в NOTICE.',
    ifRejected: 'Обложки останутся на системном шрифте.',
    cost: null,
    questions: [q(1, 'Берём шрифт по лицензии OFL?', ['Да, Inter (OFL 1.1)', 'Нет, системный шрифт'], 0)],
  }),
  release: protoItem({
    slug: 'reader',
    name: 'reader',
    number: 61,
    category: 'release',
    title: 'Release 2.4',
    summary: 'Релиз 2.4 сегодня вечером',
    why: 'Все проверки зелёные, на stage два дня без ошибок.',
    ifApproved: 'Релиз уйдёт в 19:00, пользователи получат офлайн-режим.',
    ifRejected: 'Релиз переносится на понедельник.',
    cost: null,
    questions: [q(1, 'Когда выпускаем?', ['Сегодня в 19:00', 'В понедельник утром'], 0)],
  }),
};

const EN: typeof RU = {
  storage: protoItem({
    ...draftOf(RU.storage),
    summary: 'Storage for artifacts',
    why: 'R2 covers our volume for free and needs no upkeep from us.',
    ifApproved: 'Design previews are kept for 90 days and open from the phone.',
    ifRejected: 'Previews stay in the PR only, as now.',
    questions: [
      q(
        1,
        'Which storage do we use?',
        ['Cloudflare R2, free up to 10 GB', 'Our own SeaweedFS on the runner'],
        0,
      ),
      q(2, 'Who can answer from the phone?', ['The owner only', 'The owner and an approver'], 0),
    ],
  }),
  billing: protoItem({
    ...draftOf(RU.billing),
    summary: 'Workers Paid plan',
    why: 'On Free we hit the request limit at peak hours.',
    ifApproved: 'The limit grows to 10 M requests a month; the 429 errors go away.',
    ifRejected: 'We stay on Free; some requests are refused at peak hours.',
    cost: '$5 a month, charged to the Cloudflare account card. Risk: a larger bill on a traffic spike.',
    questions: [q(1, 'Do we move to Paid?', ['Yes, $5 a month', 'No, stay on Free'], 0)],
  }),
  access: protoItem({
    ...draftOf(RU.access),
    summary: 'Deploy key for the stage runner',
    why: 'The runner only deploys; it needs no write access to the repository.',
    ifApproved: 'The team adds the key to the repository secrets and the runner.',
    ifRejected: 'Deploys to stage stay manual.',
    questions: [
      q(
        1,
        'Which access does the runner get?',
        ['Deploy only (stage environment)', 'Write to the repository'],
        0,
      ),
      q(2, 'Where is the key kept?', ['GitHub Secrets', 'Cloudflare Secrets Store'], 0),
    ],
  }),
  legal: protoItem({
    ...draftOf(RU.legal),
    summary: 'Font licence for covers',
    why: 'The OFL allows embedding without royalties.',
    ifApproved: 'The font ships in the build, the licence in NOTICE.',
    ifRejected: 'Covers keep the system font.',
    questions: [
      q(1, 'Do we take the font under the OFL?', ['Yes, Inter (OFL 1.1)', 'No, the system font'], 0),
    ],
  }),
  release: protoItem({
    ...draftOf(RU.release),
    summary: 'Release 2.4 tonight',
    why: 'Every check is green; two days on stage without errors.',
    ifApproved: 'The release ships at 19:00; users get the offline mode.',
    ifRejected: 'The release moves to Monday.',
    questions: [q(1, 'When do we ship?', ['Today at 19:00', 'Monday morning'], 0)],
  }),
};

function draftOf(proto: ProtoItem): Draft {
  const { item } = proto;
  return {
    slug: item.project.slug,
    name: item.project.name,
    number: item.number,
    category: item.category,
    title: item.title,
    summary: item.context?.summary ?? item.title,
    why: item.context?.why ?? '',
    ifApproved: item.context?.ifApproved ?? null,
    ifRejected: item.context?.ifRejected ?? null,
    cost: item.context?.costAndRisk ?? null,
    questions: proto.questions,
  };
}

export type ProtoItemKey = keyof typeof RU;

export const PROTO_ITEMS: Readonly<Record<ProtoLang, Readonly<Record<ProtoItemKey, ProtoItem>>>> = {
  ru: RU,
  en: EN,
};

/** The queue of five (UX spec §4): the storage card is «2 из 5». */
export const QUEUE_ORDER: readonly ProtoItemKey[] = ['billing', 'storage', 'access', 'legal', 'release'];
