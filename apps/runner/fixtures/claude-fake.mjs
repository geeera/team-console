#!/usr/bin/env node
// A stand-in for `claude -p … --output-format stream-json` (architect note on #468, decision 13). The first item number
// in the prompt picks the scenario, so a spec chooses one through Run now's `items` and nothing else reaches the job.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';

const args = process.argv.slice(2);
// The runner check (#1059): `claude --version`, in the CLI's own output shape.
if (args.length === 1 && args[0] === '--version') {
  process.stdout.write('2.1.325 (Claude Code)\n');
  process.exit(0);
}
const flag = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const prompt = flag('-p') ?? '';
// A `review` job names no items (#1104): without one, its scenario is the skill it was launched for.
const REVIEW = 11;
// A `chat` job names no items either (#1616): it reads the owner's messages and replies, both on the job's socket.
const CHAT = 25;
const CHAT_TWO_READS = 26;
const CHAT_FILE_READ = 27;
// The context watcher's scenarios (#1320): a session that grows past the spec's 50k limit, then its handoff turn
// (`--resume`, which names no item: the scenario is kept in the job's HOME) and the fresh session after it.
// `noToolResult` grows the same way on a stream that carries no main-loop tool-result line (S1 follow-up).
const CONTEXT = { restart: 12, noMarker: 13, handoffHangs: 14, alwaysGrows: 15, noToolResult: 19 };
// The stall watcher's scenarios (#1320 S2), each judged as an `orchestrate` step by its `next:` last line: a step that
// never writes the line, one that writes it after the first nudge, and one that goes silent until it is killed.
const STALL = { noMarker: 16, recovers: 17, silent: 18 };
// The usage-window scenarios (#1326 S1): `rate_limit_event` lines as the spike saw them (CLI 2.1.322). `report` sends
// a reading, the same one again, a changed one, and one more just before its result; `rejected` hits the 5-hour limit
// with a structured reset and limit text that names none.
const LIMITS = { report: 20, rejected: 21 };
// Unix seconds, as the CLI sends them; on the real clock, since the console bounds a reset to the next 8 days.
const LIMIT_RESET_5H = Math.floor(Date.now() / 1000) + 3 * 3600;
const LIMIT_RESET_7D = Math.floor(Date.now() / 1000) + 4 * 24 * 3600;
// A refused request as CLI 2.1.326 writes it (#1555), after a turn that said something.
const API_ERROR = 28;
const home = process.env.HOME ?? '';
const resume = flag('--resume');
const scenarioFile = join(home, '.fake-scenario');
const item = /#(\d+)/.exec(prompt)?.[1];
const scenario =
  resume !== undefined && existsSync(scenarioFile)
    ? Number(readFileSync(scenarioFile, 'utf8'))
    : item !== undefined
      ? Number(item)
      : prompt.includes('skill `review`')
        ? REVIEW
        : prompt.includes('skill `pm-chat`')
          ? CHAT
          : 1;
