import { signal } from '@angular/core';
import { runnerFixture, type RunnerHelp } from '@console/entities/runner';
import { DIALOG_DATA, DialogRef } from '@console/shared/ui';
import type { RunnerDto, RunnerReleaseDto } from '@shared/contracts';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { RunnerHelpDialog, type RunnerHelpDialogData } from './runner-help-dialog';
import { RunnerHelpState } from './runner-help-state';
import { type HelpView } from './runner-help-view';

/**
 * The runner help's own views (#1552 UX §4), one story per state the owner can meet. The reused dialogs (the
 * add-runner wizard, the runner check, the projects picker) have their stories beside them.
 */
const meta: Meta<RunnerHelpDialog> = {
  title: 'Widgets/Runner help/Dialog',
  component: RunnerHelpDialog,
};

export default meta;
type Story = StoryObj<RunnerHelpDialog>;

const RELEASE: RunnerReleaseDto = { version: '0.2.0', minimumVersion: '0.2.0' };
const MINUTES_AGO = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const OLD_MAC = runnerFixture({ belowMinimum: true, version: '0.1.0', lastSeenAt: MINUTES_AGO(2) });
const LINUX = runnerFixture({
  name: 'VPS',
  isolation: 'container',
  host: { os: 'linux', arch: 'x64', hostname: 'vps' },
  online: false,
  lastSeenAt: MINUTES_AGO(42),
});

function helpStory(
  view: HelpView,
  options: { release?: RunnerReleaseDto; help?: RunnerHelp | null } = {},
): Story {
  const subject: RunnerDto | null = view.kind === 'changed' ? null : view.subject;
  const help: RunnerHelp | null =
    options.help !== undefined
      ? options.help
      : view.kind === 'outdated' || view.kind === 'offline'
        ? { kind: view.kind, subject: view.subject, others: view.others }
        : null;
  const data: RunnerHelpDialogData = { view, title: signal('') };
  return {
    decorators: [
      moduleMetadata({
        providers: [
          { provide: DIALOG_DATA, useValue: data },
          { provide: DialogRef, useValue: { close: () => undefined } },
          {
            provide: RunnerHelpState,
            useValue: {
              help: signal(help),
              runners: {
                release: signal(options.release ?? RELEASE),
                runners: signal(subject === null ? [] : [subject]),
                refresh: async () => true,
              },
            },
          },
        ],
      }),
    ],
    render: () => ({
      template: `<div style="max-width: var(--sheet-dialog-w); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4)"><h2>{{ title() }}</h2><tc-runner-help-dialog /></div>`,
      props: { title: data.title },
    }),
  };
}

/** Below the minimum on a Mac that still starts with Homebrew's node: the service move in three blocks. */
export const OutdatedMacOld = helpStory({ kind: 'outdated', subject: OLD_MAC, others: 1 });

/** Below the minimum on a Mac that ships its own node: a plain restart. */
export const OutdatedMac = helpStory(
  { kind: 'outdated', subject: runnerFixture({ belowMinimum: true, version: '0.2.0' }), others: 0 },
  { release: { version: '0.3.0', minimumVersion: '0.3.0' } },
);

/** A processor the runner did not report: the wizard's choice. */
export const OutdatedUnknownArch = helpStory({
  kind: 'outdated',
  subject: { ...OLD_MAC, host: { ...OLD_MAC.host, arch: 'unknown' } },
  others: 0,
});

/** The console does not know the current release: the runbook alone. */
export const OutdatedUnknownRelease = helpStory(
  { kind: 'outdated', subject: OLD_MAC, others: 0 },
  { release: { version: null, minimumVersion: '0.2.0' } },
);

/** Linux: two runbook links by how the runner was installed. */
export const OutdatedLinux = helpStory({
  kind: 'outdated',
  subject: { ...LINUX, online: true, belowMinimum: true, version: '0.1.0' },
  others: 0,
});

/** Offline on a Mac: since when, the reasons, four steps. */
export const OfflineMac = helpStory({
  kind: 'offline',
  subject: runnerFixture({ online: false, lastSeenAt: MINUTES_AGO(95) }),
  others: 2,
});

/** Offline on Linux: three steps. */
export const OfflineLinux = helpStory({ kind: 'offline', subject: LINUX, others: 0 });

/** Enrolled but never reported in. */
export const OfflineNeverSeen = helpStory({
  kind: 'offline',
  subject: runnerFixture({ online: false, lastSeenAt: null }),
  others: 0,
});

/** D3: an all-projects runner that serves none, because the projects are another owner's. */
export const NoProjectsHeld = helpStory({
  kind: 'held',
  subject: runnerFixture({ projectScope: 'all', allowedProjects: [], servedProjects: [] }),
  others: 0,
});

/** The problem went away while the dialog was open. */
export const Fixed = helpStory({ kind: 'fixed', subject: runnerFixture() }, { help: { kind: 'healthy' } });

/** Another problem with its own dialog appeared while this one was open. */
export const Changed = helpStory({ kind: 'changed', problem: 'sign-in' });
