import { createHash } from 'node:crypto';
import { assertSelfContained, inlineFonts, pageOf } from '../scripts/inline-page.mjs';
import { scriptHashOf } from '@shared/script-hash';

const indexHtml = `<!doctype html><html><head><title>t</title>
<link rel="stylesheet" href="styles-ABC.css"></head>
<body><tc-renderer-root></tc-renderer-root>
<link rel="modulepreload" href="chunk-1.js"><script src="main-XYZ.js" type="module"></script></body></html>`;

describe('the self-contained renderer page (#780 S3)', () => {
  it('inlines the script and the stylesheet, drops the preloads, and hashes the exact script text', () => {
    const script = 'console.log("rendered")';
    const page = pageOf({ indexHtml, script, css: 'body{color:red}' });

    expect(page.html).toContain(`<script type="module">${script}</script>`);
    expect(page.html).toContain('<style>body{color:red}</style>');
    expect(page.html).not.toMatch(/\b(src|href)=/);
    expect(page.scriptHash).toBe(`'sha256-${createHash('sha256').update(script).digest('base64')}'`);
    expect(scriptHashOf(script)).toBe(page.scriptHash);
  });

  it('keeps `$` sequences of the script as they are', () => {
    const script = 'const a="$&$1$$"';

    expect(pageOf({ indexHtml, script, css: '' }).html).toContain(script);
  });

  it('turns /fonts/ URLs into data: URIs', () => {
    const css = inlineFonts("@font-face{src:url('/fonts/a.woff2') format('woff2')}", () =>
      Buffer.from('font'),
    );

    expect(css).toBe(
      `@font-face{src:url(data:font/woff2;base64,${Buffer.from('font').toString('base64')}) format('woff2')}`,
    );
  });

  it.each([
    ['a script that closes its element', 'script', 'x="</script><img src=x>"'],
    ['a stylesheet that closes its element', 'style', 'a{}</style>'],
    ['a stylesheet that loads a file', 'style', "a{background:url('/x.png')}"],
    ['a stylesheet that imports another', 'style', '@import "x.css";'],
  ] as const)('refuses %s', (_case, kind, text) => {
    expect(() => assertSelfContained(kind, text)).toThrow();
  });

  it('refuses a page that would still reference a file', () => {
    const withExtra = indexHtml.replace('</head>', '<script src="extra.js"></script></head>');

    expect(() => pageOf({ indexHtml: withExtra, script: 'x', css: '' })).toThrow('still references a file');
  });
});
