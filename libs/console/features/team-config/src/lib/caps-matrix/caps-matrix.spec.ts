import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { TeamDraft } from '@console/entities/team-config';
import { CapsMatrix, type CapEdit, type CapKey, type CapTyped } from './caps-matrix';
import type { CapMode } from '@shared/contracts';

const caps: TeamDraft['caps'] = {
  normal: { dev_tasks: 2, parallel_devs: 2 },
  burn: { dev_tasks: 5, parallel_devs: 3 },
  freeze: { dev_tasks: 0, parallel_devs: 1 },
};

@Component({
  imports: [CapsMatrix],
  template: `
    <tc-caps-matrix
      [caps]="caps"
      [readOnly]="readOnly()"
      [labelOf]="labelOf"
      [rangeTextOf]="rangeTextOf"
      [errorOf]="errorOf"
      (edited)="edits.push($event)"
      (typed)="typed.push($event)"
    />
  `,
})
class Host {
  readonly caps = caps;
  readonly readOnly = signal(false);
  readonly edits: CapEdit[] = [];
  readonly typed: CapTyped[] = [];
  readonly labelOf = (mode: CapMode, key: CapKey): string => `${mode}/${key}`;
  readonly rangeTextOf = (min: number, max: number): string => `${min}–${max}`;
  readonly errorOf = (path: string): string | null => (path === 'caps.burn.parallel_devs' ? 'refused' : null);
}

describe('CapsMatrix', () => {
  async function render() {
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [provideConsoleI18n()],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const cell = (path: string) => root.querySelector<HTMLInputElement>(`[data-testid="input-${path}"]`);
    return { fixture, root, cell };
  }

  it('lays the three modes by the two numbers out as a table, each cell named by its row and column', async () => {
    const { root, cell } = await render();
    expect(root.querySelectorAll('tbody th[scope="row"]')).toHaveLength(3);
    expect(root.querySelectorAll('thead th[scope="col"]')).toHaveLength(2);
    expect(root.querySelectorAll('tbody input')).toHaveLength(6);
    const input = cell('caps.burn.dev_tasks');
    expect(input?.value).toBe('5');
    const label = root.querySelector(`label[for="${input?.id}"]`);
    expect(label?.textContent).toContain('burn/dev_tasks');
  });

  it('reports a valid edit by path and holds an out-of-range one back with the range as its error', async () => {
    const { fixture, cell } = await render();
    const input = cell('caps.normal.dev_tasks') as HTMLInputElement;
    input.value = '4';
    input.dispatchEvent(new Event('input'));
    input.value = '11';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(fixture.componentInstance.edits).toEqual([{ path: 'caps.normal.dev_tasks', value: 4 }]);
    expect(fixture.componentInstance.typed.at(-1)).toEqual({
      path: 'caps.normal.dev_tasks',
      isInvalid: true,
    });
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it("shows the page's error on its own cell", async () => {
    const { cell } = await render();
    expect(cell('caps.burn.parallel_devs')?.getAttribute('aria-invalid')).toBe('true');
    expect(cell('caps.normal.parallel_devs')?.getAttribute('aria-invalid')).toBeNull();
  });

  it('shows values as text when read-only', async () => {
    const { fixture, root } = await render();
    fixture.componentInstance.readOnly.set(true);
    await fixture.whenStable();
    expect(root.querySelectorAll('input')).toHaveLength(0);
    expect(root.querySelector('[data-testid="value-caps.freeze.parallel_devs"]')?.textContent?.trim()).toBe(
      '1',
    );
  });
});
