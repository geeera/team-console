import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

function tokensCss(): string {
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'tokens.css'), 'utf8');
}

// The reduced-motion blocks collapse every duration to a frame *except* --dur-fade: the approved
// design (docs/design/directions/01-paper-desk.html, "Signature moment") keeps a 120ms fade for
// the stamp even with reduced motion. Regression for #79, where both blocks set it to 1ms.
function reducedMotionBlocks(css: string): string[] {
  const blocks: string[] = [];
  const mediaMatch =
    /@media \(prefers-reduced-motion: reduce\) \{\s*:root:not\(\[data-motion='full'\]\) \{([^}]*)\}/.exec(
      css,
    );
  if (mediaMatch?.[1]) {
    blocks.push(mediaMatch[1]);
  }
  const attrMatch = /:root\[data-motion='reduce'\] \{([^}]*)\}/.exec(css);
  if (attrMatch?.[1]) {
    blocks.push(attrMatch[1]);
  }
  return blocks;
}

describe('reduced-motion tokens', () => {
  const blocks = reducedMotionBlocks(tokensCss());

  it('finds both reduced-motion blocks', () => {
    expect(blocks).toHaveLength(2);
  });

  it('never collapses --dur-pulse: a 1ms pulse would flicker; components stop the animation instead', () => {
    for (const block of blocks) {
      expect(block).not.toMatch(/--dur-pulse:/);
    }
    expect(tokensCss()).toMatch(/--dur-pulse:\s*1600ms;/);
  });

  it('does not override --dur-fade (stamp keeps its 120ms fade)', () => {
    for (const block of blocks) {
      expect(block).not.toMatch(/--dur-fade:/);
    }
  });

  it('still collapses the other durations to 1ms', () => {
    for (const block of blocks) {
      expect(block).toMatch(/--dur-fast:\s*1ms;/);
      expect(block).toMatch(/--dur-base:\s*1ms;/);
      expect(block).toMatch(/--dur-slow:\s*1ms;/);
      expect(block).toMatch(/--dur-sig:\s*1ms;/);
    }
  });

  it('lays a hovered card flat: no lift under reduced motion (#766)', () => {
    for (const block of blocks) {
      expect(block).toMatch(/--lift:\s*0px;/);
    }
    expect(tokensCss()).toMatch(/--lift:\s*-2px;/);
  });

  it('keeps a sealed card still under reduced motion (#361)', () => {
    for (const block of blocks) {
      expect(block).toMatch(/--seal-recoil:\s*1;/);
    }
    expect(tokensCss()).toMatch(/--seal-recoil:\s*0\.99;/);
  });

  it('removes movement under reduced motion: no stagger, no shift, no press give (#506)', () => {
    for (const block of blocks) {
      expect(block).toMatch(/--stagger:\s*0ms;/);
      expect(block).toMatch(/--motion-shift:\s*0px;/);
      expect(block).toMatch(/--motion-rise:\s*0px;/);
      expect(block).toMatch(/--press-scale:\s*1;/);
    }
    expect(tokensCss()).toMatch(/--stagger:\s*30ms;/);
    expect(tokensCss()).toMatch(/--motion-shift:\s*8px;/);
    expect(tokensCss()).toMatch(/--press-scale:\s*0\.98;/);
  });

  it('keeps --dur-fade at 120ms in the base token block', () => {
    expect(tokensCss()).toMatch(/--dur-fade:\s*120ms;/);
  });
});