const pluginRoot = /at (\/\S+) \(read-only\)/.exec(prompt)?.[1] ?? '';
const sessionId = resume ?? randomUUID();
const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const say = (text) => out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const result = (text, extra = {}) =>
  out({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    total_cost_usd: 0.0123,
    modelUsage: {
      'claude-opus-5-5': {
        inputTokens: 12,
        outputTokens: 340,
        cacheReadInputTokens: 5600,
        cacheCreationInputTokens: 78,
        webSearchRequests: 0,
        costUSD: 0.0123,
      },
    },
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

out({
  type: 'system',
  subtype: 'init',
  session_id: sessionId,
  model: flag('--model'),
  settings: flag('--settings') !== undefined,
});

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
  case API_ERROR: {
    say('The picture shows an invoice.');
    const error = {
      is_api_error_message: true,
      api_error_status: 400,
      api_error_type: 'invalid_request_error',
    };
    out({
      type: 'assistant',
      message: { model: '<synthetic>', content: [{ type: 'text', text: 'Credit balance is too low' }] },
      error: 'billing_error',
      ...error,
    });
    result('Credit balance is too low', { is_error: true, ...error });
    process.exitCode = 1;
    break;
  }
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
  case CHAT_TWO_READS:
    await viaSocket('GET', `/api/v1/projects/${process.env.TC_PROJECT}/chat/unanswered`);
    await viaSocket('GET', `/api/v1/projects/${process.env.TC_PROJECT}/chat/unanswered`);
    result('Read twice.');
    break;
  case CHAT_FILE_READ:
    await viaSocket('GET', `/api/v1/projects/${process.env.TC_PROJECT}/chat/unanswered`);
    await viaSocket(
      'GET',
      `/api/v1/projects/${process.env.TC_PROJECT}/attachments/${process.env.TC_JOB_ID}/content`,
    );
    result('Read a message and a file.');
    break;
  case CHAT:
    await chat();
    break;
  case CONTEXT.restart:
  case CONTEXT.noMarker:
  case CONTEXT.handoffHangs:
  case CONTEXT.alwaysGrows:
  case CONTEXT.noToolResult:
    await contextScenario();
    break;
  case STALL.noMarker:
  case STALL.recovers:
  case STALL.silent:
    stallScenario();
    break;
  case LIMITS.report:
    await limitsScenario();
    break;
  case LIMITS.rejected: {
    rateLimitEvent('rejected', 1, LIMIT_RESET_5H);
    out({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: "You've hit your limit · resets 5pm",
      total_cost_usd: 0.01,
      num_turns: 1,
    });
    process.exitCode = 1;
    break;
  }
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

/** The chat scenario (#1616). It exits 0 even when the console refused it, as a real session that gave up does. */
async function chat() {
  const base = `/api/v1/projects/${process.env.TC_PROJECT}/chat`;
  const unanswered = await viaSocket('GET', `${base}/unanswered`);
  if (unanswered.status !== 200) {
    result(`could not read the chat: ${String(unanswered.status)} ${slugOf(unanswered.body?.type)}`);
    return;
  }
  const text = `You asked: ${unanswered.body.messages.map((message) => message.body).join(' / ')}`;
  const sent = await viaSocket('POST', `${base}/replies`, {
    body: text,
    clientKey: createHash('sha256')
      .update(`${process.env.TC_JOB_ID}:${text}`, 'utf8')
      .digest('hex')
      .slice(0, 32),
  });
  result(
    sent.status === 201 ? 'Replied.' : `could not reply: ${String(sent.status)} ${slugOf(sent.body?.type)}`,
  );
}

/** A main-loop assistant message with the request size `tokens` (all of it read from the cache, as on a long run). */
function grew(id, tokens, content = [{ type: 'text', text: `at ${String(tokens)} tokens` }]) {
  out({
    type: 'assistant',
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      id,
      content,
      usage: {
        input_tokens: 10,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: tokens - 10,
        output_tokens: 1,
      },
    },
  });
}

/**
 * #1320: the first session grows past the limit, asks for a tool and prints its result, then waits to be killed (and
 * ends by itself after a few seconds where nothing kills it: the cap, `container`). The handoff turn writes the state
 * (with a planted secret the runner must redact), or no marker, or hangs. The fresh session reports what it was given.
 */
async function contextScenario() {
  if (resume !== undefined) {
    if (scenario === CONTEXT.handoffHangs) {
      setInterval(() => undefined, 1000);
      return;
    }
    say(`writing the handoff, which mentions ${planted[2]}`);
    const text =
      scenario === CONTEXT.noMarker
        ? 'I could not finish the handoff.'
        : `## Scope and status\nWorking on #${String(scenario)} with ${planted[2]} at hand.\n\n## Queue\n- the tests\n\nhandoff: complete`;
    result(text, { session_id: sessionId, total_cost_usd: 0.05 });
    return;
  }
  writeFileSync(scenarioFile, String(scenario));
  const restarted = prompt.split('\n').at(-1)?.includes('TC_HANDOFF_FILE') === true;
  if (restarted && scenario !== CONTEXT.alwaysGrows) {
    const file = process.env.TC_HANDOFF_FILE ?? '';
    const content = existsSync(file) ? readFileSync(file, 'utf8') : '';
    grew('msg_fresh', 1_000);
    result(
      JSON.stringify({
        resume: flag('--resume') ?? null,
        lastLine: prompt.split('\n').at(-1),
        handoffFile: file,
        hasSecret: content.includes(planted[2]),
        redacted: content.includes('[redacted:'),
        complete: content.trimEnd().endsWith('handoff: complete'),
        fallback: content.includes('wrote no handoff'),
      }),
      {
        session_id: sessionId,
        total_cost_usd: 0.02,
        usage: {
          input_tokens: 100,
          output_tokens: 50,
          cache_read_input_tokens: 1_000,
          cache_creation_input_tokens: 0,
        },
      },
    );
    return;
  }
  grew('msg_1', 30_000);
  out({
    type: 'system',
    subtype: 'compact_boundary',
    session_id: sessionId,
    compact_metadata: { trigger: 'auto', pre_tokens: 31_000 },
  });
  // A subagent's own context counts for nothing.
  out({
    type: 'assistant',
    session_id: sessionId,
    parent_tool_use_id: 'toolu_sub',
    message: { id: 'msg_sub', content: [], usage: { input_tokens: 900_000, output_tokens: 1 } },
  });
  grew('msg_2', 45_000);
  grew('msg_3', 60_000, [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }]);
  if (scenario === CONTEXT.noToolResult) {
    // No tool-result line: the next main-loop message, text only, says the tool returned and none runs now.
    grew('msg_4', 61_000);
  } else {
    out({
      type: 'user',
      session_id: sessionId,
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'README.md' }],
      },
    });
  }
  await new Promise((done) => setTimeout(done, 4_000));
  result('Finished without a restart.', { session_id: sessionId });
}

