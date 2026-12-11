import { HttpClient, HttpResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { ItemsApi, type TrackerFailure, type TrackerFailureKind } from '@console/entities/item';
import { httpFailureOf, type HttpFailureTable } from '@console/shared/api';
import {
  ANSWER_LOOKUP_MAX_MS,
  ANSWER_TEXT_MAX_LENGTH,
  type AnswerCommand,
  type AnswerLookupRequest,
  type AnswerRequest,
  type AnswerResponse,
  type DecisionBinding,
  type OwnerCategory,
} from '@shared/contracts';
import { isAnswerCommand, isOwnerCategory, NEEDS_REASON } from '@shared/owner-grammar';
import { firstValueFrom } from 'rxjs';

export function answerUrl(slug: string, number: number): string {
  return `/api/v1/projects/${encodeURIComponent(slug)}/issues/${number}/answer`;
}

/** The item re-read before a late repeat (#120). */
export function answerLookupUrl(slug: string, number: number): string {
  return `${answerUrl(slug, number)}/lookup`;
}

/** Why an answer was not recorded, as the card explains it. Each maps to `answer.error.<kind>` copy. */
export type AnswerFailureKind =
  | 'not-connected'
  | 'owner-mismatch'
  | 'app-not-installed'
  | 'issue-closed'
  | 'in-progress'
  | 'not-waiting'
  | 'not-allowed'
  | 'needs-reason'
  | 'rate-limited'
  | 'session-expired'
  | 'offline'
  | 'forbidden'
  | 'unknown'
  // #1323, option cards: never the error block. The card shows «Вопрос изменился» / «уже ответили», or asks for the
  // confirmation the server wanted.
  | 'question-changed'
  | 'already-answered'
  | 'confirmation-required';

/**
 * What the card offers next: the same request again, a fresh list, Settings (the GitHub connection) or the project's
 * setup page (the console app's installation, #366).
 */
export type AnswerRecovery = 'retry' | 'refresh' | 'settings' | 'project-setup' | 'none';

export interface AnswerFailure {
  readonly kind: AnswerFailureKind;
  readonly recovery: AnswerRecovery;
  /** `Retry-After` in seconds, when the server sent one. */
  readonly retryAfter: number | null;
  /** #1323: what an option card's refusal said beyond its kind, read with type guards; absent on any other failure. */
  readonly refusal?: DecisionRefusal;
}

/**
 * The extension members of an option card's refusal (#1323), checked: when and where an `already-answered` answer was
 * recorded, the categories an `answer-confirmation-required` named. Untrusted: `url` is used only on github.com.
 */
export interface DecisionRefusal {
  readonly decidedAt: string | null;
  readonly url: string | null;
  readonly categories: readonly OwnerCategory[];
}

export type AnswerResult =
  | { readonly ok: true; readonly response: AnswerResponse }
  | { readonly ok: false; readonly failure: AnswerFailure };

/** The item re-read: the answer already written (`null`: none, the item still waits for it), or why not read. */
export type LookupResult =
  | { readonly ok: true; readonly answer: AnswerResponse | null }
  | { readonly ok: false; readonly failure: AnswerFailure };

/** #1323: an option card's refusals, the same slugs in both tracker modes. */
const BY_DECISION_PROBLEM: Readonly<Record<string, AnswerFailureKind>> = {
  'question-changed': 'question-changed',
  'already-answered': 'already-answered',
  'answer-confirmation-required': 'confirmation-required',
  // The choices name no live question or option: the card is not the item's any more.
  'answer-choices-invalid': 'not-allowed',
};

const BY_PROBLEM: Readonly<Record<string, AnswerFailureKind>> = {
  ...BY_DECISION_PROBLEM,
  'github-owner-not-connected': 'not-connected',
  'github-owner-mismatch': 'owner-mismatch',
  'github-app-not-installed': 'app-not-installed',
  'issue-closed': 'issue-closed',
  'answer-in-progress': 'in-progress',
  'answer-not-waiting': 'not-waiting',
  'answer-not-allowed': 'not-allowed',
  'answer-needs-reason': 'needs-reason',
  'github-rate-limit': 'rate-limited',
};

const DECISION_KINDS: ReadonlySet<AnswerFailureKind> = new Set<AnswerFailureKind>([
  'question-changed',
  'already-answered',
  'confirmation-required',
]);

/** The checked extensions of an option card's refusal. */
function decisionRefusalOf(extensions: Readonly<Record<string, unknown>>): DecisionRefusal {
  const decidedAt = extensions['decidedAt'];
  const url = extensions['url'];
  const categories = extensions['categories'];
  return {
    decidedAt: typeof decidedAt === 'string' && !Number.isNaN(Date.parse(decidedAt)) ? decidedAt : null,
    url: typeof url === 'string' && url.startsWith('https://github.com/') ? url : null,
    categories: Array.isArray(categories) ? categories.filter(isOwnerCategory) : [],
  };
}

/** A failure of `kind`, with the refusal's details when it is one of an option card's. */
function failureOf(
  kind: AnswerFailureKind,
  retryAfter: number | null,
  extensions: Readonly<Record<string, unknown>> | undefined,
): AnswerFailure {
  const failure: AnswerFailure = { kind, recovery: RECOVERY[kind], retryAfter };
  return DECISION_KINDS.has(kind) ? { ...failure, refusal: decisionRefusalOf(extensions ?? {}) } : failure;
}

/**
 * A console-tracker decision's failure in the card's words. The problem slugs are read once, by `trackerFailureOf`
 * of `@console/entities/item` (#457): this maps only its kinds, so the two can never disagree about a slug.
 */
const BY_TRACKER_KIND: Readonly<Record<TrackerFailureKind, AnswerFailureKind>> = {
  conflict: 'not-waiting',
  gone: 'not-waiting',
  invalid: 'needs-reason',
  // A decision never moves a task into a sprint; read as any other refusal.
  frozen: 'unknown',
  forbidden: 'forbidden',
  network: 'offline',
  timeout: 'offline',
  'in-flight': 'in-progress',
  // A decision never reuses a key for another body; read as any other refusal.
  'key-reused': 'unknown',
  'not-found': 'issue-closed',
  'session-expired': 'session-expired',
  unknown: 'unknown',
};

export function decisionFailureOf(failure: TrackerFailure): AnswerFailure {
  // #1323: the option card's refusals are told apart by slug; `trackerFailureOf` reads them as `invalid`/`unknown`.
  const slug = failure.problem?.slug ?? null;
  const optionKind =
    slug !== null && Object.hasOwn(BY_DECISION_PROBLEM, slug) ? BY_DECISION_PROBLEM[slug] : undefined;
  return failureOf(
    optionKind ?? BY_TRACKER_KIND[failure.kind],
    failure.retryAfter,
    failure.problem?.extensions,
  );
}

const RECOVERY: Readonly<Record<AnswerFailureKind, AnswerRecovery>> = {
  'not-connected': 'settings',
  'owner-mismatch': 'settings',
  'app-not-installed': 'project-setup',
  'issue-closed': 'refresh',
  'in-progress': 'retry',
  'not-waiting': 'refresh',
  'not-allowed': 'refresh',
  'needs-reason': 'none',
  'rate-limited': 'retry',
  // Only a new login helps; the app root shows its sign-in instead of the card (#367).
  'session-expired': 'none',
  offline: 'retry',
  // Not the owner: nothing changed, and a repeat would not change that.
  forbidden: 'none',
  unknown: 'retry',
  'question-changed': 'refresh',
  'already-answered': 'refresh',
  'confirmation-required': 'none',
};

// The answer request sets no timeout of its own: an rxjs timeout reads as any other unexpected error.
const ANSWER_FAILURES: HttpFailureTable<AnswerFailureKind> = {
  unexpected: 'unknown',
  sessionExpired: 'session-expired',
  offline: 'offline',
  bySlug: BY_PROBLEM,
  otherwise: 'unknown',
};

/**
 * The failure behind an error of the answer request. Branches on the problem `type` slug only (never on `title`
 * or `detail`); an expired Access session is `session-expired`, a network failure `offline`, anything unknown
 * `unknown`. A repeat of either of the last two is safe: the endpoint replays an answer it already wrote within
 * 60 s instead of posting it again.
 */
export function answerFailureOf(error: unknown): AnswerFailure {
  const { kind, problem } = httpFailureOf(error, ANSWER_FAILURES);
  // The shared Retry-After reading (#1254): delta or HTTP-date, capped at an hour, and "retry now" counts as none.
  return failureOf(kind, problem?.retryAfterSeconds ?? null, problem?.extensions);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAnswerResponse(value: unknown): value is AnswerResponse {
  return (
    isRecord(value) &&
    typeof value['commentId'] === 'number' &&
    typeof value['url'] === 'string' &&
    typeof value['section'] === 'string' &&
    isAnswerCommand(value['command']) &&
    typeof value['replayed'] === 'boolean'
  );
}

/**
 * The request body for a tapped answer. The owner's words are the label of the button they tapped (in their
 * language), so a repeat of the same tap is byte-identical and the endpoint can replay it; the reason goes into
 * `text`. Nothing is concatenated into a command line here — the Worker composes the comment.
 */
export function answerRequestOf(
  command: AnswerCommand,
  ownerSaid: string,
  reason = '',
  decision?: DecisionBinding,
  // #1323: 'push' when the push button «Как рекомендовано» opened the confirmation.
  via: NonNullable<AnswerRequest['via']> = 'web',
): AnswerRequest {
  const text = reason.trim();
  if (NEEDS_REASON.has(command) && text === '') {
    throw new Error(`${command} needs a reason`);
  }
  if (text.length > ANSWER_TEXT_MAX_LENGTH || ownerSaid.length > ANSWER_TEXT_MAX_LENGTH) {
    throw new Error(`answer text is longer than ${ANSWER_TEXT_MAX_LENGTH} characters`);
  }
  const request: AnswerRequest = text === '' ? { command, ownerSaid } : { command, text, ownerSaid };
  // #1323: an answer on an option card is bound to the revision the owner saw, and an approve names every choice.
  return decision === undefined ? request : { ...request, decision, via };
}

/** What a decision answers: the item's section and the open console ask it names (`null`: none is open). */
export interface DecisionTarget {
  readonly slug: string;
  readonly number: number;
  readonly section: AnswerResponse['section'];
  readonly askId: number | null;
}

/** `POST /api/v1/projects/:slug/issues/:number/answer` (#10). Never throws: every outcome is an `AnswerResult`. */
@Injectable({ providedIn: 'root' })
export class AnswerClient {
  private readonly http = inject(HttpClient);
  private readonly items = inject(ItemsApi);

  async submit(slug: string, number: number, request: AnswerRequest): Promise<AnswerResult> {
    let response: HttpResponse<unknown>;
    try {
      response = await firstValueFrom(
        this.http.post<unknown>(answerUrl(slug, number), request, { observe: 'response' }),
      );
    } catch (error: unknown) {
      return { ok: false, failure: answerFailureOf(error) };
    }
    const body = response.body;
    if (!isAnswerResponse(body)) {
      // A 2xx we cannot read may still be a written comment; a retry is answered from the replay window.
      return { ok: false, failure: answerFailureOf(null) };
    }
    const replayed = body.replayed || response.headers.get('Idempotent-Replayed') === 'true';
    return { ok: true, response: { ...body, replayed } };
  }

  /**
   * A decision on a console-tracker item (#435): `{command, text, askId, via: 'web'}` with the caller's
   * `Idempotency-Key`, which a repeat sends again so the decision is recorded once (24 h on the server). The answer
   * reads like a GitHub answer to the card (`commentId` is the decision's id, no GitHub `url`).
   */
  async decide(
    target: DecisionTarget,
    request: AnswerRequest,
    idempotencyKey: string,
  ): Promise<AnswerResult> {
    const decision = request.decision;
    // #1323: the tracker's decision has `text` alone for the owner's words, so an option card's approve carries them
    // there (the record's `ownerSaid`); a reject's reason stays its text.
    const text = decision?.choices === undefined ? (request.text ?? '') : request.ownerSaid;
    const result = await this.items.decide(
      target.slug,
      target.number,
      {
        command: request.command,
        text,
        askId: target.askId,
        reversesCommentId: null,
        via: request.via ?? 'web',
        ...(decision === undefined ? {} : { decision }),
      },
      idempotencyKey,
    );
    if (!result.ok) {
      return { ok: false, failure: decisionFailureOf(result.failure) };
    }
    return {
      ok: true,
      response: {
        commentId: result.value.id,
        url: '',
        section: target.section,
        command: request.command,
        replayed: result.replayed,
      },
    };
  }

  /**
   * `POST …/answer/lookup` (#120): re-reads the item before an answer first sent more than the replay window ago is
   * repeated. `answer` is the comment already written with exactly this request (`replayed: true`), `null` when the
   * item still waits for it. An item that no longer takes it fails as the answer would (`issue-closed`, `not-*`).
   */
  async lookup(
    slug: string,
    number: number,
    request: AnswerRequest,
    sentAgoMs: number,
  ): Promise<LookupResult> {
    const body: AnswerLookupRequest = {
      ...request,
      sentAgoMs: Math.min(Math.max(0, Math.round(sentAgoMs)), ANSWER_LOOKUP_MAX_MS),
    };
    let response: unknown;
    try {
      response = await firstValueFrom(this.http.post<unknown>(answerLookupUrl(slug, number), body));
    } catch (error: unknown) {
      return { ok: false, failure: answerFailureOf(error) };
    }
    if (!isRecord(response) || !(response['answer'] === null || isAnswerResponse(response['answer']))) {
      return { ok: false, failure: answerFailureOf(null) };
    }
    const answer = response['answer'];
    return { ok: true, answer: answer === null ? null : { ...answer, replayed: true } };
  }
}
