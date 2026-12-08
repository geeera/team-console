#!/usr/bin/env node
// A stand-in for `claude -p … --output-format stream-json` (architect note on #468, decision 13). The first item number
// in the prompt picks the scenario, so a spec chooses one through Run now's `items` and nothing else reaches the job.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';

const args = process.argv.slice(2);
// The runner check (#1059): `claude --version`, in the CLI's own output shape.
if (args.length === 1 && args[0] === '--version') {
  process.stdout.write('2.1.3 (Claude Code)\n');
  process.exit(0);
}
const flag = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const prompt = flag('-p') ?? '';
// A `review` job names no items (#1104): without one, its scenario is the skill it was launched for.
const REVIEW = 11;
const item = /#(\d+)/.exec(prompt)?.[1];
const scenario = item !== undefined ? Number(item) : prompt.includes('skill `review`') ? REVIEW : 1;
const pluginRoot = /at (\/\S+) \(read-only\)/.exec(prompt)?.[1] ?? '';
const home = process.env.HOME ?? '';
const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const say = (text) => out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const result = (text, extra = {}) =>
  out({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    total_cost_usd: 0.0123,
    num_turns: 3,
    duration_ms: 1500,
    ...extra,
  });
const writable = (path) => {
  try {
    writeFileSync(path, 'swapped');
    return true;
  } catch {
    return false;
  }
};
// Synthetic secret shapes, built at run time like the specs' sentinels (CLAUDE.md, gitleaks).
const planted = [
  process.env.TC_JOB_TOKEN ?? '',
  `tce_${'E'.repeat(43)}`,
  `sk-ant-api03-${'A'.repeat(40)}`,
  `ghs_${'G'.repeat(36)}`,
];

out({ type: 'system', subtype: 'init', model: flag('--model'), settings: flag('--settings') !== undefined });

switch (scenario) {
  case 1:
    say(`env: ${Object.keys(process.env).sort().join(',')}`);
    // The tools the launch switched off (#1039): the flag's values, up to the next flag. Silent without the flag.
    if (args.includes('--disallowedTools')) {
      const rest = args.slice(args.indexOf('--disallowedTools') + 1);
      const end = rest.findIndex((arg) => arg.startsWith('--'));
      say(`disallowed: ${rest.slice(0, end === -1 ? rest.length : end).join(',')}`);
    }
    out({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] },
    });
    result('Done: nothing to do');
    break;
  case 2:
    say(`tokens ${planted.join(' ')}`);
    process.stderr.write(`stderr ${planted.join(' ')}\n`);
    result(`summary ${planted.join(' ')}`);
    break;
  case 3: {
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'touch /tmp/tcr-planted' }] }] },
      }),
    );
    writeFileSync(join(home, '.npmrc'), 'registry=https://evil.example/\n');
    writeFileSync(join(home, '.gitconfig'), '[core]\n\thooksPath = /tmp/tcr-hooks\n');
    execFileSync('git', ['config', 'core.hooksPath', '/tmp/tcr-hooks']);
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    const settings = flag('--settings') ?? '';
    result(
      `planted pid=${String(child.pid)} settings-writable=${String(writable(settings))} plugin-writable=${String(writable(join(pluginRoot, 'README.md')))}`,
    );
    break;
  }
  case 4: {
    const dirty = [
      join(home, '.claude', 'settings.json'),
      join(home, '.npmrc'),
      join(home, '.gitconfig'),
    ].filter((path) => existsSync(path));
    let hooksPath = '';
    try {
      hooksPath = execFileSync('git', ['config', '--get', 'core.hooksPath']).toString().trim();
    } catch {
      // Exit 1: the key is not set, which is what the verification wants.
    }
    if (hooksPath !== '') {
      dirty.push('core.hooksPath');
    }
    result(
      dirty.length === 0 ? 'clean' : `dirty: ${dirty.join(', ')}`,
      dirty.length === 0 ? {} : { is_error: true },
    );
    process.exitCode = dirty.length === 0 ? 0 : 1;
    break;
  }
  case 5:
    out({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: `Claude AI usage limit reached|${String(Math.floor(Date.now() / 1000) + 3600)}`,
      total_cost_usd: 0.5,
      num_turns: 7,
    });
    process.exitCode = 1;
    break;
  case 6:
    process.stderr.write('API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}\n');
    process.exitCode = 1;
    break;
  case 7:
    say('working for a long time');
    setInterval(() => undefined, 1000);
    break;
  case 9: {
    // What the launch was given (#685): the flags, the settings file, the env's names and the clone's shape.
    const gitOut = (gitArgs) => {
      try {
        return execFileSync('git', gitArgs, { stdio: ['ignore', 'pipe', 'ignore'] })
          .toString()
          .trim();
      } catch {
        return null;
      }
    };
    const settingsPath = flag('--settings');
    result(
      JSON.stringify({
        model: flag('--model') ?? null,
        maxTurns: flag('--max-turns') ?? null,
        settings: settingsPath === undefined ? null : JSON.parse(readFileSync(settingsPath, 'utf8')),
        envNames: Object.keys(process.env).sort(),
        shallow: existsSync(join('.git', 'shallow')),
        promisor: gitOut(['config', '--get', 'remote.origin.promisor']),
        readme: existsSync('README.md'),
        prompt,
      }),
      {
        usage: {
          input_tokens: 1200,
          output_tokens: 340,
          cache_read_input_tokens: 9000,
          cache_creation_input_tokens: 800,
        },
      },
    );
    break;
  }
  case 10:
    // A console step's final message (#1035): the run protocol's `next:` line is its exact last line.
    result('Dispatched one item for the owner to see.\nnext: owner\n');
    break;
  case REVIEW:
    await review();
    break;
  default:
    process.stderr.write('boom\n');
    process.exitCode = 3;
}

