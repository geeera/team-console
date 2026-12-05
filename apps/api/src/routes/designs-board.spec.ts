import {
  DESIGN_BOARD_DOC_FEATURES,
  isProblemDetails,
  problemSlugOf,
  type DesignBoardDto,
  type DesignManifestDto,
} from '@shared/contracts';
import { MemoryReadCache } from '@worker/github';
import { ApiGitHub } from '../github';
import { fetchApi } from '../testing/access-kit';
import {
  json,
  localEnv,
  resetProjects,
  seedProject,
  stubGitHub,
  type StubGitHub,
} from '../testing/github-kit';
import { issue, pull } from '../testing/read-model-kit';
import { seedSessionUser, sendAsSession } from '../testing/session-kit';
import {
  jobActor,
  seedItem,
  seedPrLink,
  seedPullRequest,
  seedTrackerProject,
  send,
} from '../testing/tracker-kit';

// #780 S4 through the routes in workerd: `GET …/designs/board` from one default-branch tree read plus the awaiting
// features' design PR heads, its caps and fallbacks, and `GET …/designs/:issue` with the round's live document.

const REPO = 'geeera/team-console';
const DEV_SHA = '2'.repeat(40);
const PR_SHA = '1'.repeat(40);
const AWAITING = 8010;
const LIVE = 8011;
const FOLDER_ONLY = 8012;
const RAW = 'application/vnd.github.raw+json';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const text = (value: string) => new TextEncoder().encode(value);

function designDoc(issueNumber: number, round: string, component = 'Button'): string {
  return JSON.stringify({
    schema: 'tc-design/v1',
    issue: issueNumber,
    round,
    title: 'Холст',
    picked: 'night',
    frames: [
      {
        id: 'f-mac',
        name: 'Идёт прогон',
        state: 'running',
        device: 'mac',
        themes: ['dark'],
        variant: 'night',
        root: {
          id: 'n1',
          type: 'stack',
          layout: {
            dir: 'col',
            gap: 'space-6',
            pad: 'space-8',
            align: 'stretch',
            justify: 'start',
            wrap: false,
            grow: false,
            surface: 'none',
          },
          children: [{ id: 'n2', type: 'component', component, props: {} }],
        },
      },
    ],
  });
}

type Files = Readonly<Record<string, Uint8Array>>;

const LIVE_DIR = `docs/design/${String(LIVE)}-graph`;
const DEV_FILES: Files = {
  [`docs/design/${String(AWAITING)}-canvas/v1/mac-01-board.png`]: PNG,
  [`${LIVE_DIR}/mac-01-running-dark.png`]: PNG,
  [`${LIVE_DIR}/phone-01-375-running.png`]: PNG,
  [`${LIVE_DIR}/screens.json`]: text(
    JSON.stringify([{ file: 'phone-01-375-running.png', title: 'Прогон', state: 'running', theme: 'light' }]),
  ),
  [`${LIVE_DIR}/v2/design.json`]: text(designDoc(LIVE, 'v2')),
  [`${LIVE_DIR}/v2/night-mac-01.png`]: PNG,
  [`${LIVE_DIR}/v3/design.json`]: text(designDoc(LIVE, 'v3', 'Marquee')),
  [`docs/design/${String(FOLDER_ONLY)}-folder/02-board.png`]: PNG,
  [`docs/design/${String(FOLDER_ONLY)}-folder/wireframe.html`]: text('<!doctype html>'),
  'docs/decisions/0010-canvas.md': text(
    `# Canvas\n\nFor #${String(LIVE)} and #${String(AWAITING)}, not #5.\n`,
  ),
  'docs/decisions/0001-stack.md': text('# Stack\n'),
  'docs/decisions/README.md': text('# Decisions\n'),
};
const PR_FILES: Files = {
  ...DEV_FILES,
  [`docs/design/${String(AWAITING)}-canvas/v2/design.json`]: text(designDoc(AWAITING, 'v2')),
  [`docs/design/${String(AWAITING)}-canvas/v2/mac-01-board.png`]: PNG,
};

const ISSUES: Readonly<Record<string, readonly Record<string, unknown>[]>> = {
  'design:awaiting-approval': [issue(AWAITING, ['design:awaiting-approval'], { title: 'Холст артефактов' })],
  'design:approved': [issue(LIVE, ['design:approved'], { title: 'Команда как схема', state: 'closed' })],
  'ux-spec': [],
};

