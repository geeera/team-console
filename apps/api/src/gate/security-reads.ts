import type { ProjectRow } from '@worker/db';
import { ItemsRepo } from '@worker/db';
import { coded, linkedItemReasons, type SecurityReason } from '@worker/gate';
import { VcsError, type RepoRef, type VcsAdapter } from '@worker/vcs';
import { trackerProjectOf } from '../projects/lookup';
import { TEAM_CONFIG_IMPORT_MAX_BYTES, TEAM_CONFIG_IMPORT_PATH } from '../team-config/import-draft';
import { keyPrefixOf } from '../tracker/context';
import { labelsOf } from '../tracker/dto';
import { changedPathsOf } from './changed-files';

/** Linked items read in one page; more than this is judged fail-closed. */
const LINKED_ITEMS_PAGE = 100;

/** The items the console links to a pull request, and why SECURITY is required when that says too little. */
export interface LinkedItemReads {
  readonly keys: readonly string[];
  readonly labels: readonly string[];
  readonly reasons: readonly SecurityReason[];
}

export async function linkedItemsOf(
  db: D1Database,
  project: ProjectRow,
  number: number,
): Promise<LinkedItemReads> {
  const linked = await new ItemsRepo(db).list(
    project.slug,
    { state: 'all', pullRequest: number },
    0,
    LINKED_ITEMS_PAGE,
  );
  const prefix = keyPrefixOf(trackerProjectOf(project));
  return {
    keys: linked.items.map((item) => `${prefix}-${String(item.number)}`),
    labels: linked.items.flatMap((item) => labelsOf(item)),
    reasons: [
      ...linkedItemReasons(number, linked.items.length),
      ...(linked.next === null
        ? []
        : [
            coded(
              'links-too-many',
              `PR #${String(number)} is linked to more than ${String(LINKED_ITEMS_PAGE)} items: review required`,
            ),
          ]),
    ],
  };
}

/** What the provider says that decides whether SECURITY reviews, each read failing closed into a reason. */
export interface SecurityReads {
  readonly baseProjectYml: string;
  readonly paths: readonly string[];
  readonly unlistedFiles?: string;
  readonly unknownReasons: readonly SecurityReason[];
}

/** `project.yml` of the base branch and the changed files: 2 subrequests. */
export async function securityReadsOf(
  vcs: VcsAdapter,
  ref: RepoRef,
  target: { readonly number: number; readonly baseRef: string },
): Promise<SecurityReads> {
  const unknownReasons: SecurityReason[] = [];
  let baseProjectYml = '';
  try {
    // The base branch, never the head: a PR cannot drop its own `security_paths` by editing them.
    const file = await vcs.files.read(
      ref,
      TEAM_CONFIG_IMPORT_PATH,
      target.baseRef,
      TEAM_CONFIG_IMPORT_MAX_BYTES,
    );
    if (file === 'too-large' || (file !== 'not-found' && file.text === null)) {
      unknownReasons.push(
        coded(
          'security-paths-unreadable',
          `project.yml on the base branch ${target.baseRef} cannot be read (${file === 'too-large' ? 'too large' : 'not UTF-8'}): review required`,
        ),
      );
    } else if (file !== 'not-found') {
      baseProjectYml = file.text ?? '';
    }
  } catch (error: unknown) {
    if (!(error instanceof VcsError)) {
      throw error;
    }
    unknownReasons.push(
      coded(
        'security-paths-unreadable',
        `security_paths could not be read from project.yml on the base branch ${target.baseRef} (${error.kind}): review required`,
      ),
    );
  }
  const files = await changedPathsOf(vcs, ref, target.number);
  unknownReasons.push(...files.reasons);
  return {
    baseProjectYml,
    paths: files.paths,
    ...(files.unlistedFiles === undefined ? {} : { unlistedFiles: files.unlistedFiles }),
    unknownReasons,
  };
}
