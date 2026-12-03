import {
  DESIGN_IMAGE_MAX_BYTES,
  type DesignBoardDecisionDto,
  type DesignBoardFrameDto,
  type DesignBoardRoundDto,
  type DesignBoardScreenDto,
  type DesignDevice,
  type DesignInteractiveDto,
  type DesignLinkedPrDto,
  type DesignStamp,
  type DesignTheme,
} from '@shared/contracts';
import type { ContentsEntry } from '../artifacts/common';
import { decisionFilesOf } from '../artifacts/decisions';
import { withoutInvisibles } from '@shared/plain-text';
import { APPROVED_LABEL, AWAITING_APPROVAL_LABEL, DESIGN_LABELS, designFolderOf } from '../artifacts/designs';
import type { IssueRecord } from '../github-records';
import { roundNumberOf, roundOfPath, type DesignDocRead } from './design-doc-read';
import {
  DESIGN_ROOT,
  captionOf,
  deviceOf,
  encodedPath,
  fileNameOf,
  imageTypeOf,
  isHtmlFile,
  pagesUrlOf,
  type ScreenEntry,
  type TreeEntry,
} from './design-files';

/**
 * The design board's pure parts (#780 S4, UX spec §7 G0–G4): which features there are, their rounds and screens with
 * device, theme and state, the stamp, and the decisions with the features they mention. The Worker reads the tree,
 * the issues and the blobs, and hands them here.
 */

export interface BoardFeatureSource {
  readonly issue: number;
  readonly title: string;
  /** `null` when only a folder names the feature. */
  readonly state: 'open' | 'closed' | null;
  readonly labels: readonly string[];
  readonly awaitingApproval: boolean;
}

/**
 * The board's features: every design-labelled issue (deduplicated) and every `docs/design/N-slug` folder no labelled
 * issue owns, awaiting approval first, then newest (highest number) first.
 */
export function boardFeaturesOf(
  issues: readonly IssueRecord[],
  designEntries: readonly TreeEntry[],
): BoardFeatureSource[] {
  const features = new Map<number, BoardFeatureSource>();
  for (const issue of issues) {
    const isDesign = issue.labels.some((label) => (DESIGN_LABELS as readonly string[]).includes(label));
    if (issue.isPullRequest || !isDesign || features.has(issue.number)) {
      continue;
    }
    features.set(issue.number, {
      issue: issue.number,
      title: withoutInvisibles(issue.title),
      state: issue.state,
      labels: issue.labels,
      awaitingApproval: issue.state === 'open' && issue.labels.includes(AWAITING_APPROVAL_LABEL),
    });
  }
  for (const entry of designEntries) {
    if (!entry.path.startsWith(DESIGN_ROOT)) {
      continue;
    }
    const segments = entry.path.slice(DESIGN_ROOT.length).split('/');
    // Folders only, and never below a generator source.
    for (const segment of segments.slice(0, -1)) {
      if (segment === 'src') {
        break;
      }
      const folder = designFolderOf(segment);
      if (folder !== null && !features.has(folder.issue)) {
        features.set(folder.issue, {
          issue: folder.issue,
          title: withoutInvisibles(folder.title),
          state: null,
          labels: [],
          awaitingApproval: false,
        });
      }
    }
  }
  return [...features.values()].sort(
    (a, b) => Number(b.awaitingApproval) - Number(a.awaitingApproval) || b.issue - a.issue,
  );
}

/**
 * One stamp per frame (UX spec §0 Q5): «Ждёт утверждения» while open and labelled so; «Влито» once closed with a
 * merged linked pull request, or closed with the approval label where pull requests are not known (GitHub Issues,
 * `prs` `null`); «Утверждено» for the approval label otherwise.
 */
export function designStampOf(
  feature: BoardFeatureSource,
  prs: readonly DesignLinkedPrDto[] | null,
): DesignStamp | null {
  if (feature.awaitingApproval) {
    return 'awaiting';
  }
  const approved = feature.labels.includes(APPROVED_LABEL);
  if (feature.state === 'closed') {
    const merged = prs === null ? approved : prs.some((pr) => pr.state === 'merged');
    if (merged) {
      return 'merged';
    }
  }
  return approved ? 'approved' : null;
}

