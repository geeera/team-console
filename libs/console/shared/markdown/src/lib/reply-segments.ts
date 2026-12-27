/**
 * A reply's layout (#1643, design 1618 §Chat): a list whose items each begin with a link becomes link rows, a table
 * scrolls inside a box of its own. Both work on the sanitised HTML `renderMarkdown` returned — this adds structure
 * and never widens what the sanitiser let through: titles and notes are read back as text, hrefs are the hardened
 * ones. Kept apart from the renderer so it costs no bundle before a reply is on screen and needs no DOMPurify in a test.
 */

/** One row of a link list: the link's words, where it goes, the rest of the item as its note. */
export interface LinkRow {
  readonly title: string;
  readonly href: string;
  /** The item's text after the link, its leading dash or colon dropped; `null` when the link was all of it. */
  readonly note: string | null;
  /** Where it goes, in words: the site without `www.`, or a mail link's address; `null` for an in-page link. */
  readonly host: string | null;
}

export type ReplySegment =
  | { readonly kind: 'html'; readonly html: string }
  | { readonly kind: 'links'; readonly rows: readonly LinkRow[] };

/** A list this short stays a list: three items at least, each beginning with a link, make rows. */
export const LINK_ROWS_MIN = 3;
/** More rows than this fold: the first `LINK_ROWS_SHOWN` show and a button names the rest. */
export const LINK_ROWS_FOLD_OVER = 6;
export const LINK_ROWS_SHOWN = 5;

export interface ReplySegmentOptions {
  /** The accessible name of the n-th table's scroll box (1-based), already translated. */
  readonly tableLabelOf: (n: number) => string;
}

/** The rows on screen: all of them, or the first five of a folded list. */
export function visibleLinkRows(rows: readonly LinkRow[], expanded: boolean): readonly LinkRow[] {
  return rows.length > LINK_ROWS_FOLD_OVER && !expanded ? rows.slice(0, LINK_ROWS_SHOWN) : rows;
}

/** How many rows the fold hides; 0 when every row shows. */
export function hiddenLinkRowCount(rows: readonly LinkRow[], expanded: boolean): number {
  return rows.length - visibleLinkRows(rows, expanded).length;
}

const NOTE_LEAD = /^[\s\u2014\u2013\u2012\-:;,.·]+/u;

function hostOf(href: string): string | null {
  if (href.startsWith('mailto:')) {
    return href.slice('mailto:'.length).split('?')[0] || null;
  }
  if (!href.startsWith('https:') || !URL.canParse(href)) {
    return null;
  }
  return new URL(href).hostname.replace(/^www\./, '');
}

/** What a note may hold and still read whole as plain words; anything else (a second link, a nested list) may not. */
const NOTE_ELEMENTS = new Set([
  'B',
  'BR',
  'CODE',
  'DEL',
  'EM',
  'I',
  'KBD',
  'S',
  'SPAN',
  'STRONG',
  'SUB',
  'SUP',
]);

function readsAsText(node: Node): boolean {
  if (node.nodeType !== node.ELEMENT_NODE) {
    return true;
  }
  const element = node as Element;
  return [element, ...Array.from(element.querySelectorAll('*'))].every((each) =>
    NOTE_ELEMENTS.has(each.tagName),
  );
}

/**
 * The row an item makes, or `null` when it does not begin with a link that says something, or when a plain-text note
 * would lose a part of it: a second link must stay a link, a nested list a list.
 */
function linkRowOf(item: Element): LinkRow | null {
  const anchor = item.firstElementChild;
  if (anchor === null || anchor.tagName !== 'A' || !anchor.hasAttribute('href')) {
    return null;
  }
  const lead = item.firstChild;
  if (lead !== anchor && (lead?.textContent ?? '').trim() !== '') {
    return null;
  }
  const title = (anchor.textContent ?? '').replace(/\s+/g, ' ').trim();
  const href = anchor.getAttribute('href') ?? '';
  if (title === '' || href === '') {
    return null;
  }
  let rest = '';
  for (let node = anchor.nextSibling; node !== null; node = node.nextSibling) {
    if (!readsAsText(node)) {
      return null;
    }
    // A line break in the item is a space in the one-line note.
    rest += node.nodeName === 'BR' ? ' ' : (node.textContent ?? '');
  }
  const note = rest.replace(/\s+/g, ' ').replace(NOTE_LEAD, '').trim();
  return { title, href, note: note === '' ? null : note, host: hostOf(href) };
}

function linkRowsOf(element: Element): readonly LinkRow[] | null {
  if (element.tagName !== 'UL') {
    return null;
  }
  const items = Array.from(element.children).filter((child) => child.tagName === 'LI');
  if (items.length < LINK_ROWS_MIN || items.length !== element.children.length) {
    return null;
  }
  const rows: LinkRow[] = [];
  for (const item of items) {
    const row = linkRowOf(item);
    if (row === null) {
      return null;
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Every table in a box that scrolls on its own: focusable, so the keyboard reaches a wide one, and named, so a screen
 * reader says what the stop is. The box carries only attributes Angular's `[innerHTML]` sanitiser keeps.
 */
function boxTables(root: DocumentFragment, options: ReplySegmentOptions): void {
  Array.from(root.querySelectorAll('table')).forEach((table, index) => {
    const box = root.ownerDocument.createElement('div');
    box.className = 'tc-markdown__table';
    box.setAttribute('role', 'group');
    box.setAttribute('tabindex', '0');
    box.setAttribute('aria-label', options.tableLabelOf(index + 1));
    table.replaceWith(box);
    box.append(table);
  });
}

/** The sanitised HTML split into prose and link lists, in order, tables boxed. */
export function replySegmentsOf(
  html: string,
  document: Document,
  options: ReplySegmentOptions,
): readonly ReplySegment[] {
  const template = document.createElement('template');
  template.innerHTML = html;
  boxTables(template.content, options);

  const segments: ReplySegment[] = [];
  // Made by the template's own inert document, so nothing parsed here ever loads or runs.
  const buffer = template.content.ownerDocument.createElement('div');
  const flush = (): void => {
    if (buffer.innerHTML.trim() !== '') {
      segments.push({ kind: 'html', html: buffer.innerHTML });
    }
    buffer.replaceChildren();
  };
  for (const node of Array.from(template.content.childNodes)) {
    // `nodeType`, not `instanceof Element`: a template parsed in another realm (a test's jsdom) has its own globals.
    const rows = node.nodeType === node.ELEMENT_NODE ? linkRowsOf(node as Element) : null;
    if (rows === null) {
      buffer.append(node);
      continue;
    }
    flush();
    segments.push({ kind: 'links', rows });
  }
  flush();
  return segments;
}