interface World {
  readonly dev?: Files;
  readonly pr?: Files;
  readonly pulls?: readonly Record<string, unknown>[];
  readonly truncated?: boolean;
  readonly issues?: Readonly<Record<string, readonly Record<string, unknown>[]>>;
  /** Blob paths GitHub refuses with a 500. */
  readonly failing?: readonly string[];
}

function shaOf(path: string): string {
  let hash = 0;
  for (const char of path) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return hash.toString(16).padStart(8, '0').repeat(5);
}

function setup(world: World = {}): { github: ApiGitHub; stub: StubGitHub } {
  const dev = world.dev ?? DEV_FILES;
  const trees: Readonly<Record<string, Files>> = { [DEV_SHA]: dev, [PR_SHA]: world.pr ?? PR_FILES };
  const blobs = new Map<string, { path: string; bytes: Uint8Array }>();
  for (const files of Object.values(trees)) {
    for (const [path, bytes] of Object.entries(files)) {
      blobs.set(shaOf(path + String(bytes.byteLength)), { path, bytes });
    }
  }
  const pulls = world.pulls ?? [
    pull(176, PR_SHA, {
      body: `Closes #${String(AWAITING)}`,
      head: { sha: PR_SHA, repo: { full_name: REPO } },
    }),
  ];
  const stub = stubGitHub((call) => {
    const path = call.url.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, '');
    if (path === '') {
      return json(200, { default_branch: 'dev' });
    }
    if (path === '/branches/dev') {
      return json(200, { name: 'dev', commit: { sha: DEV_SHA } });
    }
    if (path === '/pulls') {
      return json(200, pulls);
    }
    if (path === '/issues') {
      return json(200, (world.issues ?? ISSUES)[call.url.searchParams.get('labels') ?? ''] ?? []);
    }
    const tree = /^\/git\/trees\/([0-9a-f]{40})$/.exec(path);
    const files = tree === null ? undefined : trees[tree[1] ?? ''];
    if (files !== undefined) {
      return json(200, {
        truncated: world.truncated === true,
        tree: Object.entries(files).map(([file, bytes]) => ({
          path: file,
          type: 'blob',
          sha: shaOf(file + String(bytes.byteLength)),
          size: bytes.byteLength,
        })),
      });
    }
    const blob = /^\/git\/blobs\/([0-9a-f]{40})$/.exec(path);
    const found = blob === null ? undefined : blobs.get(blob[1] ?? '');
    if (found !== undefined && call.headers.get('accept') === RAW) {
      if (world.failing?.includes(found.path) === true) {
        return json(500, { message: 'boom' });
      }
      return new Response(found.bytes, { status: 200 });
    }
    return json(404, { message: 'Not Found' });
  });
  return { stub, github: new ApiGitHub({ fetch: stub.fetch, readCache: new MemoryReadCache() }) };
}

async function board(github: ApiGitHub, slug = 'tc'): Promise<Response> {
  return fetchApi(`/api/v1/projects/${slug}/designs/board`, localEnv(), { github });
}

async function problemSlug(response: Response): Promise<string | null> {
  const body: unknown = await response.json();
  return isProblemDetails(body) ? problemSlugOf(body.type) : null;
}

const blobReads = (stub: StubGitHub) =>
  stub.reads().filter((call) => call.url.pathname.includes('/git/blobs/'));

// Once: the console-tracker cases leave items and pull requests that a reset of the registry could not delete.
beforeAll(async () => {
  await resetProjects();
  await seedProject('tc', REPO);
});

