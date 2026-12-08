import type { PushLanguage } from '@worker/push';

/** The notifications the hooks Worker sends besides "your answer is needed" (that one is `questionNotification`). */
export type LinkPushKind = 'pm-reply' | 'team-paused' | 'release-ready' | 'deploy-failed' | 'access-lost';

/** The values a line of copy may interpolate; each kind uses its own subset. */
export interface CopyInput {
  readonly project: string;
  readonly number?: number;
  readonly title?: string;
  readonly environment?: string;
  readonly repo?: string;
}

interface Line {
  readonly title: (input: CopyInput) => string;
  readonly body: (input: CopyInput) => string;
}

const itemLine = (input: CopyInput): string => `#${String(input.number ?? '')} ${input.title ?? ''}`.trim();

/**
 * Push copy per language. The Worker has no i18n runtime, so every language lives in this table (architect
 * note on #12); polite «вы» as decided for #11/#36 on 2026-10-01. `@worker/push` cleans and truncates every text.
 */
export const PUSH_COPY: Readonly<Record<PushLanguage, Readonly<Record<LinkPushKind, Line>>>> = {
  ru: {
    'pm-reply': { title: (i) => `${i.project} · PM ответил`, body: itemLine },
    'team-paused': {
      title: (i) => `${i.project} · команда на паузе`,
      body: () => 'Откройте доску, чтобы продолжить.',
    },
    'release-ready': { title: (i) => `${i.project} · релиз готов к go/no-go`, body: itemLine },
    'deploy-failed': {
      title: (i) => `${i.project} · деплой упал: ${i.environment ?? ''}`,
      body: () => 'Откройте доску.',
    },
    'access-lost': {
      title: (i) => `${i.project} · консоль потеряла доступ к ${i.repo ?? ''}`,
      body: () => 'Установите приложение на репозиторий снова.',
    },
  },
  en: {
    'pm-reply': { title: (i) => `${i.project} · PM replied`, body: itemLine },
    'team-paused': {
      title: (i) => `${i.project} · the team is paused`,
      body: () => 'Open the board to resume.',
    },
    'release-ready': { title: (i) => `${i.project} · release ready for go/no-go`, body: itemLine },
    'deploy-failed': {
      title: (i) => `${i.project} · deploy failed: ${i.environment ?? ''}`,
      body: () => 'Open the board.',
    },
    'access-lost': {
      title: (i) => `${i.project} · the console lost access to ${i.repo ?? ''}`,
      body: () => 'Install the app on the repository again.',
    },
  },
  uk: {
    'pm-reply': { title: (i) => `${i.project} · PM відповів`, body: itemLine },
    'team-paused': {
      title: (i) => `${i.project} · команду призупинено`,
      body: () => 'Відкрийте дошку, щоб продовжити.',
    },
    'release-ready': { title: (i) => `${i.project} · реліз готовий до go/no-go`, body: itemLine },
    'deploy-failed': {
      title: (i) => `${i.project} · деплой не вдався: ${i.environment ?? ''}`,
      body: () => 'Відкрийте дошку.',
    },
    'access-lost': {
      title: (i) => `${i.project} · консоль втратила доступ до ${i.repo ?? ''}`,
      body: () => 'Встановіть застосунок на репозиторій знову.',
    },
  },
  de: {
    'pm-reply': { title: (i) => `${i.project} · PM hat geantwortet`, body: itemLine },
    'team-paused': {
      title: (i) => `${i.project} · Team pausiert`,
      body: () => 'Öffnen Sie das Board, um fortzufahren.',
    },
    'release-ready': { title: (i) => `${i.project} · Release bereit für Go/No-go`, body: itemLine },
    'deploy-failed': {
      title: (i) => `${i.project} · Deployment fehlgeschlagen: ${i.environment ?? ''}`,
      body: () => 'Öffnen Sie das Board.',
    },
    'access-lost': {
      title: (i) => `${i.project} · Die Konsole hat den Zugriff auf ${i.repo ?? ''} verloren`,
      body: () => 'Installieren Sie die App erneut im Repository.',
    },
  },
  es: {
    'pm-reply': { title: (i) => `${i.project} · el PM respondió`, body: itemLine },
    'team-paused': {
      title: (i) => `${i.project} · equipo en pausa`,
      body: () => 'Abra el tablero para continuar.',
    },
    'release-ready': { title: (i) => `${i.project} · lanzamiento listo para go/no-go`, body: itemLine },
    'deploy-failed': {
      title: (i) => `${i.project} · falló el despliegue: ${i.environment ?? ''}`,
      body: () => 'Abra el tablero.',
    },
    'access-lost': {
      title: (i) => `${i.project} · la consola perdió el acceso a ${i.repo ?? ''}`,
      body: () => 'Vuelva a instalar la app en el repositorio.',
    },
  },
  pl: {
    'pm-reply': { title: (i) => `${i.project} · odpowiedź od PM`, body: itemLine },
    'team-paused': {
      title: (i) => `${i.project} · zespół wstrzymany`,
      body: () => 'Otwórz tablicę, aby wznowić.',
    },
    'release-ready': { title: (i) => `${i.project} · wydanie gotowe do go/no-go`, body: itemLine },
    'deploy-failed': {
      title: (i) => `${i.project} · wdrożenie nie powiodło się: ${i.environment ?? ''}`,
      body: () => 'Otwórz tablicę.',
    },
    'access-lost': {
      title: (i) => `${i.project} · konsola utraciła dostęp do ${i.repo ?? ''}`,
      body: () => 'Zainstaluj aplikację w repozytorium ponownie.',
    },
  },
  'pt-BR': {
    'pm-reply': { title: (i) => `${i.project} · resposta do PM`, body: itemLine },
    'team-paused': {
      title: (i) => `${i.project} · equipe pausada`,
      body: () => 'Abra o quadro para retomar.',
    },
    'release-ready': { title: (i) => `${i.project} · lançamento pronto para go/no-go`, body: itemLine },
    'deploy-failed': {
      title: (i) => `${i.project} · falha no deploy: ${i.environment ?? ''}`,
      body: () => 'Abra o quadro.',
    },
    'access-lost': {
      title: (i) => `${i.project} · o console perdeu o acesso a ${i.repo ?? ''}`,
      body: () => 'Instale o aplicativo no repositório novamente.',
    },
  },
};
