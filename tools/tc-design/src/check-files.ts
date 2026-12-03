import { globSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DESIGN_DOC_MAX_BYTES, parseDesignDoc, type DesignDocProblem } from '@shared/contracts';

export type FileCheck =
  | { readonly file: string; readonly ok: true }
  | { readonly file: string; readonly ok: false; readonly problem: DesignDocProblem };

const GLOB = /[*?[{]/;

/** Expands each argument (a path, or a glob the shell did not expand) into files, sorted and without repeats. */
export function filesOf(patterns: readonly string[], cwd: string): { files: string[]; missing: string[] } {
  const files = new Set<string>();
  const missing: string[] = [];
  for (const pattern of patterns) {
    if (GLOB.test(pattern)) {
      for (const file of globSync(pattern, { cwd })) files.add(file);
    } else if (isFile(resolve(cwd, pattern))) {
      files.add(pattern);
    } else {
      missing.push(pattern);
    }
  }
  return { files: [...files].sort(), missing };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch (error) {
    if (isNodeError(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false;
    throw error;
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

/** One verdict per file; a file over the size limit is refused before it is read. */
export function checkFile(file: string, cwd: string): FileCheck {
  const path = resolve(cwd, file);
  const size = statSync(path).size;
  if (size > DESIGN_DOC_MAX_BYTES) {
    return {
      file,
      ok: false,
      problem: { code: 'too-large', path: '', detail: `${size} bytes, over ${DESIGN_DOC_MAX_BYTES}` },
    };
  }
  const result = parseDesignDoc(readFileSync(path, 'utf8'));
  return result.ok ? { file, ok: true } : { file, ok: false, problem: result.problem };
}
