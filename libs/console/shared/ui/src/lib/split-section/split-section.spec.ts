import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SplitSection, type SplitLabelKind, type SplitLabelWhenNarrow } from './split-section';

@Component({
  imports: [SplitSection],
  template: `
    <tc-split-section [whenNarrow]="whenNarrow()" [labelKind]="labelKind()">
      <nav tcSplitLabel data-testid="label">Index</nav>
      <section data-testid="content">Sections</section>
    </tc-split-section>
  `,
})
class Host {
  readonly whenNarrow = signal<SplitLabelWhenNarrow>('stack');
  readonly labelKind = signal<SplitLabelKind>('label');
}

describe('SplitSection', () => {
  async function render() {
    await TestBed.configureTestingModule({ imports: [Host] }).compileComponents();
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const split = root.querySelector('tc-split-section') as HTMLElement;
    return { fixture, split };
  }

  it('puts the label content in the label column and everything else in the main column', async () => {
    const { split } = await render();
    expect(split.querySelector('.tc-split__label [data-testid="label"]')).not.toBeNull();
    expect(split.querySelector('.tc-split__main [data-testid="content"]')).not.toBeNull();
    expect(split.querySelector('.tc-split__main [data-testid="label"]')).toBeNull();
  });

  it('stacks the label by default and marks a label that steps aside below the split', async () => {
    const { fixture, split } = await render();
    expect(split.classList).toContain('tc-split');
    expect(split.classList).not.toContain('tc-split--hide-narrow');
    fixture.componentInstance.whenNarrow.set('hide');
    await fixture.whenStable();
    expect(split.classList).toContain('tc-split--hide-narrow');
  });

  it('narrows the label column for a section index', async () => {
    const { fixture, split } = await render();
    expect(split.classList).not.toContain('tc-split--index');
    fixture.componentInstance.labelKind.set('index');
    await fixture.whenStable();
    expect(split.classList).toContain('tc-split--index');
  });
});