describe('GET /api/v1/projects/:slug/designs/board', () => {
  it('answers every feature from one default-branch tree read plus the awaiting feature’s design PR head', async () => {
    const { github, stub } = setup();
    const response = await board(github);

    expect(response.status).toBe(200);
    const body = (await response.json()) as DesignBoardDto;
    expect(body.sha).toBe(DEV_SHA);
    expect(body.partial).toEqual([]);
    expect(body.features.map((feature) => feature.issue)).toEqual([AWAITING, FOLDER_ONLY, LIVE]);

    const [awaiting, folder, live] = body.features;
    expect(awaiting).toMatchObject({
      title: 'Холст артефактов',
      state: 'open',
      stamp: 'awaiting',
      sha: PR_SHA,
      ref: 'pull-request',
      links: {
        issueUrl: `https://github.com/${REPO}/issues/${String(AWAITING)}`,
        designPr: { number: 176, url: `https://github.com/${REPO}/pull/176` },
        prs: null,
      },
      decisions: ['0010-canvas'],
    });
    expect(awaiting?.rounds.map((round) => [round.id, round.live, round.picked])).toEqual([
      ['v1', false, null],
      ['v2', true, 'night'],
    ]);

    expect(folder).toMatchObject({
      title: 'folder',
      state: null,
      stamp: null,
      ref: 'default-branch',
      decisions: [],
    });
    expect(folder?.interactive?.url).toBe(
      `https://geeera.github.io/team-console/${String(FOLDER_ONLY)}-folder/wireframe.html`,
    );
    expect(folder?.rounds[0]?.screens[0]).toMatchObject({
      file: '02-board.png',
      state: 'board',
      device: null,
    });

    // GitHub Issues: no linked pull requests known, so a closed approved design is «Влито».
    expect(live).toMatchObject({
      stamp: 'merged',
      state: 'closed',
      sha: DEV_SHA,
      decisions: ['0010-canvas'],
    });
    const [unnamed, v2, v3] = live?.rounds ?? [];
    expect(unnamed?.id).toBeNull();
    expect(
      unnamed?.screens.map((screen) => [screen.caption, screen.device, screen.theme, screen.state]),
    ).toEqual([
      ['running dark', 'mac', 'dark', 'running'],
      ['Прогон', 'phone', 'light', 'running'],
    ]);
    expect(v2).toMatchObject({ id: 'v2', live: true, picked: 'night', docInvalid: null });
    expect(v2?.frames).toEqual([
      {
        id: 'f-mac',
        name: 'Идёт прогон',
        state: 'running',
        device: 'mac',
        themes: ['dark'],
        variant: 'night',
      },
    ]);
    // An invalid document is named with its reason; the rest of the board is untouched.
    expect(v3).toMatchObject({
      id: 'v3',
      live: true,
      frames: null,
      docInvalid: { code: 'unknown-component', value: 'Marquee' },
    });

    expect(body.decisions).toEqual([
      {
        ref: '0010-canvas',
        title: 'Canvas',
        url: `https://github.com/${REPO}/blob/${DEV_SHA}/docs/decisions/0010-canvas.md`,
        mentions: [AWAITING, LIVE],
      },
      {
        ref: '0001-stack',
        title: 'Stack',
        url: `https://github.com/${REPO}/blob/${DEV_SHA}/docs/decisions/0001-stack.md`,
        mentions: [],
      },
    ]);

    // One tree per commit, never one per feature.
    const trees = stub.reads().filter((call) => call.url.pathname.includes('/git/trees/'));
    expect(trees.map((call) => call.url.pathname.slice(-40)).sort()).toEqual([DEV_SHA, PR_SHA].sort());
    expect(
      stub.reads().every((call) => call.headers.get('authorization')?.startsWith('Bearer ') === true),
    ).toBe(true);
  });

  it('answers a second request from the read cache', async () => {
    const { github, stub } = setup();
    await board(github);
    const before = stub.reads().length;
    const again = (await (await board(github)).json()) as DesignBoardDto;
    expect(stub.reads()).toHaveLength(before);
    expect(again.features).toHaveLength(3);
  });

  it('lets the file route serve a screen at the commit the board read it at', async () => {
    const { github } = setup({
      pulls: [
        pull(176, PR_SHA, {
          body: `Closes #${String(LIVE)}`,
          head: { sha: PR_SHA, repo: { full_name: REPO } },
        }),
      ],
    });
    // The design PR links an approved feature: the board reads it at the default branch, the viewer at the PR head.
    const body = (await (await board(github)).json()) as DesignBoardDto;
    const live = body.features.find((feature) => feature.issue === LIVE);
    expect(live?.sha).toBe(DEV_SHA);
    const path = live?.rounds[0]?.screens[0]?.path ?? '';
    const file = await fetchApi(
      `/api/v1/projects/tc/designs/${String(LIVE)}/${DEV_SHA}/file?path=${encodeURIComponent(path)}`,
      localEnv(),
      { github },
    );
    expect(file.status).toBe(200);
    const other = await fetchApi(
      `/api/v1/projects/tc/designs/${String(LIVE)}/${'9'.repeat(40)}/file?path=${encodeURIComponent(path)}`,
      localEnv(),
      { github },
    );
    expect(other.status).toBe(404);
  });

  it('is partial, never failing, when the tree is truncated or a read GitHub refuses falls back', async () => {
    const { github } = setup({
      truncated: true,
      failing: [`${LIVE_DIR}/screens.json`, 'docs/decisions/0010-canvas.md'],
    });
    const response = await board(github);
    expect(response.status).toBe(200);
    const body = (await response.json()) as DesignBoardDto;
    expect([...body.partial].sort()).toEqual(['decisions', 'screens', 'tree']);
    const live = body.features.find((feature) => feature.issue === LIVE);
    // screens.json unread: the file name stands in.
    expect(live?.rounds[0]?.screens[1]).toMatchObject({
      caption: '375 running',
      theme: null,
      device: 'phone',
    });
    expect(body.decisions[0]).toMatchObject({ title: '0010-canvas', mentions: [] });
    expect(live?.decisions).toEqual([]);
  });

  it(`reads screens.json and design.json for ${String(DESIGN_BOARD_DOC_FEATURES)} features at most`, async () => {
    const dev: Record<string, Uint8Array> = {};
    for (let n = 1; n <= DESIGN_BOARD_DOC_FEATURES + 2; n += 1) {
      dev[`docs/design/${String(100 + n)}-f/01-a.png`] = PNG;
      dev[`docs/design/${String(100 + n)}-f/screens.json`] = text(
        JSON.stringify([{ file: '01-a.png', title: `T${String(n)}` }]),
      );
    }
    const { github, stub } = setup({ dev, pulls: [], issues: {} });
    const body = (await (await board(github)).json()) as DesignBoardDto;

    expect(body.features).toHaveLength(DESIGN_BOARD_DOC_FEATURES + 2);
    expect(body.partial).toContain('screens');
    expect(blobReads(stub)).toHaveLength(DESIGN_BOARD_DOC_FEATURES);
    // Newest first: the two oldest fall back to file names.
    expect(body.features.at(0)?.rounds[0]?.screens[0]?.caption).toBe(
      `T${String(DESIGN_BOARD_DOC_FEATURES + 2)}`,
    );
    expect(body.features.at(-1)?.rounds[0]?.screens[0]?.caption).toBe('a');
  });

  it('shows linked pull requests and «Влито» on a console-tracker project (G4)', async () => {
    const project = await seedTrackerProject(LIVE);
    const { key } = await seedItem(project, { title: 'Команда как схема', kind: 'feature' });
    await seedPrLink(project, key, 1160);
    await seedPullRequest(project.slug, 1160, { state: 'merged' });
    const { github } = setup();
    const response = await board(github, project.slug);

    expect(response.status).toBe(200);
    const body = (await response.json()) as DesignBoardDto;
    const live = body.features.find((feature) => feature.issue === LIVE);
    expect(live?.links.prs).toEqual([{ number: 1160, state: 'merged' }]);
    expect(live?.stamp).toBe('merged');
    expect(body.features.find((feature) => feature.issue === AWAITING)?.links.prs).toEqual([]);
  });

  it('answers 404 project-not-found for an unknown slug and for another account’s project', async () => {
    const { github } = setup();
    const unknown = await board(github, 'nope');
    expect(unknown.status).toBe(404);
    expect(await problemSlug(unknown)).toBe('project-not-found');

    // A user of another account asks for the owner account's project: the same answer as a missing slug.
    const other = await seedSessionUser('owner');
    const foreign = await sendAsSession(other, 'GET', '/api/v1/projects/tc/designs/board', undefined, {
      github,
    });
    expect(foreign.status).toBe(404);
    expect(await problemSlug(foreign)).toBe('project-not-found');
  });

  it('is the account’s read: a job is refused before anything is read', async () => {
    const project = await seedTrackerProject();
    const { github, stub } = setup();
    const response = await send('GET', `/api/v1/projects/${project.slug}/designs/board`, undefined, {
      job: jobActor('ui-designer'),
      github,
    });
    expect(response.status).toBe(403);
    expect(await problemSlug(response)).toBe('owner-only');
    expect(stub.reads()).toHaveLength(0);
  });
});

