import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Segment, SegmentedRadio, SEGMENTED_MAX_OPTIONS, segmentsFit } from './segmented';

@Component({
  imports: [Segment, SegmentedRadio],
  template: `
    <fieldset tc-segmented legend="Kind">
      <label tc-segment
        ><input type="radio" name="kind" value="feature" checked aria-describedby="h" /> Feature</label
      >
      <label tc-segment><input type="radio" name="kind" value="bug" aria-describedby="h" /> Bug</label>
      <label tc-segment><input type="radio" name="kind" value="chore" aria-describedby="h" /> Chore</label>
      <p tc-segmented-hint id="h">Something new.</p>
    </fieldset>
  `,
})
class Host {}

@Component({
  imports: [Segment, SegmentedRadio],
  template: `
    <fieldset tc-segmented legend="Kind">
      <label tc-segment><input type="radio" name="kind-disabled" value="feature" checked /> Feature</label>
      <label tc-segment><input type="radio" name="kind-disabled" value="bug" disabled /> Bug</label>
    </fieldset>
  `,
})
class DisabledHost {}

@Component({
  imports: [Segment, SegmentedRadio],
  template: `
    <fieldset tc-segmented legend="Preset" stackOnPhone>
      <label tc-segment><input type="radio" name="preset" value="a" checked /> A</label>
      <label tc-segment><input type="radio" name="preset" value="b" /> B</label>
    </fieldset>
  `,
})
class StackedHost {}

@Component({
  imports: [Segment, SegmentedRadio],
  template: `
    <fieldset tc-segmented legend="Language">
      @for (lang of langs(); track lang) {
        <label tc-segment><input type="radio" name="language" [value]="lang" /> {{ lang }}</label>
      }
    </fieldset>
  `,
})
class CountHost {
  readonly langs = signal(['ru', 'en', 'uk', 'de']);
}

@Component({
  imports: [Segment, SegmentedRadio],
  template: `
    <fieldset tc-segmented legend="View" legendHidden>
      <label tc-segment><input type="radio" name="view" value="graph" checked /> Graph</label>
      <label tc-segment><input type="radio" name="view" value="steps" /> Steps</label>
    </fieldset>
  `,
})
class LegendHiddenHost {}

@Component({
  imports: [Segment, SegmentedRadio],
  template: `
    <fieldset tc-segmented legend="Model" [off]="off()">
      <label tc-segment
        ><input type="radio" name="model" value="opus" checked (change)="changes = changes + 1" /> Opus</label
      >
      <label tc-segment
        ><input type="radio" name="model" value="sonnet" (change)="changes = changes + 1" /> Sonnet</label
      >
    </fieldset>
  `,
})
class OffHost {
  readonly off = signal(true);
  changes = 0;
}

