import {
  hiddenLinkRowCount,
  LINK_ROWS_SHOWN,
  replySegmentsOf,
  visibleLinkRows,
  type LinkRow,
} from './reply-segments';

const options = { tableLabelOf: (n: number) => `Таблица ${String(n)}` };

function linkList(count: number, note = ' — описание'): string {
  const items = Array.from(
    { length: count },
    (_, i) => `<li><a href="https://example.org/${String(i + 1)}">Ссылка ${String(i + 1)}</a>${note}</li>`,
  );
  return `<ul>${items.join('')}</ul>`;
}

const rowsOf = (count: number): LinkRow[] =>
  Array.from({ length: count }, (_, i) => ({
    title: `Ссылка ${String(i + 1)}`,
    href: `https://example.org/${String(i + 1)}`,
    note: null,
    host: 'example.org',
  }));

describe('replySegmentsOf', () => {
  it('turns a list of three or more link items into rows, with the title, the note and the site', () => {
    const html = `<p>Вот что есть:</p>${linkList(3)}<p>Конец.</p>`;

    const segments = replySegmentsOf(html, document, options);

    expect(segments.map((segment) => segment.kind)).toEqual(['html', 'links', 'html']);
    const links = segments[1];
    expect(links?.kind === 'links' && links.rows).toEqual([
      { title: 'Ссылка 1', href: 'https://example.org/1', note: 'описание', host: 'example.org' },
      { title: 'Ссылка 2', href: 'https://example.org/2', note: 'описание', host: 'example.org' },
      { title: 'Ссылка 3', href: 'https://example.org/3', note: 'описание', host: 'example.org' },
    ]);
    expect(segments[0]).toEqual({ kind: 'html', html: '<p>Вот что есть:</p>' });
    expect(segments[2]).toEqual({ kind: 'html', html: '<p>Конец.</p>' });
  });

  it('keeps a list of two link items, and a list whose item does not begin with a link, as prose', () => {
    const mixed = `<ul><li><a href="https://a.test/">A</a></li><li>Просто текст</li><li><a href="https://b.test/">B</a></li></ul>`;

    expect(replySegmentsOf(linkList(2), document, options)).toEqual([{ kind: 'html', html: linkList(2) }]);
    expect(replySegmentsOf(mixed, document, options)).toEqual([{ kind: 'html', html: mixed }]);
  });

  it('keeps an item whose words come before its link as prose', () => {
    const html = `<ul><li>См. <a href="https://a.test/">A</a></li><li><a href="https://b.test/">B</a></li><li><a href="https://c.test/">C</a></li></ul>`;

    expect(replySegmentsOf(html, document, options)).toEqual([{ kind: 'html', html }]);
  });

  it('drops www. from the site and names the address of a mail link and nothing for an in-page link', () => {
    const html = `<ul><li><a href="https://www.example.org/a">A</a></li><li><a href="#x">B</a>: заметка</li><li><a href="mailto:pm@example.org">C</a></li></ul>`;

    const [segment] = replySegmentsOf(html, document, options);

    expect(segment?.kind === 'links' && segment.rows).toEqual([
      { title: 'A', href: 'https://www.example.org/a', note: null, host: 'example.org' },
      { title: 'B', href: '#x', note: 'заметка', host: null },
      { title: 'C', href: 'mailto:pm@example.org', note: null, host: 'pm@example.org' },
    ]);
  });

  it('keeps a list as prose when an item holds more than its first link and plain words', () => {
    const rest = `<li><a href="https://b.test/">B</a></li><li><a href="https://c.test/">C</a></li>`;
    const items = [
      `<li><a href="https://a.test/">PR</a> — закрывает <a href="https://d.test/">задачу</a></li>`,
      `<li><a href="https://a.test/">PR</a> — <strong>см. <a href="https://d.test/">задачу</a></strong></li>`,
      `<li><a href="https://a.test/">PR</a><ul><li>вложенный пункт</li></ul></li>`,
      `<li><a href="https://a.test/">PR</a><pre><code>npm ci</code></pre></li>`,
    ];

    for (const item of items) {
      const html = `<ul>${item}${rest}</ul>`;
      expect(replySegmentsOf(html, document, options)).toEqual([{ kind: 'html', html }]);
    }
  });

  it('reads a note as text, markup and all, so nothing of it is re-rendered as HTML', () => {
    const html = `<ul><li><a href="https://a.test/">A</a> — <strong>жирно</strong> и <em>курсив</em></li><li><a href="https://b.test/">B</a></li><li><a href="https://c.test/">C</a></li></ul>`;

    const [segment] = replySegmentsOf(html, document, options);

    expect(segment?.kind === 'links' && segment.rows[0]?.note).toBe('жирно и курсив');
  });

  it('puts every table in a focusable, named box that scrolls on its own', () => {
    const html = `<p>Два стола.</p><table><tr><td>1</td></tr></table><table><tr><td>2</td></tr></table>`;

    const [segment] = replySegmentsOf(html, document, options);

    expect(segment?.kind).toBe('html');
    const box = document.createElement('div');
    box.innerHTML = segment?.kind === 'html' ? segment.html : '';
    const boxes = Array.from(box.querySelectorAll('.tc-markdown__table'));
    expect(boxes).toHaveLength(2);
    expect(boxes.map((element) => element.getAttribute('aria-label'))).toEqual(['Таблица 1', 'Таблица 2']);
    expect(boxes.every((element) => element.getAttribute('tabindex') === '0')).toBe(true);
    expect(boxes.every((element) => element.getAttribute('role') === 'group')).toBe(true);
    expect(boxes.every((element) => element.querySelector('table') !== null)).toBe(true);
  });

  it('returns one prose segment, unchanged, for a reply without a list or a table', () => {
    const html = '<p>Всё по плану.</p><h3>Дальше</h3><p>Демо в пятницу.</p>';

    expect(replySegmentsOf(html, document, options)).toEqual([{ kind: 'html', html }]);
  });
});

describe('visibleLinkRows', () => {
  it('shows every row of a list of six, and the first five of a longer one until it is expanded', () => {
    expect(visibleLinkRows(rowsOf(6), false)).toHaveLength(6);
    expect(visibleLinkRows(rowsOf(7), false)).toHaveLength(LINK_ROWS_SHOWN);
    expect(visibleLinkRows(rowsOf(9), false)).toHaveLength(5);
    expect(visibleLinkRows(rowsOf(9), true)).toHaveLength(9);
  });

  it('counts what the fold hides: four of nine, none of six, none once expanded', () => {
    expect(hiddenLinkRowCount(rowsOf(9), false)).toBe(4);
    expect(hiddenLinkRowCount(rowsOf(6), false)).toBe(0);
    expect(hiddenLinkRowCount(rowsOf(9), true)).toBe(0);
  });
});
