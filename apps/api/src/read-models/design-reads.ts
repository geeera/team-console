import {
  DESIGN_BOARD_DECISION_READS,
  DESIGN_BOARD_DOC_FEATURES,
  DESIGN_BOARD_PR_HEADS,
  DESIGN_DOC_MAX_BYTES,
  DESIGN_IMAGE_MAX_BYTES,
  type DesignBoardDecisionDto,
  type DesignBoardDto,
  type DesignBoardFeatureDto,
  type DesignBoardPartial,
  type DesignImageType,
  type DesignLinkedPrDto,
  type DesignManifestDto,
  type DesignRefKind,
} from '@shared/contracts';
import { withoutInvisibles } from '@shared/plain-text';
import type { Logger } from '@worker/core';
import { ItemEventsRepo, type ProjectRow } from '@worker/db';
import { GitHubError, githubPath, readCacheKey, type RepoName } from '@worker/github';
import {
  DEFAULT_DECISIONS_DIR,
  DESIGN_ROOT,
  ProjectConfigError,
  SCREENS_JSON_MAX_BYTES,
  blobBaseUrlOf,
  boardDecisionsOf,
  boardFeaturesOf,
  boardInteractiveOf,
  boardRoundsOf,
  decisionTreeFilesOf,
  designDocReadOf,
  designFilesOf,
  designManifestOf,
  designStampOf,
  docTooLarge,
  firstHeadingOf,
  imageTypeOfBytes,
  isGitHubTree,
  issueMentionsOf,
  issuesBaseUrlOf,
  linkingPullRequestOf,
  liveDocEntriesOf,
  manifestDocOf,
  matchedDesignFilesOf,
  roundIdsOf,
  roundKeyOf,
  roundScreensJsonOf,
  screenCaptionsOf,
  screenEntriesOf,
  screensJsonOf,
  tooLargeDocRead,
  treeListingOf,
  type BoardFeatureSource,
  type DecisionRead,
  type DesignDocRead,
  type LiveDocEntry,
  type PullRequestRecord,
  type ScreenEntry,
  type TreeEntry,
  type TreeListing,
} from '@worker/read-models';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import type { ProjectReads } from './project-reads';

/** A commit's tree never changes, but the cache is memory: 600 s keeps a busy list cheap without pinning it forever. */
const TREE_TTL_SECONDS = 600;
/** A blob never changes under its object name; what it parses to is cached as long as a tree. */
const BLOB_TTL_SECONDS = 600;
/** Issue-backed reads follow the team's runs: 60 s, the Artifacts list's own key and TTL. */
const ISSUE_TTL_SECONDS = 60;

/**
 * GitHub subrequests one board read may spend (the Worker's 50, less a margin for what the budget does not count). A
 * read the budget stops is a `GitHubError`, so it degrades like a failed read: the feature falls back to file names
 * and `partial` says so. What was read is cached by object name, so the next load goes on from there.
 */
export const DESIGN_BOARD_GITHUB_BUDGET = 44;

const RAW_MEDIA_TYPE = 'application/vnd.github.raw+json';

/** A decision record far over this is not one anybody reads; its file name stands in. */
const DECISION_MAX_BYTES = 256 * 1024;

interface DesignRef {
  readonly sha: string;
  readonly kind: DesignRefKind;
  readonly pullRequestUrl: string | null;
}

/**
 * What one commit holds for one issue: the manifest (without the ref kind, the pull request and the document, which
 * are the caller's), the blob sha of each file, which the DTO does not carry, and the newest round's `design.json`.
 */
interface DiscoveredDesign {
  readonly manifest: Omit<DesignManifestDto, 'ref' | 'pullRequestUrl' | 'doc' | 'docInvalid'>;
  readonly blobs: Readonly<Record<string, string>>;
  readonly liveDoc: LiveDocEntry | null;
}

export type DesignFileResult =
  | {
      readonly kind: 'bytes';
      readonly bytes: Uint8Array;
      readonly type: DesignImageType;
      readonly file: string;
    }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'too-large' }
  | { readonly kind: 'type-mismatch' };

interface FeatureListing {
  readonly listing: TreeListing;
  readonly sha: string;
  readonly kind: DesignRefKind;
}