describe('SegmentedRadio', () => {
  it('marks a group that stacks on the phone, and only that one', async () => {
    const stacked = TestBed.createComponent(StackedHost);
    await stacked.whenStable();
    expect((stacked.nativeElement as HTMLElement).querySelector('fieldset')?.classList).toContain(
      'tc-segmented--stack-phone',
    );
    const plain = TestBed.createComponent(Host);
    await plain.whenStable();
    expect((plain.nativeElement as HTMLElement).querySelector('fieldset')?.classList).not.toContain(
      'tc-segmented--stack-phone',
    );
  });

  it('says in dev mode that more than four values is a Select, and is quiet at four (#1423 V8)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const four = TestBed.createComponent(CountHost);
      await four.whenStable();
      expect(errors).not.toHaveBeenCalled();

      const five = TestBed.createComponent(CountHost);
      five.componentInstance.langs.set(['ru', 'en', 'uk', 'de', 'es']);
      await five.whenStable();
      expect(SEGMENTED_MAX_OPTIONS).toBe(4);
      expect(errors).toHaveBeenCalledTimes(1);
      expect(String(errors.mock.calls[0]?.[0])).toContain('«Language» has 5 values');
    } finally {
      errors.mockRestore();
    }
  });

  async function render(): Promise<HTMLElement> {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it('is a native radio group named by its legend, with the hint after the segments', async () => {
    const root = await render();
    const group = root.querySelector('fieldset.tc-segmented');
    expect(group?.querySelector('legend')?.textContent?.trim()).toBe('Kind');
    const radios = [
      ...(group?.querySelectorAll<HTMLInputElement>('.tc-segmented__options input[type=radio]') ?? []),
    ];
    expect(radios.map((radio) => radio.value)).toEqual(['feature', 'bug', 'chore']);
    expect(group?.lastElementChild?.id).toBe('h');
  });

  it('shows its legend unless asked to keep it for assistive tech only', async () => {
    const root = await render();
    expect(root.querySelector('legend')?.classList.contains('tc-sr-only')).toBe(false);

    const hidden = TestBed.createComponent(LegendHiddenHost);
    hidden.detectChanges();
    const legend = (hidden.nativeElement as HTMLElement).querySelector('legend');
    expect(legend?.textContent?.trim()).toBe('View');
    expect(legend?.classList.contains('tc-sr-only')).toBe(true);
  });

  it('makes the whole segment the label of its radio, so a tap chooses it', async () => {
    const root = await render();
    const segments = [...root.querySelectorAll<HTMLLabelElement>('label.tc-segment')];
    expect(segments.map((segment) => segment.textContent?.trim())).toEqual(['Feature', 'Bug', 'Chore']);

    segments[1]?.click();
    expect((segments[1]?.control as HTMLInputElement).checked).toBe(true);
    expect((segments[0]?.control as HTMLInputElement).checked).toBe(false);
  });

  it('keeps a disabled segment unchosen when its label is clicked', async () => {
    const fixture = TestBed.createComponent(DisabledHost);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const segments = [...root.querySelectorAll<HTMLLabelElement>('label.tc-segment')];
    const disabled = segments[1]?.control as HTMLInputElement;
    expect(disabled.disabled).toBe(true);

    segments[1]?.click();
    expect(disabled.checked).toBe(false);
    expect((segments[0]?.control as HTMLInputElement).checked).toBe(true);
  });

  describe('off', () => {
    async function renderOff() {
      const fixture = TestBed.createComponent(OffHost);
      await fixture.whenStable();
      const root = fixture.nativeElement as HTMLElement;
      const radios = [...root.querySelectorAll<HTMLInputElement>('input[type=radio]')];
      return { fixture, root, radios };
    }

    it('keeps every radio focusable and enabled', async () => {
      const { root, radios } = await renderOff();
      expect(root.querySelector('fieldset')?.classList).toContain('tc-segmented--off');
      expect(radios.map((radio) => radio.disabled)).toEqual([false, false]);

      document.body.appendChild(root);
      radios[1]?.focus();
      expect(document.activeElement).toBe(radios[1]);
      root.remove();
    });

    it('ignores a click: the choice stays and no change is announced', async () => {
      const { fixture, root, radios } = await renderOff();
      root.querySelectorAll<HTMLLabelElement>('label.tc-segment')[1]?.click();
      radios[1]?.click();

      expect(radios.map((radio) => radio.checked)).toEqual([true, false]);
      expect(fixture.componentInstance.changes).toBe(0);
    });

    it('swallows the arrow keys a radio group moves by, and nothing else', async () => {
      const { root, radios } = await renderOff();
      const press = (key: string): boolean =>
        radios[0]?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) ??
        true;

      expect(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].map(press)).toEqual([
        false,
        false,
        false,
        false,
      ]);
      expect(press('Tab')).toBe(true);
      expect(press(' ')).toBe(true);
      expect(root.querySelector('fieldset')?.classList).toContain('tc-segmented--off');
    });

    it('leaves the arrow keys to the browser once it is back on', async () => {
      const { fixture, radios } = await renderOff();
      fixture.componentInstance.off.set(false);
      await fixture.whenStable();

      const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
      radios[0]?.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    });

    it('answers again once it is back on', async () => {
      const { fixture, root, radios } = await renderOff();
      fixture.componentInstance.off.set(false);
      await fixture.whenStable();

      expect(root.querySelector('fieldset')?.classList).not.toContain('tc-segmented--off');
      radios[1]?.click();
      expect(radios.map((radio) => radio.checked)).toEqual([false, true]);
      expect(fixture.componentInstance.changes).toBe(1);
    });
  });
});

/** A track of segments whose words measure `words` px each, `padding` px either side, in a track `width` px wide. */
function track(width: number, words: number[], padding = 12): HTMLElement {
  const options = document.createElement('div');
  Object.defineProperty(options, 'clientWidth', { value: width });
  for (const each of words) {
    const segment = document.createElement('label');
    segment.className = 'tc-segment';
    segment.style.paddingLeft = `${padding}px`;
    segment.style.paddingRight = `${padding}px`;
    const text = document.createElement('span');
    text.className = 'tc-segment__text';
    text.getBoundingClientRect = () => ({ width: each }) as DOMRect;
    segment.append(text);
    options.append(segment);
  }
  document.body.append(options);
  return options;
}

describe('segmentsFit (#1145 F-G7)', () => {
  afterEach(() => document.body.replaceChildren());

  it('fits when the words and their padding add up to the track', () => {
    // 3 × (100 + 24) = 372
    expect(segmentsFit(track(372, [100, 100, 100]))).toBe(true);
  });

  it('does not fit once one long value tips the sum over, whatever the others', () => {
    expect(segmentsFit(track(372, [60, 180, 90]))).toBe(false);
  });

  it('absorbs the half pixel a fractional layout adds', () => {
    expect(segmentsFit(track(371.6, [100, 100, 100]))).toBe(true);
  });

  it('counts the gaps between segments', () => {
    const options = track(372, [100, 100, 100]);
    options.style.columnGap = '4px';
    expect(segmentsFit(options)).toBe(false);
  });
});

describe('SegmentedRadio stacking', () => {
  it('does not stack while nothing measured says it must', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).querySelector('fieldset')?.classList).not.toContain(
      'tc-segmented--stacked',
    );
  });

  it('puts every segment on the shared track, the chosen look included', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.tc-segmented__options')?.classList).toContain('tc-track');
    expect(
      [...root.querySelectorAll('label')].every((label) => label.classList.contains('tc-track__cell')),
    ).toBe(true);
  });
});
