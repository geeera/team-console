import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { provideConsoleI18n } from '@console/shared/i18n';
import { OpenSheets, Sheet } from '@console/shared/ui';
import { Subject } from 'rxjs';
import { AddProjectLauncher } from './add-project-sheet';

@Component({ selector: 'tc-test-blank', template: '' })
class Blank {}

describe('AddProjectLauncher (#1423 O2)', () => {
  let closed: Subject<unknown>;
  let open: ReturnType<typeof vi.fn>;
  let closeAll: ReturnType<typeof vi.fn>;
  let router: Router;
  let launcher: AddProjectLauncher;

  beforeEach(async () => {
    closed = new Subject<unknown>();
    open = vi.fn(() => ({ closed }));
    closeAll = vi.fn(() => closed.next(undefined));
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        provideRouter([
          { path: 'overview', component: Blank },
          { path: 'settings/projects/:slug', component: Blank },
          { path: 'held', component: Blank, canActivate: [() => false] },
        ]),
        { provide: Sheet, useValue: { open } },
        { provide: OpenSheets, useValue: { closeAll } },
      ],
    });
    router = TestBed.inject(Router);
    launcher = TestBed.inject(AddProjectLauncher);
    await router.navigateByUrl('/overview');
  });

  it('opens one wide sheet however often it is asked', () => {
    launcher.show();
    launcher.show();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]?.[1]).toMatchObject({ width: 'wide' });
    expect(launcher.isOpen).toBe(true);
  });

  it('closes the sheet and every sheet over it when the flow leaves for the setup checklist', async () => {
    launcher.show();
    await router.navigateByUrl('/settings/projects/storify');
    expect(closeAll).toHaveBeenCalledTimes(1);
    expect(launcher.isOpen).toBe(false);
  });

  it('stays open while the address stays on All projects (the fragment being dropped)', async () => {
    launcher.show();
    await router.navigateByUrl('/overview#add-project');
    await router.navigateByUrl('/overview');
    expect(closeAll).not.toHaveBeenCalled();
    expect(launcher.isOpen).toBe(true);
  });

  it('stays open when a guard cancels the navigation, as the owner never left (#1423 S9b)', async () => {
    launcher.show();
    expect(await router.navigateByUrl('/held')).toBe(false);
    expect(closeAll).not.toHaveBeenCalled();
    expect(launcher.isOpen).toBe(true);
  });

  it('stops watching once closed: a later navigation closes nothing', async () => {
    launcher.show();
    closed.next(undefined);
    await router.navigateByUrl('/settings/projects/storify');
    expect(closeAll).not.toHaveBeenCalled();
  });
});