/**
 * #1320 S2: an `orchestrate` step's turns. The first launch keeps the scenario in the job's HOME for the resumed
 * nudges. `noMarker` never ends on `next:`; `recovers` does on its first nudge; `silent` prints one line and hangs until
 * it is killed, and its resumed turn finishes with the line.
 */
function stallScenario() {
  if (resume === undefined) {
    writeFileSync(scenarioFile, String(scenario));
    if (scenario === STALL.silent) {
      say('running the test suite');
      setInterval(() => undefined, 1000);
      return;
    }
    result('Waiting for CI on the open pull request.', { session_id: sessionId });
    return;
  }
  if (scenario === STALL.noMarker) {
    result('CI is still running.', { session_id: sessionId });
    return;
  }
  result('CI passed; the review is requested.\nnext: review', { session_id: sessionId });
}

/** #1326: one `rate_limit_event` of the 5-hour window with the `@internal` per-window block. */
function rateLimitEvent(status, fiveHour, reset5h) {
  out({
    type: 'rate_limit_event',
    session_id: sessionId,
    rate_limit_info: {
      status,
      resetsAt: reset5h,
      rateLimitType: 'five_hour',
      utilization: fiveHour,
      overageStatus: 'allowed',
      unifiedWindows: {
        five_hour: { utilization: fiveHour, resetsAt: reset5h, status, surpassedThreshold: 0.8 },
        seven_day: { utilization: 0.3, resetsAt: LIMIT_RESET_7D, status: 'allowed' },
      },
    },
  });
}

/** #1326: readings that change, repeat and arrive just before the result; paced so each change gets its own beat. */
async function limitsScenario() {
  const pause = () => new Promise((done) => setTimeout(done, 300));
  rateLimitEvent('allowed', 0.42, LIMIT_RESET_5H);
  say('working');
  await pause();
  rateLimitEvent('allowed', 0.42, LIMIT_RESET_5H);
  await pause();
  rateLimitEvent('allowed_warning', 0.81, LIMIT_RESET_5H);
  await pause();
  rateLimitEvent('allowed_warning', 0.85, LIMIT_RESET_5H);
  result('Done: nothing to do');
}
