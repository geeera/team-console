import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const workspaceRoot = join(import.meta.dirname, '../../..');

/** `html-minifier-terser` as html-webpack-plugin itself loads it. */
function loadAsThePluginDoes(): { minify(html: string, options: object): Promise<string> } {
  const fromBuilder = createRequire(
    join(workspaceRoot, 'node_modules/@storybook/builder-webpack5/package.json'),
  );
  return createRequire(fromBuilder.resolve('html-webpack-plugin'))('html-minifier-terser');
}

// docs/dependency-notes.md: the real package has no version without its high advisories.
describe('html-minifier-terser under html-webpack-plugin', () => {
  it('is the local pass-through: the HTML comes back as it was, whatever the options ask for', async () => {
    const html = '<!DOCTYPE html>\n<p class="a">  Two   words <!-- kept --></p>\n';
    const { minify } = loadAsThePluginDoes();
    await expect(minify(html, { collapseWhitespace: true, removeComments: true })).resolves.toBe(html);
  });
});