describe('GET /api/v1/projects/:slug/designs/:issue with a live document', () => {
  it('carries the newest round’s design.json, checked, at the linking pull request head', async () => {
    const { github } = setup();
    const response = await fetchApi(`/api/v1/projects/tc/designs/${String(AWAITING)}`, localEnv(), {
      github,
    });
    const body = (await response.json()) as DesignManifestDto;
    expect(body.sha).toBe(PR_SHA);
    expect(body.docInvalid).toBeNull();
    expect(body.doc).toMatchObject({
      round: 'v2',
      path: `docs/design/${String(AWAITING)}-canvas/v2/design.json`,
      document: { schema: 'tc-design/v1', issue: AWAITING, round: 'v2', picked: 'night' },
    });
  });

  it('names why the newest document was refused, and has neither for a design without one', async () => {
    const { github } = setup();
    const live = (await (
      await fetchApi(`/api/v1/projects/tc/designs/${String(LIVE)}`, localEnv(), { github })
    ).json()) as DesignManifestDto;
    expect(live.doc).toBeNull();
    expect(live.docInvalid).toMatchObject({ round: 'v3', reason: { code: 'unknown-component' } });

    const none = (await (
      await fetchApi(`/api/v1/projects/tc/designs/${String(FOLDER_ONLY)}`, localEnv(), { github })
    ).json()) as DesignManifestDto;
    expect(none).toMatchObject({ doc: null, docInvalid: null });
  });

  it('refuses a document over the size cap without reading it', async () => {
    const big = text(' '.repeat(512 * 1024 + 1));
    const { github, stub } = setup({ dev: { [`${LIVE_DIR}/v2/design.json`]: big }, pulls: [] });
    const body = (await (
      await fetchApi(`/api/v1/projects/tc/designs/${String(LIVE)}`, localEnv(), { github })
    ).json()) as DesignManifestDto;
    expect(body.docInvalid).toMatchObject({ round: 'v2', reason: { code: 'too-large' } });
    expect(blobReads(stub)).toHaveLength(0);
  });
});