const WIDTH_TOKEN = /^\d{3,4}$/;
const PHONE_MAX_WIDTH = 480;
const MAC_MIN_WIDTH = 1024;
const SCREEN_MIN_WIDTH = 240;

function tokensOf(file: string): string[] {
  const stem = file.includes('.') ? file.slice(0, file.lastIndexOf('.')) : file;
  return stem.split(/[-_.]+/).filter((token) => token !== '');
}

function isWidth(token: string): boolean {
  return WIDTH_TOKEN.test(token) && Number(token) >= SCREEN_MIN_WIDTH;
}

/** G1 fallback: `phone-`/`mac-`, else a width in the name (`-375-` → phone, `-1440-` → mac). */
export function inferredDeviceOf(file: string): DesignDevice | null {
  const named = deviceOf(file);
  if (named !== null) {
    return named;
  }
  for (const token of tokensOf(file)) {
    if (isWidth(token)) {
      const width = Number(token);
      if (width <= PHONE_MAX_WIDTH) {
        return 'phone';
      }
      if (width >= MAC_MIN_WIDTH) {
        return 'mac';
      }
    }
  }
  return null;
}

/** G1 fallback: a `dark` or `light` word in the name. */
export function inferredThemeOf(file: string): DesignTheme | null {
  const tokens = tokensOf(file).map((token) => token.toLowerCase());
  if (tokens.includes('dark')) {
    return 'dark';
  }
  return tokens.includes('light') ? 'light' : null;
}

/**
 * G1 fallback for the state column: the name without its device prefix, numbers, width and theme words
 * (`phone-01-375-loaded-dark.png` → `loaded`); a name with nothing left keeps its caption.
 */
export function inferredStateOf(file: string): string {
  const tokens = tokensOf(file);
  const rest = tokens.filter((token, index) => {
    const lower = token.toLowerCase();
    if (index === 0 && (lower === 'phone' || lower === 'mac')) {
      return false;
    }
    return !/^\d+$/.test(token) && lower !== 'dark' && lower !== 'light';
  });
  return rest.length === 0 ? captionOf(file) : rest.join('-').toLowerCase();
}

export function boardScreenOf(entry: TreeEntry, meta: ScreenEntry | undefined): DesignBoardScreenDto | null {
  const file = fileNameOf(entry.path);
  const type = imageTypeOf(file);
  if (type === null) {
    return null;
  }
  return {
    path: entry.path,
    file,
    caption: meta?.title ?? captionOf(file),
    type,
    device: meta?.device ?? inferredDeviceOf(file),
    theme: meta?.theme ?? inferredThemeOf(file),
    state: meta?.state ?? inferredStateOf(file),
    variant: meta?.variant ?? null,
    picked: meta?.picked ?? false,
    size: entry.size,
    tooLarge: entry.size > DESIGN_IMAGE_MAX_BYTES,
  };
}

/** The `screens.json` of one round: the first one inside that round (the unnamed round: outside every round). */
export function roundScreensJsonOf(
  files: readonly TreeEntry[],
  issue: number,
  round: string | null,
  maxBytes: number,
): TreeEntry | null {
  return (
    files.find(
      (file) =>
        fileNameOf(file.path) === 'screens.json' &&
        file.size <= maxBytes &&
        roundOfPath(file.path, issue) === round,
    ) ?? null
  );
}

/** The rounds that hold a file of the feature, oldest first (the unnamed round, then `v1`, `v2`, …). */
export function roundIdsOf(files: readonly TreeEntry[], issue: number): (string | null)[] {
  const rounds = new Set(files.map((file) => roundOfPath(file.path, issue)));
  return [...rounds].sort((a, b) => roundNumberOf(a) - roundNumberOf(b));
}

function framesOf(doc: DesignDocRead | undefined): readonly DesignBoardFrameDto[] | null {
  if (doc?.kind !== 'valid') {
    return null;
  }
  return doc.document.frames.map((frame) => ({
    id: frame.id,
    name: withoutInvisibles(frame.name),
    state: withoutInvisibles(frame.state),
    device: frame.device,
    themes: frame.themes ?? ['light', 'dark'],
    variant: frame.variant === undefined ? null : withoutInvisibles(frame.variant),
  }));
}

