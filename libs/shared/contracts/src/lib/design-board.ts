/**
 * The design board (#780 S4, UX spec §7 G0–G4): every design feature of a project in one read, for the canvas in
 * «Артефакты». Built by the api Worker from one Git tree read at the default branch (plus the heads of the open design
 * pull requests of the features awaiting approval), so the canvas never asks once per feature. Titles, captions,
 * states and variants are repository or GitHub text: render them as plain text only.
 */

import type { DesignDocReason } from './design-check';
import type { DesignFrameDevice, DesignTheme } from './design-doc';
import type { DesignDevice, DesignImageType, DesignInteractiveDto, DesignRefKind } from './designs';

/** `screens.json` and `design.json` are read for at most this many features per answer; the rest fall back. */
export const DESIGN_BOARD_DOC_FEATURES = 20;

/** The open pull request heads read per answer (features awaiting approval, newest first); the rest show `dev`. */
export const DESIGN_BOARD_PR_HEADS = 5;

/** ADR bodies read per answer for their `#N` mentions; the rest keep their file name and mention nothing. */
export const DESIGN_BOARD_DECISION_READS = 20;

/**
 * Why the board is not whole:
 * - `tree`: GitHub truncated a tree listing (over 100,000 entries);
 * - `feature-files`: a feature has more files than `DESIGN_FILE_LIMIT`;
 * - `design-issues`: a design label had more issues than one page;
 * - `pr-heads`: a feature awaiting approval is shown at the default branch (cap or read failure);
 * - `screens`: a `screens.json` or `design.json` was not read (cap, budget or failure): names stand in;
 * - `decisions`: some decisions were not read (cap, budget, failure or an invalid `decisions_dir`).
 */
export const DESIGN_BOARD_PARTIALS = [
  'tree',
  'feature-files',
  'design-issues',
  'pr-heads',
  'screens',
  'decisions',
] as const;
export type DesignBoardPartial = (typeof DESIGN_BOARD_PARTIALS)[number];

/** One stamp per frame: «Ждёт утверждения», «Утверждено», «Влито»; `null` for none. */
export const DESIGN_STAMPS = ['awaiting', 'approved', 'merged'] as const;
export type DesignStamp = (typeof DESIGN_STAMPS)[number];

export const DESIGN_LINKED_PR_STATES = ['open', 'merged', 'closed'] as const;
export type DesignLinkedPrState = (typeof DESIGN_LINKED_PR_STATES)[number];

export interface DesignBoardScreenDto {
  /** Repository path at the feature's `sha`; the image is `designFileUrlOf(slug, issue, sha, path)`. */
  readonly path: string;
  readonly file: string;
  /** From `screens.json` when it names the file, else from the file name. */
  readonly caption: string;
  readonly type: DesignImageType;
  /** From `screens.json`'s `device`, else inferred from the name (`phone-`/`mac-`, a width ≤ 480 or ≥ 1024). */
  readonly device: DesignDevice | null;
  /** From `screens.json`'s `theme`, else a `-dark`/`-light` word in the name. */
  readonly theme: DesignTheme | null;
  /** The state column: `screens.json`'s `state`, else the name without its device, number, width and theme. */
  readonly state: string;
  /** The direction of a directions round (`screens.json`'s `variant`). */
  readonly variant: string | null;
  /** `screens.json` marks the entry `"picked": true` (G2). */
  readonly picked: boolean;
  readonly size: number;
  readonly tooLarge: boolean;
}

/** A frame of a live document, without its node tree (the manifest carries the whole document). */
export interface DesignBoardFrameDto {
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly device: DesignFrameDevice;
  readonly themes: readonly DesignTheme[];
  readonly variant: string | null;
}

export interface DesignBoardRoundDto {
  /** `v1`, `v2`, … from the folder; `null` for the screens directly in the feature's folder (older designs). */
  readonly id: string | null;
  /** The chosen variant: the document's `picked`, else the `variant` of a `"picked": true` screens.json entry. */
  readonly picked: string | null;
  /** A `design.json` exists in this round. */
  readonly live: boolean;
  /** The live document's frames when it was read and is valid; `null` otherwise (not live, not read or invalid). */
  readonly frames: readonly DesignBoardFrameDto[] | null;
  /** Why the live document was refused; `null` when it is valid, absent or not read. */
  readonly docInvalid: DesignDocReason | null;
  readonly screens: readonly DesignBoardScreenDto[];
}

export interface DesignLinkedPrDto {
  readonly number: number;
  /** `null` when the console holds no mirror row for it yet. */
  readonly state: DesignLinkedPrState | null;
}

export interface DesignBoardLinksDto {
  readonly issueUrl: string;
  /** The open pull request that links the issue (`linkingPullRequestOf`), when there is one. */
  readonly designPr: { readonly number: number; readonly url: string } | null;
  /** Pull requests `pr-linked` to the feature's item on a console-tracker project (G4); `null` on GitHub Issues. */
  readonly prs: readonly DesignLinkedPrDto[] | null;
}

export interface DesignBoardFeatureDto {
  readonly issue: number;
  /** The issue's title, else the folder's slug in words. */
  readonly title: string;
  /** `null` when only a folder names the feature. */
  readonly state: 'open' | 'closed' | null;
  readonly stamp: DesignStamp | null;
  /** The commit the files were read at; the file route takes it back. */
  readonly sha: string;
  readonly ref: DesignRefKind;
  readonly links: DesignBoardLinksDto;
  /** Oldest first: the unnamed round, then `v1`, `v2`, … by number. */
  readonly rounds: readonly DesignBoardRoundDto[];
  readonly interactive: DesignInteractiveDto | null;
  /** `ref`s of the decisions whose text mentions `#issue`. */
  readonly decisions: readonly string[];
}

export interface DesignBoardDecisionDto {
  /** The file name without `.md` (`0010-console-orchestration`). */
  readonly ref: string;
  /** The first `#` heading, else `ref`. */
  readonly title: string;
  /** The file's github.com page at the default branch. */
  readonly url: string;
  /** Board features the text mentions as `#N`, ascending; `[]` when it was not read. */
  readonly mentions: readonly number[];
}

export interface DesignBoardDto {
  /** The default branch commit the board was read at. */
  readonly sha: string;
  readonly loadedAt: string;
  /** Awaiting approval first, then newest issue first. */
  readonly features: readonly DesignBoardFeatureDto[];
  /** Newest record first. */
  readonly decisions: readonly DesignBoardDecisionDto[];
  readonly partial: readonly DesignBoardPartial[];
}

/** `GET /api/v1/projects/:slug/designs/board`. */
export function designBoardUrlOf(slug: string): string {
  return `/api/v1/projects/${encodeURIComponent(slug)}/designs/board`;
}
