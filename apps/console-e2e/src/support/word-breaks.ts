/**
 * Runs in the page: the words in the elements `selector` matches that break across lines inside the word, as
 * «Безопасност|ь» (#1649). A break between words, or after a hyphen, is fine. A word kept whole has every line box of
 * its range on one top; each finding names the word, its font size and the element's width.
 */
export function wordsBrokenIn(selector: string): string[] {
  const broken: string[] = [];
  for (const element of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node as Text;
      if (text.parentElement?.closest('.tc-sr-only') !== null) {
        continue;
      }
      for (const match of text.data.matchAll(/[^\s-]+/g)) {
        const range = document.createRange();
        range.setStart(text, match.index);
        range.setEnd(text, match.index + match[0].length);
        const tops = new Set(
          Array.from(range.getClientRects())
            .filter((rect) => rect.width > 0)
            .map((rect) => Math.round(rect.top)),
        );
        if (tops.size > 1) {
          const { fontSize } = getComputedStyle(element);
          broken.push(
            `«${match[0]}» at ${fontSize} in ${Math.round(element.getBoundingClientRect().width)} px`,
          );
        }
      }
    }
  }
  return broken;
}
