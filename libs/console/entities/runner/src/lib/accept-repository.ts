import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { CopyCode } from '@console/shared/ui';
import { acceptRepositoryCommandOf } from '@shared/contracts';
import type { RunnerPlatform } from './runner-host';

const SYSTEMS: readonly { readonly platform: RunnerPlatform; readonly os: string }[] = [
  { platform: 'mac', os: 'macOS' },
  { platform: 'linux', os: 'Linux' },
];

/**
 * What the computer's admin runs so that its runner takes the project's repository (#1612): one command, or one per
 * system where the runner is not known. Nothing for a name the command could not carry safely.
 */
@Component({
  selector: 'tc-accept-repository',
  imports: [CopyCode, TranslocoPipe],
  template: `
    @if (commands().length > 0) {
      <dl class="accept-repository" data-testid="accept-repository">
        @for (command of commands(); track command.os) {
          <div>
            <dt>{{ 'runners.acceptRepository.command' | transloco: { os: command.os } }}</dt>
            <dd>
              <tc-copy-code
                [code]="command.code"
                [ariaLabel]="'runners.acceptRepository.copyAria' | transloco: { os: command.os }"
                [copyLabel]="'runners.enrol.copy' | transloco"
                [copiedLabel]="'runners.enrol.copied' | transloco"
                [failedNote]="'runners.enrol.copyFailed' | transloco"
              />
            </dd>
          </div>
        }
      </dl>
    }
  `,
  styles: `
    .accept-repository {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      margin: 0;
    }

    .accept-repository dt {
      font-size: var(--fs-sm);
      color: var(--text-2);
    }

    .accept-repository dd {
      margin: 0;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AcceptRepository {
  readonly slug = input.required<string>();
  /** `owner/name`, as the console links it now. */
  readonly repo = input.required<string>();
  /** The runner's system where it is known. */
  readonly platform = input<RunnerPlatform | null>(null);

  protected readonly commands = computed(() =>
    SYSTEMS.filter(({ platform }) => this.platform() === null || this.platform() === platform).flatMap(
      ({ platform, os }) => {
        const code = acceptRepositoryCommandOf(platform, this.slug(), this.repo());
        return code === null ? [] : [{ os, code }];
      },
    ),
  );
}
