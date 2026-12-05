export function scriptHashOf(code: string): string;
export function assertSelfContained(kind: 'script' | 'style', text: string): void;
export function inlineFonts(css: string, readFont: (file: string) => Buffer): string;
export function pageOf(input: { indexHtml: string; script: string; css: string }): {
  html: string;
  scriptHash: string;
};
