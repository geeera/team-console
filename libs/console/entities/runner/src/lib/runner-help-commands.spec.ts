import {
  hasSelfCheck,
  LINUX_OFFLINE_STEPS,
  macArchOf,
  macOfflineStepsOf,
  macUpdateStepsOf,
  type HelpStep,
} from './runner-help-commands';

const codesOf = (steps: readonly HelpStep[] | null): (readonly string[])[] =>
  (steps ?? []).map((step) => step.commands.map((command) => command.code));

const verify = (tarball: string, version: string): string =>
  `gh attestation verify ${tarball} --hostname github.com --repo geeera/team-console ` +
  `--signer-workflow github.com/geeera/team-console/.github/workflows/release-runner.yml ` +
  `--source-ref refs/tags/v${version} --cert-oidc-issuer https://token.actions.githubusercontent.com ` +
  `--predicate-type https://slsa.dev/provenance/v1 --deny-self-hosted-runners`;

describe('runner help commands (#1552)', () => {
  it('builds the 0.1.0 → 0.2.0 update on Apple silicon, the service moved off Homebrew’s node', () => {
    const tarball = 'team-console-runner-0.2.0-darwin-arm64.tar.gz';
    const steps = macUpdateStepsOf('0.2.0', 'arm64', '0.1.0');
    expect(steps?.map((step) => step.id)).toEqual(['download', 'unpack', 'moveService', 'check']);
    expect(codesOf(steps)).toEqual([
      [
        `cd "$(mktemp -d)" && gh release download v0.2.0 --repo geeera/team-console --pattern '${tarball}' ` +
          `--pattern SHA256SUMS && ${verify(tarball, '0.2.0')} && grep ' ${tarball}$' SHA256SUMS | shasum -a 256 -c`,
      ],
      [
        `${verify(tarball, '0.2.0')} && grep ' ${tarball}$' SHA256SUMS | shasum -a 256 -c && ` +
          `sudo tar -xzf ${tarball} --no-same-owner -C /usr/local/lib/team-console-runner && ` +
          'sudo /usr/local/lib/team-console-runner/bin/team-console-runner version',
      ],
      [
        'sudo /usr/local/lib/team-console-runner/bin/team-console-runner install --backend user --dry-run',
        'sudo /usr/local/lib/team-console-runner/bin/team-console-runner install --backend user --yes && ' +
          '{ sudo launchctl bootout system/com.team-console.runner; sleep 5; ' +
          'sudo launchctl bootstrap system /Library/LaunchDaemons/com.team-console.runner.plist; }',
        'sudo launchctl bootstrap system /Library/LaunchDaemons/com.team-console.runner.plist',
      ],
      ['sudo /usr/local/lib/team-console-runner/bin/team-console-runner self-check'],
    ]);
  });

  it('builds the same update for an Intel Mac with the x64 tarball', () => {
    const tarball = 'team-console-runner-0.2.0-darwin-x64.tar.gz';
    const [download, unpack] = codesOf(macUpdateStepsOf('0.2.0', 'x64', '0.1.0'));
    expect(download?.[0]).toContain(`--pattern '${tarball}'`);
    expect(download?.[0]).toContain(verify(tarball, '0.2.0'));
    expect(download?.[0]).toContain(`grep ' ${tarball}$' SHA256SUMS`);
    expect(unpack?.[0]).toContain(`sudo tar -xzf ${tarball} `);
    expect(unpack?.[0]).toContain(verify(tarball, '0.2.0'));
    expect(download?.[0]).not.toContain('arm64');
  });

  it('restarts the service with kickstart from a runner that already bundles node', () => {
    const steps = macUpdateStepsOf('0.3.0', 'arm64', '0.2.0');
    expect(steps?.map((step) => step.id)).toEqual(['download', 'unpack', 'restartService', 'check']);
    expect(codesOf(steps)[2]).toEqual(['sudo launchctl kickstart -k system/com.team-console.runner']);
    expect(codesOf(steps)[0]?.[0]).toContain('gh release download v0.3.0 ');
  });

  it('builds nothing for a release that is not a version a command may carry', () => {
    for (const release of [null, '', '0.2', 'v0.2.0', '0.2.0; rm -rf /', '0.2.0 && echo', '0.2.0+build']) {
      expect(macUpdateStepsOf(release, 'arm64', '0.1.0')).toBeNull();
    }
  });

  it('takes only an allow-listed processor from the runner’s report', () => {
    expect(macArchOf('arm64')).toBe('arm64');
    expect(macArchOf('x64')).toBe('x64');
    for (const arch of ['x86_64', 'aarch64', 'ia32', 'arm64; ls', '']) {
      expect(macArchOf(arch)).toBeNull();
    }
  });

  it('builds the offline steps for a Mac, with self-check only from 0.2.0', () => {
    expect(codesOf(macOfflineStepsOf('0.2.0'))).toEqual([
      ["sudo launchctl print system/com.team-console.runner | grep -E 'state =|last exit'"],
      ['sudo tail -n 30 /Users/_tcrunner/logs/runner.log'],
      [
        'sudo launchctl kickstart -k system/com.team-console.runner',
        'sudo launchctl bootstrap system /Library/LaunchDaemons/com.team-console.runner.plist',
      ],
      ['sudo /usr/local/lib/team-console-runner/bin/team-console-runner self-check'],
    ]);
    expect(macOfflineStepsOf('0.1.0').map((step) => step.id)).toEqual(['status', 'log', 'restartService']);
    expect(macOfflineStepsOf('main').map((step) => step.id)).not.toContain('check');
    expect(hasSelfCheck('0.2.0-rc.1')).toBe(false);
    expect(hasSelfCheck('1.0.0')).toBe(true);
  });

  it('builds the offline steps for Linux from the one command’s units', () => {
    expect(codesOf(LINUX_OFFLINE_STEPS)).toEqual([
      ['sudo systemctl status team-console-runner.service team-console-runner-podman.service'],
      ['sudo journalctl -u team-console-runner.service'],
      ['sudo systemctl restart team-console-runner.service'],
    ]);
  });

  it('never reaches sudo tar in a block without the attestation and the checksum earlier in that same chain', () => {
    const blocks = (['arm64', 'x64'] as const).flatMap((arch) =>
      ['0.1.0', '0.2.0', '0.3.1'].flatMap((current) =>
        codesOf(macUpdateStepsOf('0.3.1', arch, current)).flat(),
      ),
    );
    const unpacking = blocks.filter((block) => block.includes('sudo tar'));
    expect(unpacking.length).toBeGreaterThan(0);
    for (const block of blocks) {
      const links = block.split(' && ');
      const tarAt = links.findIndex((link) => link.startsWith('sudo tar'));
      if (tarAt === -1) {
        continue;
      }
      // `;`, `||` or a newline would let the tar run after a failed check.
      expect(block).not.toMatch(/;|\|\||\n/);
      const before = links.slice(0, tarAt);
      const tarball = links[tarAt]?.split(' ')[3] ?? '';
      expect(before.some((link) => link.startsWith(`gh attestation verify ${tarball} `))).toBe(true);
      expect(before).toContain(`grep ' ${tarball}$' SHA256SUMS | shasum -a 256 -c`);
    }
  });
});
