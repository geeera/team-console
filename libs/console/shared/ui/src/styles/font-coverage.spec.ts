import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';

/**
 * #1649: what IBM Plex Sans draws itself, read from the woff2 files the console ships and the `unicode-range` of their
 * `@font-face` rules in base.css. A character renders in Plex only when a face's range claims it and that face's file
 * maps it to a glyph; anything else falls back to the next family of `--font-body` (the system face).
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../../../../../..');
const FONTS = join(ROOT, 'apps/console/public/fonts');
const BASE_CSS = readFileSync(join(HERE, 'base.css'), 'utf8');

// The WOFF2 known-table tags, in the order of the spec (§5.1); an index of 63 means the tag follows in four bytes.
const KNOWN_TAGS = [
  'cmap',
  'head',
  'hhea',
  'hmtx',
  'maxp',
  'name',
  'OS/2',
  'post',
  'cvt ',
  'fpgm',
  'glyf',
  'loca',
];

/** The code points a WOFF2 file maps to a glyph, from its `cmap` table (never transformed by WOFF2). */
function codePointsOf(file: string): Set<number> {
  const bytes = readFileSync(file);
  if (bytes.toString('latin1', 0, 4) !== 'wOF2') {
    throw new Error(`${file} is not WOFF2`);
  }
  const numTables = bytes.readUInt16BE(12);
  const compressedLength = bytes.readUInt32BE(20);
  let at = 48;
  const base128 = (): number => {
    let value = 0;
    for (let i = 0; i < 5; i += 1) {
      const byte = bytes[at++] ?? 0;
      value = value * 128 + (byte & 0x7f);
      if ((byte & 0x80) === 0) {
        return value;
      }
    }
    throw new Error(`${file}: a UIntBase128 longer than five bytes`);
  };
  const tables: { tag: string; length: number }[] = [];
  for (let i = 0; i < numTables; i += 1) {
    const flags = bytes[at++] ?? 0;
    const index = flags & 0x3f;
    const version = flags >> 6;
    let tag = KNOWN_TAGS[index] ?? `#${index}`;
    if (index === 63) {
      tag = bytes.toString('latin1', at, at + 4);
      at += 4;
    }
    const origLength = base128();
    // glyf and loca are transformed at version 0; every other table only at a version other than 0.
    const isTransformed = tag === 'glyf' || tag === 'loca' ? version === 0 : version !== 0;
    tables.push({ tag, length: isTransformed ? base128() : origLength });
  }
  const data = brotliDecompressSync(bytes.subarray(at, at + compressedLength));
  let offset = 0;
  let cmap: Buffer | undefined;
  for (const table of tables) {
    if (table.tag === 'cmap') {
      cmap = data.subarray(offset, offset + table.length);
    }
    offset += table.length;
  }
  if (cmap === undefined) {
    throw new Error(`${file} has no cmap`);
  }
  return cmapCodePoints(cmap);
}

/** Formats 4 and 12, the two a web font's Unicode subtables use. */
function cmapCodePoints(cmap: Buffer): Set<number> {
  const found = new Set<number>();
  const subtables = cmap.readUInt16BE(2);
  for (let i = 0; i < subtables; i += 1) {
    const start = cmap.readUInt32BE(8 + i * 8);
    const format = cmap.readUInt16BE(start);
    if (format === 12) {
      const groups = cmap.readUInt32BE(start + 12);
      for (let g = 0; g < groups; g += 1) {
        const first = cmap.readUInt32BE(start + 16 + g * 12);
        const last = cmap.readUInt32BE(start + 20 + g * 12);
        const glyph = cmap.readUInt32BE(start + 24 + g * 12);
        for (let code = first; code <= last; code += 1) {
          if (glyph + (code - first) !== 0) {
            found.add(code);
          }
        }
      }
    } else if (format === 4) {
      const segments = cmap.readUInt16BE(start + 6) / 2;
      const ends = start + 14;
      const starts = ends + segments * 2 + 2;
      const deltas = starts + segments * 2;
      const rangeOffsets = deltas + segments * 2;
      for (let s = 0; s < segments; s += 1) {
        const last = cmap.readUInt16BE(ends + s * 2);
        const first = cmap.readUInt16BE(starts + s * 2);
        const delta = cmap.readInt16BE(deltas + s * 2);
        const rangeOffset = cmap.readUInt16BE(rangeOffsets + s * 2);
        for (let code = first; code <= last && code !== 0xffff; code += 1) {
          let glyph: number;
          if (rangeOffset === 0) {
            glyph = (code + delta) & 0xffff;
          } else {
            const raw = cmap.readUInt16BE(rangeOffsets + s * 2 + rangeOffset + (code - first) * 2);
            glyph = raw === 0 ? 0 : (raw + delta) & 0xffff;
          }
          if (glyph !== 0) {
            found.add(code);
          }
        }
      }
    }
  }
  return found;
}

interface Face {
  weight: number;
  file: string;
  ranges: [number, number][];
  glyphs: Set<number>;
}

