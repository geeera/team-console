import { hostExec, type Exec } from '../host/exec';
import type {
  CheckLaunchSpec,
  IsolationBackend,
  JobContext,
  LaunchSpec,
  RunningJob,
  RunningProcess,
  Sandbox,
} from './backend';
import { NoneBackend } from './none';

/**
 * The `actions-ephemeral` backend (#669; architect note on #573, ADR 0008 decision 7(a′)): one job on a GitHub-hosted
 * VM that GitHub discards after the run, so the VM is the isolation boundary and the process model is `none`'s — the
 * job as the runner's own user, its own process group, the sandbox swept. The rest of the sandbox is the same as on
 * every backend, applied by the job loop: a fresh HOME/TMPDIR/clone under `$RUNNER_TEMP/tc`, the env built from
 * nothing, the git-config refusals, the managed settings with every hook off. Only an OIDC exchange names this
 * backend; `enrol` never offers it.
 */
export class ActionsEphemeralBackend implements IsolationBackend {
  readonly kind = 'actions-ephemeral' as const;
  private readonly none: NoneBackend;

  constructor(home: string, exec: Exec = hostExec) {
    this.none = new NoneBackend(home, exec);
  }

  async preflight(keep?: ReadonlySet<string>): Promise<void> {
    await this.none.preflight(keep);
  }

  async prepare(job: JobContext): Promise<Sandbox> {
    return await this.none.prepare(job);
  }

  async open(sandbox: Sandbox): Promise<void> {
    await this.none.open(sandbox);
  }

  async launch(sandbox: Sandbox, spec: LaunchSpec): Promise<RunningJob> {
    return await this.none.launch(sandbox, spec);
  }

  /** `none`'s: the CLI-floor probe of a listed kind (#1567) runs as the job would, on this VM. */
  async launchCheck(sandbox: Sandbox, spec: CheckLaunchSpec): Promise<RunningProcess> {
    return await this.none.launchCheck(sandbox, spec);
  }

  async kill(running: RunningProcess): Promise<void> {
    await this.none.kill(running);
  }

  async cleanup(sandbox: Sandbox): Promise<void> {
    await this.none.cleanup(sandbox);
  }
}
