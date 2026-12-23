import { inject, type EnvironmentProviders } from '@angular/core';
import { provideLazyInitializer } from '@console/shared/platform';

/**
 * Starts the runner help (#1552) with the app. Its controller, dialogs and the runner reads are their own chunk, so the
 * initial bundle carries only this call; the shell's entry reads `RunnerHelpEntry`, which the controller fills in.
 */
export function provideRunnerHelp(): EnvironmentProviders {
  return provideLazyInitializer(async () => {
    const { RunnerHelpController } = await import('./runner-help');
    return () => void inject(RunnerHelpController);
  });
}