function facesOf(family: string): Face[] {
  return [...BASE_CSS.matchAll(/@font-face\s*\{([^}]*)\}/g)].flatMap(([, body = '']) => {
    if (!body.includes(`font-family: '${family}'`)) {
      return [];
    }
    const file = /url\('\/fonts\/([^']+)'\)/.exec(body)?.[1] ?? '';
    const weight = Number(/font-weight:\s*(\d+)/.exec(body)?.[1]);
    const ranges = (/unicode-range:([^;]+);/.exec(body)?.[1] ?? '')
      .split(',')
      .map((part): [number, number] => {
        const [from = '', to = from] = part.trim().replace(/^U\+/, '').split('-');
        return [parseInt(from, 16), parseInt(to, 16)];
      });
    return [{ weight, file, ranges, glyphs: codePointsOf(join(FONTS, file)) }];
  });
}

const PLEX = facesOf('IBM Plex Sans');
const WEIGHTS = [...new Set(PLEX.map((face) => face.weight))].sort();

/** Whether every weight of Plex draws `char` itself. */
function isInPlex(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return WEIGHTS.every((weight) =>
    PLEX.some(
      (face) =>
        face.weight === weight &&
        face.ranges.some(([from, to]) => code >= from && code <= to) &&
        face.glyphs.has(code),
    ),
  );
}

const missingOf = (chars: Iterable<string>): string[] =>
  [...new Set(chars)].filter((char) => !isInPlex(char)).sort();

const upperAndLower = (letters: string): string => letters + letters.toLocaleLowerCase();
const range = (from: string, to: string): string =>
  Array.from({ length: (to.codePointAt(0) ?? 0) - (from.codePointAt(0) ?? 0) + 1 }, (_, i) =>
    String.fromCodePoint((from.codePointAt(0) ?? 0) + i),
  ).join('');

// The alphabets of the seven interface languages, with the marks each needs beyond the basic Latin letters.
const ALPHABETS: Record<string, string> = {
  en: upperAndLower(range('A', 'Z')),
  ru: upperAndLower(range('А', 'Я')) + 'Ёё',
  uk: upperAndLower('АБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ') + 'ʼ',
  de: upperAndLower('ÄÖÜ') + 'ßẞ',
  es: upperAndLower('ÁÉÍÑÓÚÜ') + '¿¡',
  pl: upperAndLower('ĄĆĘŁŃÓŚŹŻ'),
  'pt-BR': upperAndLower('ÀÁÂÃÇÉÊÍÓÔÕÚ'),
};

// Every arrow the interface writes as text (templates, copy and code; comments and tests excluded), checked on
// 2026-12-29. ADR 0017: a trailing ↗ or → on a link and a trend's ↑ ↓ → are `tc-icon`s, not text.
const ARROWS = '→↩';

/**
 * What Plex's @fontsource subsets leave out, so the system face draws it where it is text between values (ADR 0017).
 * A change here is a decision: say it on the PR.
 */
const FALLS_BACK = ['↩', '→', '≈', '≤', '≥', '⋮', '⋯', '⌘', '✓'];

/**
 * The non-breaking hyphen (U+2011) is claimed by Plex's latin range but has no glyph in its file, and Linux Chromium
 * then draws it over the next letter: the copy uses a plain hyphen.
 */
const NEVER_IN_COPY = ['\u2011'];

/** Every character of the console's own copy: the i18n catalogues and the entities' copy files. */
function copyCharacters(): string[] {
  const dir = join(ROOT, 'libs/console');
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((path) =>
    /(^|\/)(copy|locales)\/[A-Za-z-]+\.json$/.test(path),
  );
  expect(files.length).toBeGreaterThanOrEqual(7);
  return files.flatMap((path) =>
    [...readFileSync(join(dir, path), 'utf8')].filter((char) => (char.codePointAt(0) ?? 0) > 0x7e),
  );
}

describe('IBM Plex Sans in the console (#1649)', () => {
  it('ships Plex at the weights the tokens use, and nothing else in the interface face', () => {
    expect(WEIGHTS).toEqual([400, 600]);
    expect(BASE_CSS).not.toMatch(/font-family: '(Source Sans 3|Source Serif 4)'/);
  });

  it.each(Object.entries(ALPHABETS))('draws every letter of %s in Plex', (_language, letters) => {
    expect(missingOf(letters)).toEqual([]);
  });

  it('draws № and ₽ in Plex', () => {
    expect(missingOf('№₽')).toEqual([]);
  });

  it('draws ↑ and ↓ in Plex, but no → or ↗: those are icons wherever they are not text between values', () => {
    expect(missingOf('↑↓')).toEqual([]);
    expect(missingOf('↗→')).toEqual(['↗', '→'].sort());
  });

  it('has no non-breaking hyphen in the copy', () => {
    expect(copyCharacters().filter((char) => NEVER_IN_COPY.includes(char))).toEqual([]);
  });

  it('falls back only for the characters named here, across all the copy and the arrows', () => {
    expect(missingOf([...copyCharacters(), ...ARROWS])).toEqual([...FALLS_BACK].sort());
  });
});
