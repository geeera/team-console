import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const motionCss = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'motion.css'), 'utf8');

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The declaration block of the rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const match = new RegExp(`(?:^|\\n)${escapeRegExp(selector)} \\{([^}]*)\\}`).exec(motionCss);
  if (!match?.[1]) {
    throw new Error(`no rule for ${selector} in motion.css`);
  }
  return match[1];
}

function keyframes(name: string): string {
  const match = new RegExp(`@keyframes ${escapeRegExp(name)} \\{([\\s\\S]*?)\\n\\}`).exec(motionCss);
  if (!match?.[1]) {
    throw new Error(`no @keyframes ${name} in motion.css`);
  }
  return match[1];
}

describe('motion classes (#506, #964)', () => {
  it.each([
    ['.m-enter', 'm-enter', '--dur-base', '--ease-enter'],
    ['.m-push', 'm-push', '--dur-base', '--ease-standard'],
    ['.m-fade', 'm-fade', '--dur-fast', '--ease-standard'],
    ['.m-stagger', 'm-enter', '--dur-base', '--ease-enter'],
    ['.m-leave-slide', 'm-leave-slide', '--dur-base', '--ease-exit'],
    ['.m-route > :not(router-outlet, .m-route-skip)', 'm-enter', '--dur-base', '--ease-enter'],
  ])('%s plays %s on the duration and easing tokens', (selector, name, duration, easing) => {
    expect(rule(selector)).toMatch(
      new RegExp(`animation:\\s*${name} var\\(${duration}\\) var\\(${easing}\\) `),
    );
  });

  // A forwards-filling transform stays in effect after it ends and would keep the element a containing block for
  // its fixed and sticky descendants.
  it.each(['.m-enter', '.m-push', '.m-fade', '.m-stagger', '.m-route > :not(router-outlet, .m-route-skip)'])(
    '%s fills backwards only',
    (selector) => {
      expect(rule(selector)).toMatch(/\sbackwards;/);
    },
  );

  it('every enter starts transparent and ends on the element’s own style (no `to` frame)', () => {
    for (const name of ['m-enter', 'm-push', 'm-fade']) {
      expect(keyframes(name)).toMatch(/from \{[^}]*opacity: 0;/);
      expect(keyframes(name)).not.toMatch(/\bto \{/);
    }
  });

  it('.m-enter rises and .m-push slides by --motion-shift, the one switch reduced motion zeroes', () => {
    expect(keyframes('m-enter')).toContain('transform: translateY(var(--motion-shift));');
    expect(keyframes('m-push')).toContain('transform: translateX(calc(var(--motion-shift) * 3));');
  });

  it('.m-fade is opacity only', () => {
    expect(keyframes('m-fade')).not.toMatch(/transform/);
  });

  it('.m-leave fades out, holds its last frame and takes no pointer events', () => {
    expect(rule('.m-leave')).toMatch(/animation:\s*m-leave var\(--dur-fast\) var\(--ease-exit\) both;/);
    expect(rule('.m-leave')).toContain('pointer-events: none;');
    expect(keyframes('m-leave')).toMatch(/to \{[^}]*opacity: 0;/);
  });

  it('.m-leave-slide fades and slides out by --motion-shift * 2, holds its last frame, takes no pointer events (#248)', () => {
    expect(rule('.m-leave-slide')).toMatch(
      /animation:\s*m-leave-slide var\(--dur-base\) var\(--ease-exit\) both;/,
    );
    expect(rule('.m-leave-slide')).toContain('pointer-events: none;');
    expect(keyframes('m-leave-slide')).toMatch(/to \{[^}]*opacity: 0;/);
    expect(keyframes('m-leave-slide')).toContain('transform: translateX(calc(var(--motion-shift) * 2));');
  });

  it('.m-stagger delays a row by its place, by the --stagger token, held at the shared --stagger-max cap (#968)', () => {
    expect(rule('.m-stagger')).toMatch(
      /animation-delay:\s*calc\(min\(var\(--i, 0\), var\(--stagger-max\)\) \* var\(--stagger\)\);/,
    );
  });

  it('.m-leave-slide delays each row the same way, so a batch exit staggers like a batch enter (#248)', () => {
    expect(rule('.m-leave-slide')).toMatch(
      /animation-delay:\s*calc\(min\(var\(--i, 0\), var\(--stagger-max\)\) \* var\(--stagger\)\);/,
    );
  });

  it('.m-rise lifts a message by --motion-rise over --dur-slow; .m-swap cross-fades a value over --dur-fast (#1618)', () => {
    expect(rule('.m-rise')).toMatch(
      /animation:\s*m-rise var\(--dur-slow\) var\(--ease-standard\) backwards;/,
    );
    expect(keyframes('m-rise')).toMatch(/from \{[^}]*opacity: 0;/);
    expect(keyframes('m-rise')).toContain('transform: translateY(var(--motion-rise));');
    expect(rule('.m-swap')).toMatch(
      /animation:\s*m-fade var\(--dur-fast\) var\(--ease-standard\) backwards;/,
    );
  });

  it('only transform and opacity move (iPhone budget)', () => {
    for (const name of ['m-enter', 'm-push', 'm-fade', 'm-leave', 'm-leave-slide', 'm-rise']) {
      const properties = [...keyframes(name).matchAll(/([a-z-]+):/g)].map((match) => match[1]);
      expect(properties.filter((property) => property !== 'opacity' && property !== 'transform')).toEqual([]);
    }
  });

  describe('under reduced motion', () => {
    // `.m-fade` joined the override in #972: it was already opacity-only, so this only shortens its duration.
    // `.m-leave-slide` joined in #248: its own shift already zeroes under reduced motion, this only shortens it too.
    const enters =
      '.m-enter, .m-push, .m-fade, .m-stagger, .m-leave-slide, .m-route > :not(router-outlet, .m-route-skip)';

    it('the media query swaps each rising, sliding or fading enter for the --dur-fade fade', () => {
      const media = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(motionCss)?.[1] ?? '';
      expect(media).toContain(`:root:not([data-motion='full']) :is(${enters})`);
      expect(media).toContain('animation-duration: var(--dur-fade);');
    });

    it("the data-motion='reduce' override does the same", () => {
      expect(motionCss).toMatch(
        new RegExp(
          `:root\\[data-motion='reduce'\\] :is\\(${escapeRegExp(enters)}\\) \\{\\s*animation-duration: var\\(--dur-fade\\);`,
        ),
      );
    });

    // #1618: the chat's own moves are instant under reduced motion, not shortened: the words carry every state.
    it('stops .m-rise and .m-swap outright, by the media query and by data-motion', () => {
      const medias = [
        ...motionCss.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g),
      ].map((match) => match[1] ?? '');
      expect(
        medias.some((media) =>
          /:root:not\(\[data-motion='full'\]\) :is\(\.m-rise, \.m-swap\) \{\s*animation: none;/.test(media),
        ),
      ).toBe(true);
      expect(motionCss).toMatch(
        /:root\[data-motion='reduce'\] :is\(\.m-rise, \.m-swap\) \{\s*animation: none;/,
      );
    });
  });
});