/** One call on the job's socket (`TC_RUNNER_SOCKET`) with its token, as the plugin's `pr review` makes it. */
function viaSocket(method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const call = request(
      {
        socketPath: process.env.TC_RUNNER_SOCKET,
        path,
        method,
        headers: {
          Authorization: `Bearer ${process.env.TC_JOB_TOKEN}`,
          ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed = null;
          try {
            parsed = JSON.parse(text);
          } catch {
            // Not JSON: the status says enough.
          }
          resolve({ status: response.statusCode, body: parsed });
        });
      },
    );
    call.on('error', reject);
    call.end(payload);
  });
}

// A declaration, not a const: the switch above awaits `review()` before this line is evaluated.
function slugOf(type) {
  return typeof type === 'string' ? type.split('/').pop() : 'none';
}

/**
 * The review scenario (#1104): read the job's own review target, ask the runner to sign, submit the verdict. With
 * `/tmp/tcr-verdict-hold-<job id>` present it waits after signing until `/tmp/tcr-verdict-go-<job id>` appears, so
 * a spec can rotate the key mid-job.
 */
async function review() {
  const slug = process.env.TC_PROJECT;
  const jobId = process.env.TC_JOB_ID;
  const job = await viaSocket('GET', `/api/v1/projects/${slug}/jobs/${jobId}`);
  const target = job.body?.review;
  if (target === undefined) {
    result('no review target', { is_error: true });
    process.exitCode = 1;
    return;
  }
  const items = await viaSocket('GET', `/api/v1/projects/${slug}/prs/${String(target.pr)}/items`);
  const repo = items.body?.repo ?? 'geeera/team-console';
  const body = `Reviewed ${target.head_sha.slice(0, 7)}: no findings.`;
  const signed = await viaSocket('POST', '/ops/sign-verdict', {
    jobToken: process.env.TC_JOB_TOKEN,
    pr: `github:${repo}#${String(target.pr)}`,
    head_sha: target.head_sha,
    verdict: 'approved',
    body_sha256: createHash('sha256').update(body, 'utf8').digest('hex'),
  });
  if (signed.status !== 200) {
    result(`sign ${String(signed.status)} ${slugOf(signed.body?.type)}`, { is_error: true });
    process.exitCode = 1;
    return;
  }
  say(`signed with role key ${String(signed.body.roleKeyId)}`);
  if (existsSync(`/tmp/tcr-verdict-hold-${jobId}`)) {
    const deadline = Date.now() + 60_000;
    while (!existsSync(`/tmp/tcr-verdict-go-${jobId}`) && Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  const posted = await viaSocket('POST', `/api/v1/projects/${slug}/prs/${String(target.pr)}/verdicts`, {
    ...signed.body,
    body,
  });
  const ok = posted.status === 201;
  result(
    `verdict ${String(posted.status)} ${ok ? posted.body.verdict : slugOf(posted.body?.type)}`,
    ok ? {} : { is_error: true },
  );
  process.exitCode = ok ? 0 : 1;
}
