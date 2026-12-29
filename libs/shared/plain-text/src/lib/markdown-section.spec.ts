import { markdownSectionOf, withoutMarkdownSection } from './markdown-section';
import { MARKDOWN_MAX_LENGTH } from './plain-text';

const HEADING = 'For the owner';
const sectionOf = (lines: readonly string[]): string | null => markdownSectionOf(lines.join('\n'), HEADING);

describe('markdownSectionOf', () => {
  it('answers null when the body has no such heading, and for an empty body', () => {
    expect(sectionOf(['## Summary', 'Text', '## Notes'])).toBeNull();
    expect(markdownSectionOf('', HEADING)).toBeNull();
  });

  it('answers an empty section as empty text, not as missing', () => {
    expect(sectionOf(['## For the owner', '## Next'])).toBe('');
    expect(sectionOf(['## For the owner'])).toBe('');
  });

  it('runs to the end when it is the last section', () => {
    expect(
      sectionOf(['## Summary', 'x', '## For the owner', 'The board opens faster.', '', 'No other change.']),
    ).toBe('The board opens faster.\n\nNo other change.');
  });

  it.each([1, 2, 3, 4, 5, 6])('stops at the next heading of level %i', (level) => {
    expect(sectionOf(['## For the owner', 'Kept', `${'#'.repeat(level)} Next`, 'Dropped'])).toBe('Kept');
  });

  it('stops at a setext heading and leaves its text out', () => {
    expect(sectionOf(['## For the owner', 'Kept', '', 'Next', '----', 'Dropped'])).toBe('Kept\n');
    expect(sectionOf(['## For the owner', 'Kept', '', 'Next', 'part two', '===', 'Dropped'])).toBe('Kept\n');
  });

  it('keeps a rule under a list item or after a blank line, which heads nothing', () => {
    expect(sectionOf(['## For the owner', '- item', '---', '', '***', 'After'])).toBe(
      '- item\n---\n\n***\nAfter',
    );
  });

  it('settles case, runs of blanks, trailing blanks and closing hashes in the heading', () => {
    for (const line of [
      '## for THE owner',
      '##   For   the owner   ',
      '## For the owner ##',
      '  ## For the owner #  ',
    ]) {
      expect(sectionOf([line, 'Text'])).toBe('Text');
    }
  });

  it('takes only a level-2 ATX heading, with a blank after the hashes and at most three spaces of indent', () => {
    for (const line of ['# For the owner', '### For the owner', '##For the owner', '    ## For the owner']) {
      expect(sectionOf([line, 'Text'])).toBeNull();
    }
    expect(sectionOf(['## For the owner: details', 'Text'])).toBeNull();
    expect(sectionOf(['## For the owner#', 'Text'])).toBeNull();
  });

  it('ignores a heading inside a fenced code block, and keeps the fence in the section', () => {
    expect(sectionOf(['```md', '## For the owner', 'Fake', '```', '## For the owner', 'Real'])).toBe('Real');
    expect(
      sectionOf([
        '## For the owner',
        '~~~~',
        '## Not a heading',
        '~~~',
        'still code',
        '~~~~',
        'After',
        '## End',
      ]),
    ).toBe('~~~~\n## Not a heading\n~~~\nstill code\n~~~~\nAfter');
  });

  it('runs an unclosed fence to the end', () => {
    expect(sectionOf(['## For the owner', '```', '## inside', 'more'])).toBe('```\n## inside\nmore');
  });

  it('ignores a heading inside an HTML comment, and leaves comments out of the section', () => {
    expect(sectionOf(['<!--', '## For the owner', 'Fake', '-->', '## For the owner', 'Real'])).toBe('Real');
    expect(
      sectionOf([
        '## For the owner',
        '<!-- Write it in plain words -->',
        'Real <!-- hidden --> text',
        '<!--',
        '## Not',
        '-->',
        'More',
      ]),
    ).toBe(
      // A comment's lines stay as blank lines; the cleaning collapses them.
      '\nReal  text\n\n\n\nMore',
    );
  });

  it('answers a section of only a template comment as empty', () => {
    expect(
      sectionOf(['## For the owner', '<!-- What changes for the owner, in plain words -->', '## Next']),
    ).toBe('');
  });

  it('never takes the rest of a line closing a comment as a heading', () => {
    expect(sectionOf(['<!-- x', '--> ## For the owner', 'Text'])).toBeNull();
  });

  it('reads CRLF and CR line ends', () => {
    expect(markdownSectionOf('## For the owner\r\nOne\r\n\r\nTwo\r\n## Next\r\nNo', HEADING)).toBe(
      'One\n\nTwo',
    );
    expect(markdownSectionOf('## For the owner\rOne\r## Next', HEADING)).toBe('One');
  });

  it('takes the first of two such headings', () => {
    expect(sectionOf(['## For the owner', 'First', '## For the owner', 'Second'])).toBe('First');
  });

  it('keeps Markdown, HTML and URLs as written: they are the caller’s to show as text', () => {
    const lines = [
      '<script>alert(1)</script>',
      '[x](javascript:alert(1))',
      '![i](https://e.test/i.png)',
      'https://e.test',
    ];
    expect(sectionOf(['## For the owner', ...lines])).toBe(lines.join('\n'));
  });

  it('reads no further than MARKDOWN_MAX_LENGTH characters', () => {
    const filler = 'a'.repeat(MARKDOWN_MAX_LENGTH);
    expect(markdownSectionOf(`${filler}\n## For the owner\nLate`, HEADING)).toBeNull();
    const section = markdownSectionOf(`## For the owner\n${filler}`, HEADING);
    expect(section?.length).toBe(MARKDOWN_MAX_LENGTH - '## For the owner\n'.length);
  });

  it('stays linear on hostile input', () => {
    const hostile = [
      `## For the owner\n${'<!--'.repeat(16_000)}`,
      `## For the owner\n${'#'.repeat(65_000)}`,
      `## For the owner\n${'`'.repeat(65_000)}`,
      `${'## For the owner \t'.repeat(3_500)}`,
      `## For the owner\n${'a\n-\n'.repeat(20_000)}`,
    ];
    const started = performance.now();
    for (const body of hostile) {
      markdownSectionOf(body, HEADING);
    }
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('withoutMarkdownSection', () => {
  const without = (lines: readonly string[]): string => withoutMarkdownSection(lines.join('\n'), HEADING);

  it('takes out the heading and its text, and keeps the rest as written', () => {
    expect(
      without([
        '## Summary',
        'One',
        '',
        '## for the  OWNER ##',
        'Secret',
        '',
        '### Next',
        'Two <!-- seen -->',
      ]),
    ).toBe(['## Summary', 'One', '', '### Next', 'Two <!-- seen -->'].join('\n'));
  });

  it('takes out only the section markdownSectionOf reads, so a second one stays visible', () => {
    const lines = ['## For the owner', 'A', '## For the owner', 'B', '# Keep'];
    expect(markdownSectionOf(lines.join('\n'), HEADING)).toBe('A');
    expect(without(lines)).toBe('## For the owner\nB\n# Keep');
  });

  it('keeps the setext heading that ends the section', () => {
    expect(without(['## For the owner', 'Gone', '', 'Next part', '---', 'Kept'])).toBe(
      'Next part\n---\nKept',
    );
  });

  it('leaves a heading inside a fence or a comment alone', () => {
    const lines = ['```', '## For the owner', '```', '<!--', '## For the owner', '-->', 'Text'];
    expect(without(lines)).toBe(lines.join('\n'));
  });

  it('answers a text without the section as it is', () => {
    expect(without(['## Summary', 'One'])).toBe('## Summary\nOne');
    expect(without([])).toBe('');
  });

  it('stays linear on hostile input', () => {
    const started = performance.now();
    withoutMarkdownSection('## For the owner\n'.repeat(4_000), HEADING);
    withoutMarkdownSection(`## For the owner\n${'a\n-\n'.repeat(16_000)}`, HEADING);
    withoutMarkdownSection('a\n'.repeat(32_000), HEADING);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
