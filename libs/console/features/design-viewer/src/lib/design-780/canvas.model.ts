// #780 prototype: the board read model's shape as the UX spec proposes it (§7, `GET …/designs/board`), trimmed to
// what the prototype draws. Not a contract: the production slice puts the real one in `@shared/contracts`.

export type Lang = 'ru' | 'en';
export type Words = Readonly<Record<Lang, string>>;
export type Device = 'mac' | 'phone';
export type Theme = 'light' | 'dark';
export type Stamp = 'awaiting' | 'approved' | 'merged';

export interface BoardScreen {
  readonly file: string;
  /** A downsized copy served by Storybook (`docs/design/780-artifacts-canvas/src/build-board.mjs`). */
  readonly src: string;
  readonly w: number;
  readonly h: number;
  readonly device: Device;
  readonly theme: Theme;
  readonly state: string;
  readonly stateLabel: Words;
  readonly caption: string | null;
  /** A round of directions (`2-night`), else `null`. */
  readonly variant: string | null;
  /** A frame of a live design document (#780 «Живые блоки»): drawn by the renderer, not from `src`. */
  readonly live?: { readonly issue: number; readonly frameId: string };
}

export interface BoardRound {
  readonly id: string;
  readonly label: Words | null;
  /** The variant the owner picked in this round (G2), else `null`. */
  readonly picked: string | null;
  readonly path: string;
  readonly screens: readonly BoardScreen[];
}

export interface BoardFeature {
  readonly issue: number;
  readonly title: Words;
  readonly stamp: Stamp | null;
  readonly links: { readonly designPr?: number; readonly prs?: readonly number[] };
  readonly decisions: readonly string[];
  readonly interactive: boolean;
  /** Newest first; the first is the one shown, the rest wait in the stack. */
  readonly rounds: readonly BoardRound[];
}

export interface BoardDecision {
  readonly ref: string;
  readonly title: Words;
  readonly date: string;
}

export interface BoardData {
  readonly features: readonly BoardFeature[];
  readonly decisions: readonly BoardDecision[];
}
