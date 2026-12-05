import type { ArtifactDto } from '@shared/contracts';
import type { IssueRecord } from '../github-records';
import { byRecentIssue, issueArtifactOf, type ContentsEntry } from './common';

/** The plugin's design stages (`reference/workflow.md`): an issue carrying any of them is a design artifact. */
export const DESIGN_LABELS = ['ux-spec', 'design:awaiting-approval', 'design:approved'] as const;

export const AWAITING_APPROVAL_LABEL: (typeof DESIGN_LABELS)[number] = 'design:awaiting-approval';
export const APPROVED_LABEL: (typeof DESIGN_LABELS)[number] = 'design:approved';

export const DESIGN_DIR = 'docs/design';

const DESIGN_FILE = /\.(html|md)$/i;

export interface DesignInput {
  /** Issues from the label reads; the same issue may arrive under several labels. */
  readonly issues: readonly IssueRecord[];
  /** Every entry under docs/design, from one Git tree read (#770): no sub-folder cap, so nothing by name is skipped. */
  readonly files: readonly ContentsEntry[];
  /** project.yml's `design.storybook_url`, already limited to github.com. */
  readonly storybookUrl: string | null;
  /** `https://github.com/owner/name/issues/` (`issuesBaseUrlOf`): links the rows built from a design folder alone. */
  readonly issuesBaseUrl: string;
}

/** A directory `N-slug` (no leading zero: `01-paper-desk` is not #1; at most 4 digits: `20240101-export` is a date). */
const DESIGN_SEGMENT = /^([1-9]\d{0,3})-(.+)$/;

/** `2024-roadmap` names a year, not an issue; a real issue in this range is still counted when it is labelled. */
function isYearLike(number: number): boolean {
  return number >= 1900 && number <= 2100;
}

/**
 * The issue a design folder name stands for (#771): `781-team-graph` → `{issue: 781, title: 'team graph'}`; `null`
 * for a name that is no issue's (`01-paper-desk`, `20240101-export`, `2024-roadmap`).
 */
export function designFolderOf(segment: string): { readonly issue: number; readonly title: string } | null {
  const match = DESIGN_SEGMENT.exec(segment);
  const issue = match === null ? NaN : Number(match[1]);
  return match === null || isYearLike(issue) ? null : { issue, title: (match[2] ?? '').replace(/-/g, ' ') };
}

/**
 * #771: an issue with a design folder but no design label still counts, from the tree that is already read (no
 * per-issue call), so it has no title or state: the folder's slug stands in and the row links to the issue.
 */
function folderDesignsOf(
  files: readonly ContentsEntry[],
  labelled: ReadonlySet<number>,
  issuesBaseUrl: string,
): ArtifactDto[] {
  const prefix = `${DESIGN_DIR}/`;
  const slugs = new Map<number, string>();
  for (const entry of files) {
    if (
      entry.kind !== 'file' ||
      !entry.path.startsWith(prefix) ||
      !DESIGN_FILE.test(entry.name) ||
      isGeneratorSource(entry.path, prefix)
    ) {
      continue;
    }
    // Directories only: the last segment is the file, so `directions/3-col-layout.html` names no issue.
    for (const segment of entry.path.slice(prefix.length).split('/').slice(0, -1)) {
      const folder = designFolderOf(segment);
      if (folder !== null && !labelled.has(folder.issue) && !slugs.has(folder.issue)) {
        slugs.set(folder.issue, folder.title);
      }
    }
  }
  return [...slugs.entries()]
    .sort(([a], [b]) => b - a)
    .map(([number, slug]): ArtifactDto => ({
      type: 'design',
      title: slug,
      url: `${issuesBaseUrl}${number}`,
      updatedAt: null,
      source: 'issue',
      state: null,
      number,
      awaitingApproval: false,
    }));
}

/**
 * `277-viewer/src/build.js` under docs/design is a generator source, not an artifact (same rule as `designFilesOf`
 * for one issue's files); `src` counts at any depth, not only directly under docs/design.
 */
function isGeneratorSource(path: string, prefix: string): boolean {
  return path.slice(prefix.length).split('/').includes('src');
}

export function designArtifactsOf(input: DesignInput): ArtifactDto[] {
  const seen = new Set<number>();
  const issues = input.issues
    .filter((issue) => {
      const isDesign = issue.labels.some((label) => (DESIGN_LABELS as readonly string[]).includes(label));
      if (!isDesign || seen.has(issue.number)) {
        return false;
      }
      seen.add(issue.number);
      return true;
    })
    .sort(byRecentIssue)
    .flatMap((issue): ArtifactDto[] => {
      const artifact = issueArtifactOf('design', issue);
      if (artifact === null) {
        return [];
      }
      // #277: the viewer opens by issue number; the row says when the plugin waits for the owner's approval.
      return [
        {
          ...artifact,
          number: issue.number,
          awaitingApproval: issue.state === 'open' && issue.labels.includes(AWAITING_APPROVAL_LABEL),
        },
      ];
    });

  const fromFolders = folderDesignsOf(input.files, seen, input.issuesBaseUrl);

  const prefix = `${DESIGN_DIR}/`;
  const files = input.files
    .filter(
      (entry) =>
        entry.kind === 'file' &&
        entry.htmlUrl !== null &&
        DESIGN_FILE.test(entry.name) &&
        !isGeneratorSource(entry.path, prefix),
    )
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((entry): ArtifactDto => ({
      type: 'design',
      title: entry.path.startsWith(prefix) ? entry.path.slice(prefix.length) : entry.path,
      url: entry.htmlUrl ?? '',
      updatedAt: null,
      source: 'file',
      state: null,
    }));

  const storybook: ArtifactDto[] =
    input.storybookUrl === null
      ? []
      : [
          {
            type: 'design',
            title: 'Storybook',
            url: input.storybookUrl,
            updatedAt: null,
            source: 'config',
            state: null,
          },
        ];
  return [...issues, ...fromFolders, ...files, ...storybook];
}
