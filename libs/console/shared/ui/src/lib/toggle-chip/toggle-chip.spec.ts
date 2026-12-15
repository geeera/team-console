import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Menu, type MenuSpec } from '../menu/menu';
import { ToggleChip, ToggleChipGroup } from './toggle-chip';

const PROJECTS: MenuSpec = {
  label: 'Project',
  radio: true,
  groups: [
    {
      items: [
        { id: 'all', label: 'All projects', checked: true },
        { id: 'tc', label: 'Team Console' },
      ],
    },
  ],
};

@Component({
  imports: [ToggleChip, ToggleChipGroup, FormsModule],
  template: `
    <div tc-toggle-chip-group aria-label="Filters">
      <button tc-toggle-chip type="button" data-testid="mine" [(pressed)]="mine">Only mine</button>
      <button
        tc-toggle-chip
        type="button"
        data-testid="reversed"
        [ngModel]="reversed()"
        (ngModelChange)="reversed.set($event)"
      >
        Reversed
      </button>
      <button
        tc-toggle-chip
        type="button"
        data-testid="project"
        [menu]="menu"
        [pressed]="project() !== null"
        count="2"
        (picked)="project.set($event)"
      >
        Project
      </button>
      <button
        tc-toggle-chip
        type="button"
        data-testid="off"
        off
        aria-describedby="why"
        [(pressed)]="offValue"
      >
        Kind
      </button>
      <p id="why">Not available offline.</p>
    </div>
  `,
})
class Host {
  readonly mine = signal(false);
  readonly reversed = signal(true);
  readonly project = signal<string | null>(null);
  readonly offValue = signal(false);
  readonly menu = PROJECTS;
}

describe('ToggleChip', () => {
  let opened: { opener: HTMLElement; spec: MenuSpec }[] = [];
  let answer: string | null = 'tc';

  beforeEach(async () => {
    opened = [];
    answer = 'tc';
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        provideConsoleI18n(),
        {
          provide: Menu,
          useValue: {
            open: (opener: HTMLElement, spec: MenuSpec): Promise<string | null> => {
              opened.push({ opener, spec });
              return Promise.resolve(answer);
            },
          },
        },
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
  });

  async function render() {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const chip = (id: string): HTMLButtonElement =>
      root.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement;
    return { fixture, host: fixture.componentInstance, root, chip, settle: () => fixture.whenStable() };
  }

  it('is a group of pressable buttons that say their state', async () => {
    const { root, chip } = await render();
    expect(root.querySelector('[tc-toggle-chip-group]')?.getAttribute('role')).toBe('group');
    expect(chip('mine').type).toBe('button');
    expect(chip('mine').getAttribute('aria-pressed')).toBe('false');
    expect(chip('reversed').getAttribute('aria-pressed')).toBe('true');
    expect(chip('reversed').classList).toContain('tc-toggle-chip--on');
  });

  it('toggles the two-way value and the form value on click', async () => {
    const { host, chip, settle } = await render();
    chip('mine').click();
    await settle();
    expect(host.mine()).toBe(true);
    expect(chip('mine').getAttribute('aria-pressed')).toBe('true');

    chip('reversed').click();
    await settle();
    expect(host.reversed()).toBe(false);
    expect(chip('reversed').getAttribute('aria-pressed')).toBe('false');
  });

  it('with a menu, opens it beside itself and reports the pick instead of toggling', async () => {
    const { host, chip, settle } = await render();
    const project = chip('project');
    expect(project.getAttribute('aria-haspopup')).toBe('menu');
    expect(project.getAttribute('aria-pressed')).toBeNull();
    expect(project.getAttribute('aria-expanded')).toBe('false');
    expect(project.textContent).toContain('2');

    project.click();
    await settle();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.opener).toBe(project);
    expect(opened[0]?.spec).toBe(PROJECTS);
    expect(host.project()).toBe('tc');
    expect(project.getAttribute('aria-expanded')).toBe('false');
    expect(project.classList).toContain('tc-toggle-chip--on');
  });

  it('reports nothing when the menu closes without a pick', async () => {
    const { host, chip, settle } = await render();
    answer = null;
    chip('project').click();
    await settle();
    expect(host.project()).toBeNull();
  });

  it('off: stays focusable with its reason but ignores the click', async () => {
    const { host, chip, settle } = await render();
    const off = chip('off');
    expect(off.disabled).toBe(false);
    expect(off.getAttribute('aria-disabled')).toBe('true');
    expect(off.getAttribute('aria-describedby')).toBe('why');
    off.click();
    await settle();
    expect(host.offValue()).toBe(false);
  });
});