// The mock GitHub's design-board repository (GITHUB_MOCK=true, the real app flow over the fixture world): the fixture
// the canvas (S5) and its e2e are built on.
describe('the mock GitHub’s design-board repository', () => {
  it('answers two live rounds over an older screenshot round, picked variants and a decision thread', async () => {
    await seedProject('board-mock', 'geeera/design-board');
    const response = await fetchApi(
      '/api/v1/projects/board-mock/designs/board',
      localEnv({ GITHUB_MOCK: 'true' }),
      {
        github: new ApiGitHub(),
      },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as DesignBoardDto;

    expect(body.partial).toEqual([]);
    expect(body.features.map((feature) => [feature.issue, feature.stamp])).toEqual([
      [766, 'awaiting'],
      [790, null],
      [781, 'merged'],
    ]);
    const graph = body.features.find((feature) => feature.issue === 781);
    expect(graph?.rounds.map((round) => [round.id, round.live, round.docInvalid])).toEqual([
      [null, false, null],
      ['v1', false, null],
      ['v3', true, null],
      ['v4', true, null],
    ]);
    expect(graph?.rounds[3]?.frames?.length).toBeGreaterThan(0);
    expect(graph?.decisions).toEqual(['0010-team-graph']);
    const wizard = body.features.find((feature) => feature.issue === 766);
    expect(wizard?.rounds[0]?.picked).toBe('night');
    expect(wizard?.rounds[0]?.screens.map((screen) => [screen.device, screen.variant])).toEqual([
      ['phone', null],
      ['mac', 'day'],
      ['mac', 'night'],
    ]);
    expect(body.decisions.map((decision) => [decision.ref, decision.mentions])).toEqual([
      ['0010-team-graph', [766, 781]],
      ['0001-stack', []],
    ]);

    const manifest = await fetchApi(
      '/api/v1/projects/board-mock/designs/781',
      localEnv({ GITHUB_MOCK: 'true' }),
      {
        github: new ApiGitHub(),
      },
    );
    const doc = (await manifest.json()) as DesignManifestDto;
    expect(doc.doc).toMatchObject({ round: 'v4', document: { issue: 781, round: 'v4' } });
  });
});