/**
 * The design viewer's reads (#277, spec §R) and the design board (#780 S4): which commit a design issue's files live
 * at, the manifest at that commit with its live document, one file's bytes, and every feature at once — all with the
 * project's read-only installation token, so private repositories work and the token never reaches the client.
 *
 * Subrequests, cold isolate and empty cache (a cached installation token saves the first two):
 *   manifest = lookup 1 + mint 1 + open pulls 1 + (repository 1 + branch 1 when no pull request links the issue)
 *              + tree 1 + screens.json ≤ 1 + design.json ≤ 1                           → ≤ 8
 *   file     = the manifest's reads when not cached (the sha must be one the Worker picks) + blob 1 → ≤ 9
 *   board    = lookup 1 + mint 1 + open pulls 1 + repository 1 + branch 1 + tree 1 + design labels 3 + project.yml ≤ 2
 *              + PR head trees ≤ DESIGN_BOARD_PR_HEADS + screens.json/design.json of ≤ DESIGN_BOARD_DOC_FEATURES
 *              features + ADR bodies ≤ DESIGN_BOARD_DECISION_READS, all under DESIGN_BOARD_GITHUB_BUDGET, in that
 *              order of priority (one D1 query for the linked pull requests on a console-tracker project).
 */
export class DesignReads {
  constructor(
    private readonly github: ApiGitHub,
    private readonly env: ApiEnv,
    private readonly project: ProjectRow,
    private readonly repo: RepoName,
    private readonly reads: ProjectReads,
    private readonly db: D1Database,
    private readonly logger: Logger,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** The manifest at the issue's current commit: the linking open pull request's head, else the default branch. */
  async manifest(issue: number): Promise<DesignManifestDto> {
    const ref = await this.refOf(issue);
    const discovered = await this.discover(issue, ref.sha);
    const live = discovered.liveDoc;
    // A document GitHub would not hand over costs the document only, as a screens.json costs its captions.
    const doc = live === null ? null : await this.optionalRead(() => this.liveDocOf(issue, live), new Set());
    return {
      ...discovered.manifest,
      ref: ref.kind,
      pullRequestUrl: ref.pullRequestUrl,
      ...manifestDocOf(doc),
    };
  }

  /**
   * One screen's bytes. The sha must be one the Worker itself picks for the issue right now — the manifest's, or the
   * default branch head the board reads a feature at — never one the client made up or one that stopped being the
   * design's, so the route never reads a tree the discovery would not. The path must be a screen of that commit's
   * files, not marked too large, and the bytes must announce the type the name claims.
   */
  async file(issue: number, sha: string, path: string): Promise<DesignFileResult> {
    const ref = await this.refOf(issue);
    if (ref.sha !== sha && (await this.reads.defaultBranchHeadSha()) !== sha) {
      return { kind: 'not-found' };
    }
    const { manifest, blobs } = await this.discover(issue, sha);
    const screen = manifest.screens.find((candidate) => candidate.path === path);
    const blob = blobs[path];
    if (screen === undefined || blob === undefined) {
      return { kind: 'not-found' };
    }
    if (screen.tooLarge) {
      return { kind: 'too-large' };
    }
    const client = await this.reads.connect();
    const read = await client.getBytes(githubPath`/repos/${this.repo}/git/blobs/${blob}`, {
      accept: RAW_MEDIA_TYPE,
      maxBytes: DESIGN_IMAGE_MAX_BYTES,
    });
    if (read.kind === 'too-large') {
      return { kind: 'too-large' };
    }
    if (imageTypeOfBytes(read.bytes) !== screen.type) {
      return { kind: 'type-mismatch' };
    }
    return { kind: 'bytes', bytes: read.bytes, type: screen.type, file: screen.file };
  }

  /**
   * The whole board (#780 S4, UX spec §7 G0–G4) from one tree read at the default branch, plus the heads of the open
   * design pull requests of the features awaiting approval. Reads beyond the caps or the budget fall back (file
   * names, the default branch, a decision's file name) and are named in `partial`; the board itself never fails for
   * them. Not cached as a whole: its parts are, by commit and object name, so a partial board fills in on reload.
   */
  async board(): Promise<DesignBoardDto> {
    const sha = await this.reads.defaultBranchHeadSha();
    const [listing, pulls, labelled] = await Promise.all([
      this.tree(sha),
      this.reads.openPullRequests(),
      this.cached('artifacts-designs', ISSUE_TTL_SECONDS, () => this.reads.designIssues()),
    ]);
    const partial = new Set<DesignBoardPartial>();
    if (listing.truncated) {
      partial.add('tree');
    }
    if (labelled.truncated) {
      partial.add('design-issues');
    }
    const designEntries = listing.entries.filter((entry) => entry.path.startsWith(DESIGN_ROOT));
    const features = boardFeaturesOf(labelled.issues, designEntries);

    const listings = await this.featureListingsOf(features, pulls, { listing, sha }, partial);
    const linkedPrs = await this.linkedPrsOf(features);
    const built = await Promise.all(
      features.map((feature, index) =>
        this.boardFeatureOf(feature, {
          at: listings.get(feature.issue) ?? { listing, sha, kind: 'default-branch' },
          designPr: linkingPullRequestOf(pulls, feature.issue, this.repo.fullName),
          prs: linkedPrs === null ? null : (linkedPrs.get(feature.issue) ?? []),
          readDocs: index < DESIGN_BOARD_DOC_FEATURES,
          partial,
        }),
      ),
    );
    const decisions = await this.boardDecisions(
      listing,
      sha,
      new Set(features.map((feature) => feature.issue)),
      partial,
    );
    const mentionedBy = new Map<number, string[]>();
    for (const decision of decisions) {
      for (const issue of decision.mentions) {
        mentionedBy.set(issue, [...(mentionedBy.get(issue) ?? []), decision.ref]);
      }
    }
    return {
      sha,
      loadedAt: new Date(this.now()).toISOString(),
      features: built.map((feature) => ({ ...feature, decisions: mentionedBy.get(feature.issue) ?? [] })),
      decisions,
      partial: [...partial],
    };
  }

  /**
   * The tree each feature is read at: the default branch, except a feature awaiting approval whose open design pull
   * request links it, read at that head (at most `DESIGN_BOARD_PR_HEADS`, newest-numbered first). A head past the cap
   * or one GitHub refuses stays on the default branch, and `pr-heads` says so.
   */
  private async featureListingsOf(
    features: readonly BoardFeatureSource[],
    pulls: readonly PullRequestRecord[],
    base: { readonly listing: TreeListing; readonly sha: string },
    partial: Set<DesignBoardPartial>,
  ): Promise<Map<number, FeatureListing>> {
    const heads = features.flatMap((feature) => {
      const head = feature.awaitingApproval
        ? linkingPullRequestOf(pulls, feature.issue, this.repo.fullName)?.headSha
        : null;
      return head === null || head === undefined || head === base.sha ? [] : [{ issue: feature.issue, head }];
    });
    if (heads.length > DESIGN_BOARD_PR_HEADS) {
      partial.add('pr-heads');
    }
    const read = await Promise.all(
      heads
        .slice(0, DESIGN_BOARD_PR_HEADS)
        .map(async ({ issue, head }): Promise<[number, FeatureListing] | null> => {
          try {
            return [issue, { listing: await this.tree(head), sha: head, kind: 'pull-request' }];
          } catch (error: unknown) {
            if (!(error instanceof GitHubError)) {
              throw error;
            }
            partial.add('pr-heads');
            return null;
          }
        }),
    );
    const listings = new Map<number, FeatureListing>();
    for (const entry of read) {
      if (entry !== null) {
        listings.set(entry[0], entry[1]);
        if (entry[1].listing.truncated) {
          partial.add('tree');
        }
      }
    }
    return listings;
  }

  /** G4: the pull requests linked to each feature's item, on a console-tracker project only (`null` elsewhere). */
  private async linkedPrsOf(
    features: readonly BoardFeatureSource[],
  ): Promise<ReadonlyMap<number, DesignLinkedPrDto[]> | null> {
    if (this.project.tracker === 'github') {
      return null;
    }
    const rows = await new ItemEventsRepo(this.db).linkedPullRequestsOf(
      this.project.slug,
      features.map((feature) => feature.issue),
    );
    const byItem = new Map<number, DesignLinkedPrDto[]>();
    for (const row of rows) {
      const list = byItem.get(row.item) ?? [];
      if (!list.some((pr) => pr.number === row.number)) {
        list.push({ number: row.number, state: row.state });
      }
      byItem.set(row.item, list);
    }
    return byItem;
  }

  private async boardFeatureOf(
    feature: BoardFeatureSource,
    context: {
      readonly at: FeatureListing;
      readonly designPr: PullRequestRecord | null;
      readonly prs: readonly DesignLinkedPrDto[] | null;
      readonly readDocs: boolean;
      readonly partial: Set<DesignBoardPartial>;
    },
  ): Promise<Omit<DesignBoardFeatureDto, 'decisions'>> {
    const { at, partial } = context;
    const files = designFilesOf(at.listing, feature.issue);
    if (files.partial) {
      partial.add('feature-files');
    }
    const liveDocs = liveDocEntriesOf(matchedDesignFilesOf(at.listing, feature.issue), feature.issue);
    const screenFiles = roundIdsOf(files.files, feature.issue).flatMap((round) => {
      const entry = roundScreensJsonOf(files.files, feature.issue, round, SCREENS_JSON_MAX_BYTES);
      return entry === null ? [] : [{ round, entry }];
    });
    const screenEntries = new Map<string, ReadonlyMap<string, ScreenEntry>>();
    const docs = new Map<string, DesignDocRead>();
    if (context.readDocs) {
      await Promise.all([
        ...screenFiles.map(async ({ round, entry }) => {
          const entries = await this.optionalRead(() => this.screenEntriesAt(entry), partial);
          if (entries !== null) {
            screenEntries.set(roundKeyOf(round), entries);
          }
        }),
        ...liveDocs.map(async (doc) => {
          const read = await this.optionalRead(() => this.liveDocOf(feature.issue, doc), partial);
          if (read !== null) {
            docs.set(doc.round, read);
          }
        }),
      ]);
    } else if (screenFiles.length > 0 || liveDocs.length > 0) {
      partial.add('screens');
    }
    const designPrNumber = context.designPr?.number;
    return {
      issue: feature.issue,
      title: withoutInvisibles(feature.title),
      state: feature.state,
      stamp: designStampOf(feature, context.prs),
      sha: at.sha,
      ref: at.kind,
      links: {
        issueUrl: `${issuesBaseUrlOf(this.repo)}${feature.issue}`,
        designPr:
          context.designPr === null || designPrNumber === undefined
            ? null
            : { number: designPrNumber, url: context.designPr.htmlUrl },
        prs: context.prs,
      },
      rounds: boardRoundsOf({
        issue: feature.issue,
        files: files.files,
        liveRounds: new Set(liveDocs.map((doc) => doc.round)),
        screenEntries,
        docs,
      }),
      interactive: boardInteractiveOf(files.files, this.repo),
    };
  }

  /**
   * G3: the decisions of project.yml's `decisions_dir`, listed from the same default-branch tree, each read for its
   * heading and `#N` mentions (at most `DESIGN_BOARD_DECISION_READS`, newest first). An unusable `decisions_dir` or
   * project.yml costs the decisions only.
   */
  private async boardDecisions(
    listing: TreeListing,
    sha: string,
    features: ReadonlySet<number>,
    partial: Set<DesignBoardPartial>,
  ): Promise<DesignBoardDecisionDto[]> {
    let dir: string | null;
    try {
      const config = await this.reads.config();
      dir = config.decisionsDir === undefined ? DEFAULT_DECISIONS_DIR : config.decisionsDir;
    } catch (error: unknown) {
      if (!(error instanceof ProjectConfigError || error instanceof GitHubError)) {
        throw error;
      }
      dir = null;
    }
    if (dir === null) {
      partial.add('decisions');
      return [];
    }
    const files = decisionTreeFilesOf(listing.entries, dir, blobBaseUrlOf(this.repo, sha));
    const blobs = new Map(listing.entries.map((entry) => [entry.path, entry]));
    if (files.length > DESIGN_BOARD_DECISION_READS) {
      partial.add('decisions');
    }
    const reads = new Map<string, DecisionRead>();
    await Promise.all(
      files.slice(0, DESIGN_BOARD_DECISION_READS).map(async (file) => {
        const entry = blobs.get(file.path);
        const read =
          entry === undefined
            ? null
            : await this.optionalRead(() => this.decisionAt(entry), partial, 'decisions');
        if (read !== null) {
          reads.set(file.path, read);
        }
      }),
    );
    return boardDecisionsOf(files, reads, features);
  }

  /** A read that may fail (GitHub refused it, or the budget stopped it): `null`, and `partial` names what is missing. */
  private async optionalRead<T>(
    read: () => Promise<T | null>,
    partial: Set<DesignBoardPartial>,
    missing: DesignBoardPartial = 'screens',
  ): Promise<T | null> {
    try {
      const value = await read();
      if (value === null) {
        partial.add(missing);
      }
      return value;
    } catch (error: unknown) {
      if (!(error instanceof GitHubError)) {
        throw error;
      }
      partial.add(missing);
      this.logger.warn('design read skipped', { slug: this.project.slug, problem: error.problem.type });
      return null;
    }
  }

  private async refOf(issue: number): Promise<DesignRef> {
    const pulls = await this.reads.openPullRequests();
    const linking = linkingPullRequestOf(pulls, issue, this.repo.fullName);
    if (linking?.headSha !== null && linking?.headSha !== undefined) {
      return { sha: linking.headSha, kind: 'pull-request', pullRequestUrl: linking.htmlUrl };
    }
    return { sha: await this.reads.defaultBranchHeadSha(), kind: 'default-branch', pullRequestUrl: null };
  }

  /** Keyed by issue and commit: a client holding a manifest's sha gets the same set the manifest listed. */
  private discover(issue: number, sha: string): Promise<DiscoveredDesign> {
    return this.cached(`design-${issue}-${sha}`, TREE_TTL_SECONDS, async () => {
      const listing = await this.tree(sha);
      const files = designFilesOf(listing, issue);
      const captions = await this.captionsOf(files.files);
      const {
        ref: _ref,
        pullRequestUrl: _pullRequestUrl,
        doc: _doc,
        docInvalid: _docInvalid,
        ...manifest
      } = designManifestOf({
        issue,
        sha,
        ref: 'pull-request',
        pullRequestUrl: null,
        files,
        truncated: listing.truncated,
        captions,
        repo: this.repo,
      });
      const blobs: Record<string, string> = {};
      for (const file of files.files) {
        blobs[file.path] = file.sha;
      }
      // The newest round with a document, from every file of the issue (the 40-file cap is for screens).
      const liveDoc = liveDocEntriesOf(matchedDesignFilesOf(listing, issue), issue).at(-1) ?? null;
      return { manifest, blobs: blobs as Readonly<Record<string, string>>, liveDoc };
    });
  }

  private tree(sha: string): Promise<TreeListing> {
    return this.cached(`tree-${sha}`, TREE_TTL_SECONDS, async () => {
      const client = await this.reads.connect();
      const answer = await client.getJson(
        githubPath`/repos/${this.repo}/git/trees/${sha}?recursive=${1}`,
        isGitHubTree,
      );
      return treeListingOf(answer);
    });
  }

  /** A blob's text, at most `maxBytes` (checked on the stream too); `null` when it is longer. */
  private async blobText(entry: TreeEntry, maxBytes: number): Promise<string | null> {
    const client = await this.reads.connect();
    const read = await client.getBytes(githubPath`/repos/${this.repo}/git/blobs/${entry.sha}`, {
      accept: RAW_MEDIA_TYPE,
      maxBytes,
    });
    return read.kind === 'bytes' ? new TextDecoder().decode(read.bytes) : null;
  }

  /**
   * A round's live document, checked (`designDocReadOf`): over the size cap by the tree's word it is refused before
   * a byte is read, and the stream is capped again. Cached by object name, a refusal included; a failed read is not.
   */
  private liveDocOf(issue: number, doc: LiveDocEntry): Promise<DesignDocRead> {
    const tooLarge = tooLargeDocRead(doc);
    if (tooLarge !== null) {
      return Promise.resolve(tooLarge);
    }
    return this.cached(`design-doc-${issue}-${doc.round}-${doc.entry.sha}`, BLOB_TTL_SECONDS, async () => {
      const text = await this.blobText(doc.entry, DESIGN_DOC_MAX_BYTES);
      return text === null ? docTooLarge(doc) : designDocReadOf(text, issue, doc);
    });
  }

  private screenEntriesAt(entry: TreeEntry): Promise<ReadonlyMap<string, ScreenEntry> | null> {
    return this.cached(`screens-${entry.sha}`, BLOB_TTL_SECONDS, async () => {
      const text = await this.blobText(entry, SCREENS_JSON_MAX_BYTES);
      return text === null ? null : screenEntriesOf(text);
    });
  }

  private decisionAt(entry: TreeEntry): Promise<DecisionRead | null> {
    if (entry.size > DECISION_MAX_BYTES) {
      return Promise.resolve(null);
    }
    return this.cached(`decision-${entry.sha}`, BLOB_TTL_SECONDS, async () => {
      const text = await this.blobText(entry, DECISION_MAX_BYTES);
      return text === null ? null : { title: firstHeadingOf(text), mentions: issueMentionsOf(text) };
    });
  }

  /** `screens.json` beside the screens; one that cannot be read costs its captions only, never the manifest. */
  private async captionsOf(files: readonly TreeEntry[]): Promise<ReadonlyMap<string, string>> {
    const entry = screensJsonOf(files);
    if (entry === null) {
      return new Map();
    }
    try {
      const text = await this.blobText(entry, entry.size);
      return text === null ? new Map() : screenCaptionsOf(text);
    } catch (error: unknown) {
      if (error instanceof GitHubError) {
        return new Map();
      }
      throw error;
    }
  }

  private cached<T>(type: string, ttlSeconds: number, fill: () => Promise<T>): Promise<T> {
    const key = readCacheKey({
      environment: this.env.ENVIRONMENT,
      slug: this.project.slug,
      epoch: this.project.cache_epoch,
      type,
    });
    return this.github.readCache.getOrFill(key, ttlSeconds, fill);
  }
}
