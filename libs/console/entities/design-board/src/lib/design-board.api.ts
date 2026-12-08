import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { httpFailureCauseOf } from '@console/shared/api';
import { designBoardUrlOf, designManifestUrlOf, isCommitSha, type DesignBoardDto } from '@shared/contracts';
import { firstValueFrom, timeout } from 'rxjs';
import { designBoardOf } from './design-board.model';

/**
 * Why a read gave nothing to draw, worded by the `artifacts.error.*` blocks (spec C7): GitHub asks to wait, the app
 * is not installed on the repository, the device is offline, or anything else (a malformed body included).
 */
export type DesignBoardFailure = 'rate-limited' | 'not-installed' | 'offline' | 'unavailable';

export type DesignBoardRead<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: DesignBoardFailure };

/**
 * A feature's live document as the manifest carries it: the newest round's `design.json`, already passed by the
 * Worker's `checkDesignDoc`. The canvas never inspects it: the sandboxed renderer checks it again before drawing.
 */
export interface DesignLiveDoc {
  readonly round: string;
  readonly document: unknown;
  /** The commit the manifest read the round at: a revision is made against it (#1171). */
  readonly sha: string;
}

/** A read with no answer in this long fails as `unavailable`, so the canvas never waits forever. */
export const DESIGN_BOARD_CALL_TIMEOUT_MS = 20_000;

/**
 * Reads the classification rather than a failure table: the rate-limit check comes first and holds under any
 * status, so a 429 stays `rate-limited` whatever slug it carries. An expired session is `unavailable`: the app root
 * shows the sign-in for it, and the canvas must not claim the device is offline meanwhile.
 */
export function designBoardFailureOf(error: unknown): DesignBoardFailure {
  const failure = httpFailureCauseOf(error);
  if (failure.cause !== 'offline' && failure.cause !== 'answered') {
    return 'unavailable';
  }
  const { problem } = failure;
  if (problem.slug === 'github-rate-limit' || problem.status === 429) {
    return 'rate-limited';
  }
  if (problem.slug === 'github-app-not-installed') {
    return 'not-installed';
  }
  return failure.cause === 'offline' ? 'offline' : 'unavailable';
}

function liveDocOf(body: unknown): DesignLiveDoc | null {
  if (typeof body !== 'object' || body === null || !('doc' in body) || !('sha' in body)) return null;
  const { doc, sha } = body;
  if (typeof doc !== 'object' || doc === null || !('round' in doc) || !('document' in doc)) return null;
  return typeof doc.round === 'string' && isCommitSha(sha)
    ? { round: doc.round, document: doc.document, sha }
    : null;
}

/**
 * The design board reads (#780 S4): `GET …/designs/board`, every feature in one read, and a feature's live document
 * from its manifest (`GET …/designs/:issue`). Never throws; an answer is used only once it has the read model's shape.
 */
@Injectable({ providedIn: 'root' })
export class DesignBoardApi {
  private readonly http = inject(HttpClient);

  async board(slug: string): Promise<DesignBoardRead<DesignBoardDto>> {
    try {
      const board = designBoardOf(
        await firstValueFrom(
          this.http.get<unknown>(designBoardUrlOf(slug)).pipe(timeout(DESIGN_BOARD_CALL_TIMEOUT_MS)),
        ),
      );
      return board === null ? { ok: false, failure: 'unavailable' } : { ok: true, value: board };
    } catch (error: unknown) {
      return { ok: false, failure: designBoardFailureOf(error) };
    }
  }

  /** `null` as the value: the feature has no valid live document at the moment (it moved, or was refused). */
  async liveDoc(slug: string, issue: number): Promise<DesignBoardRead<DesignLiveDoc | null>> {
    try {
      const body = await firstValueFrom(
        this.http.get<unknown>(designManifestUrlOf(slug, issue)).pipe(timeout(DESIGN_BOARD_CALL_TIMEOUT_MS)),
      );
      return { ok: true, value: liveDocOf(body) };
    } catch (error: unknown) {
      return { ok: false, failure: designBoardFailureOf(error) };
    }
  }
}
