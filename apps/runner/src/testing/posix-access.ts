import { stat } from 'node:fs/promises';
import { dirname, relative, sep } from 'node:path';

/**
 * Whether another local user could open `path` for reading, judged by POSIX mode bits from `root` down (#1104): every
 * directory on the way needs its execute bit and the file its read bit, each for the class the user falls in (owner,
 * group, other). Specs only: it lets a spec on the runner's own uid say what `_tcjob` (another uid, in the job group)
 * could reach without a second user on the CI host. ACLs are not modelled; the runner's install refuses foreign ones.
 */
export interface LocalUser {
  readonly uid: number;
  readonly gids: readonly number[];
}

function allows(mode: number, owner: number, group: number, who: LocalUser, bit: 4 | 1): boolean {
  if (who.uid === owner) {
    return (mode & (bit << 6)) !== 0;
  }
  if (who.gids.includes(group)) {
    return (mode & (bit << 3)) !== 0;
  }
  return (mode & bit) !== 0;
}

export async function canRead(root: string, path: string, who: LocalUser): Promise<boolean> {
  const rel = relative(root, path);
  if (rel.startsWith('..')) {
    throw new Error(`${path} is not under ${root}`);
  }
  const dirs: string[] = [];
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    dirs.unshift(dir);
    if (dir === root || !dir.startsWith(`${root}${sep}`)) {
      break;
    }
  }
  for (const dir of dirs) {
    const info = await stat(dir);
    if (!allows(info.mode, info.uid, info.gid, who, 1)) {
      return false;
    }
  }
  const file = await stat(path);
  return allows(file.mode, file.uid, file.gid, who, 4);
}
