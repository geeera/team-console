#!/usr/bin/env node
// Root `postinstall` (#1452). nx 23 calls `minimatch.makeRe`, which the minimatch 11 our security override pins for it
// no longer has, so this puts that one function back. Why and when to delete it: docs/dependency-notes.md.
// No dependencies: it runs inside `npm ci`, in the Dockerfile too.
import { appendFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// minimatch 11 builds no RegExp at all (it matches with its own engine). nx only calls `.test(string)` on the result,
// so that is all the stand-in offers.
const PATCH = `
exports.minimatch.makeRe = (pattern, options = {}) => {
  const matcher = new exports.Minimatch(pattern, options);
  return { test: (path) => matcher.match(path) };
};
`;

const root = resolve(process.argv[2] ?? fileURLToPath(new URL('../..', import.meta.url)));
const nxManifest = join(root, 'node_modules/nx/package.json');

// A tree without dev dependencies has no nx and nothing to repair.
if (existsSync(nxManifest)) {
  const require = createRequire(nxManifest);
  const entry = require.resolve('minimatch');
  const exported = require(entry);
  if (typeof exported.minimatch?.makeRe !== 'function') {
    if (typeof exported.Minimatch !== 'function') {
      throw new Error(`${entry} exports no Minimatch: the nx compat patch no longer fits this version`);
    }
    appendFileSync(entry, PATCH);
  }
}