export interface BoardRoundsInput {
  readonly issue: number;
  /** The feature's files (capped at `DESIGN_FILE_LIMIT`). */
  readonly files: readonly TreeEntry[];
  /** Rounds with a `design.json` (from the uncapped files), whether or not it was read. */
  readonly liveRounds: ReadonlySet<string>;
  /** `screens.json` entries per round that was read; the key is the round id, `''` for the unnamed round. */
  readonly screenEntries: ReadonlyMap<string, ReadonlyMap<string, ScreenEntry>>;
  /** The live documents that were read, by round. */
  readonly docs: ReadonlyMap<string, DesignDocRead>;
}

export function roundKeyOf(round: string | null): string {
  return round ?? '';
}

/** The feature's rounds with their screens; a round that holds only a `design.json` is listed too. */
export function boardRoundsOf(input: BoardRoundsInput): DesignBoardRoundDto[] {
  const ids = new Set(roundIdsOf(input.files, input.issue));
  for (const round of input.liveRounds) {
    ids.add(round);
  }
  return [...ids]
    .sort((a, b) => roundNumberOf(a) - roundNumberOf(b))
    .map((round): DesignBoardRoundDto => {
      const entries = input.screenEntries.get(roundKeyOf(round));
      const screens = input.files
        .filter((file) => roundOfPath(file.path, input.issue) === round)
        .flatMap((file) => {
          const screen = boardScreenOf(file, entries?.get(fileNameOf(file.path)));
          return screen === null ? [] : [screen];
        });
      const doc = round === null ? undefined : input.docs.get(round);
      const pickedScreen = screens.find((screen) => screen.picked && screen.variant !== null);
      const docPicked = doc?.kind === 'valid' ? (doc.document.picked ?? null) : null;
      return {
        id: round,
        picked: (docPicked === null ? null : withoutInvisibles(docPicked)) ?? pickedScreen?.variant ?? null,
        live: round !== null && input.liveRounds.has(round),
        frames: framesOf(doc),
        docInvalid: doc?.kind === 'invalid' ? doc.reason : null,
        screens,
      };
    });
}

/** The first HTML file of the feature, as the manifest names it. */
export function boardInteractiveOf(
  files: readonly TreeEntry[],
  repo: { readonly owner: string; readonly name: string },
): DesignInteractiveDto | null {
  const html = files.find((file) => isHtmlFile(fileNameOf(file.path)));
  return html === undefined ? null : { path: html.path, url: pagesUrlOf(repo, html.path) };
}

const MENTION = /(?:^|[^0-9A-Za-z_&])#([1-9][0-9]{0,8})(?![0-9])/g;

/** Every `#N` a text mentions (G3), as GitHub links them: not inside a word, not an HTML entity like `&#39;`. */
export function issueMentionsOf(text: string): ReadonlySet<number> {
  const mentions = new Set<number>();
  for (const match of text.matchAll(MENTION)) {
    mentions.add(Number(match[1]));
  }
  return mentions;
}

/**
 * The decision files of `dir` from a tree listing (the same files the artifacts' Contents listing gives: `.md`
 * directly in the folder, no README), newest record first.
 */
export function decisionTreeFilesOf(
  entries: readonly TreeEntry[],
  dir: string,
  blobBase: string,
): ContentsEntry[] {
  const prefix = `${dir.replace(/\/+$/, '')}/`;
  return decisionFilesOf(
    entries
      .filter((entry) => entry.path.startsWith(prefix) && !entry.path.slice(prefix.length).includes('/'))
      .map((entry) => ({
        name: fileNameOf(entry.path),
        path: entry.path,
        kind: 'file' as const,
        htmlUrl: `${blobBase}${encodedPath(entry.path)}`,
      })),
  );
}

export interface DecisionRead {
  readonly title: string | null;
  readonly mentions: ReadonlySet<number>;
}

/** The board's decisions: `reads` holds what was read by path; mentions are kept to the board's features only. */
export function boardDecisionsOf(
  files: readonly ContentsEntry[],
  reads: ReadonlyMap<string, DecisionRead>,
  features: ReadonlySet<number>,
): DesignBoardDecisionDto[] {
  return files.map((file) => {
    const ref = file.name.replace(/\.md$/i, '');
    const read = reads.get(file.path);
    return {
      ref,
      title: withoutInvisibles(read?.title ?? ref),
      url: file.htmlUrl ?? '',
      mentions: [...(read?.mentions ?? [])].filter((issue) => features.has(issue)).sort((a, b) => a - b),
    };
  });
}
