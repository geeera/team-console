import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ItemsApi, type TrackerRead } from '@console/entities/item';
import { ProjectsStore } from '@console/entities/project';
import { provideConsoleI18n } from '@console/shared/i18n';
import {
  memoryPersistedStateStorage,
  PERSISTED_STATE_STORAGE,
  PersistedStateStore,
} from '@console/shared/persisted-state';
import type { ProjectDto, TrackerSprintDto } from '@shared/contracts';
import { NewTaskButton } from './new-task-button';
import { QuickTask } from './quick-task';

const project = (slug: string, tracker: 'github' | 'console'): ProjectDto =>
  ({ slug, displayName: slug, repo: `geeera/${slug}`, archivedAt: null, tracker }) as ProjectDto;

@Component({
  imports: [NewTaskButton],
  template: `<tc-new-task-button #button [slug]="slug()" [compact]="compact()" />{{ button.mayStillShow() }}`,
})
class Host {
  readonly compact = signal(false);
  readonly slug = signal<string | null>('team-console');
}

async function render(
  read: TrackerRead<TrackerSprintDto[]> | Promise<TrackerRead<TrackerSprintDto[]>>,
  projects: ProjectDto[],
  status = signal('ready'),
) {
  const open = vi.fn(async () => null);
  TestBed.configureTestingModule({
    providers: [
      provideConsoleI18n(),
      { provide: PERSISTED_STATE_STORAGE, useValue: memoryPersistedStateStorage() },
      { provide: ItemsApi, useValue: { sprints: async () => read } },
      { provide: ProjectsStore, useValue: { active: signal(projects), status } },
      { provide: QuickTask, useValue: { open } },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  return {
    root,
    open,
    fixture,
    button: () => root.querySelector<HTMLButtonElement>('[data-testid="new-task-open"]'),
  };
}

describe('NewTaskButton (#107)', () => {
  it('shows New task with T on a console-tracker project and opens it on T', async () => {
    const { button, open } = await render({ ok: true, value: [] }, [project('team-console', 'console')]);
    expect(button()?.getAttribute('aria-label')).toBe('Новая задача');
    expect(button()?.getAttribute('aria-keyshortcuts')).toBe('T');

    document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT', key: 't', bubbles: true }));
    expect(open).toHaveBeenCalledWith('team-console');
  });

  it('is hidden for an identity the tracker refuses (the service, a job): 403 on the sprints read', async () => {
    const { button, open } = await render({ ok: false, reason: 'forbidden' }, [
      project('team-console', 'console'),
    ]);
    expect(button()).toBeNull();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT', key: 't', bubbles: true }));
    expect(open).not.toHaveBeenCalled();
  });

  // #1699: an entry that appeared after the header had measured its row stood on a second row for a frame or two.
  it('holds its place, unseen and inert, until the probe answers', async () => {
    let answer: (read: TrackerRead<TrackerSprintDto[]>) => void = () => undefined;
    const pending = new Promise<TrackerRead<TrackerSprintDto[]>>((resolve) => (answer = resolve));
    const { button, fixture, open } = await render(pending, [project('team-console', 'console')]);
    expect(button()?.classList.contains('new-task--pending')).toBe(true);
    expect(button()?.hasAttribute('inert')).toBe(true);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT', key: 't', bubbles: true }));
    expect(open).not.toHaveBeenCalled();

    answer({ ok: true, value: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    expect(button()?.classList.contains('new-task--pending')).toBe(false);
    expect(button()?.hasAttribute('inert')).toBe(false);
  });

  // #1733: the phone's bar waits for the entry, and a placeholder there could fold into «Ещё» as a row that does nothing.
  it('holds no place in the phone’s bar, which it tells that it may still show', async () => {
    let answer: (read: TrackerRead<TrackerSprintDto[]>) => void = () => undefined;
    const pending = new Promise<TrackerRead<TrackerSprintDto[]>>((resolve) => (answer = resolve));
    const status = signal('loading');
    const { root, button, fixture } = await render(pending, [project('team-console', 'console')], status);
    fixture.componentInstance.compact.set(true);
    await fixture.whenStable();
    expect(button()).toBeNull();
    expect(root.textContent).toContain('true');

    status.set('ready');
    await fixture.whenStable();
    expect(root.textContent).toContain('true');

    answer({ ok: true, value: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    expect(button()).not.toBeNull();
    expect(root.textContent).toContain('false');
  });

  it('waits for the projects: until they answer, any project may be on the tracker', async () => {
    const status = signal('loading');
    const { root, fixture } = await render({ ok: true, value: [] }, [], status);
    expect(root.textContent).toContain('true');
    status.set('error');
    await fixture.whenStable();
    expect(root.textContent).toContain('false');
  });

  it('gives its place back when the tracker refuses', async () => {
    let answer: (read: TrackerRead<TrackerSprintDto[]>) => void = () => undefined;
    const pending = new Promise<TrackerRead<TrackerSprintDto[]>>((resolve) => (answer = resolve));
    const { button, fixture } = await render(pending, [project('team-console', 'console')]);
    expect(button()).not.toBeNull();
    answer({ ok: false, reason: 'forbidden' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    expect(button()).toBeNull();
  });

  it('is hidden on a project still on GitHub', async () => {
    const { button } = await render({ ok: true, value: [] }, [project('team-console', 'github')]);
    expect(button()).toBeNull();
  });

  it('carries the draft dot and says so in its name while a draft waits', async () => {
    const { button, fixture } = await render({ ok: true, value: [] }, [project('team-console', 'console')]);
    TestBed.inject(PersistedStateStore).setQuickTaskDraft({
      slug: 'team-console',
      title: 'Half a thought',
      body: '',
      kind: 'feature',
      sprintTarget: 'next',
      idempotencyKey: 'key-123456',
      savedAt: '2030-01-01T10:00:00Z',
    });
    await fixture.whenStable();
    expect(button()?.querySelector('.tc-draft-dot')).not.toBeNull();
    expect(button()?.getAttribute('aria-label')).toBe('Новая задача, есть черновик');
  });
});
