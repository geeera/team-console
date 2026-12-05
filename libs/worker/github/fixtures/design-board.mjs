// Writes the mock GitHub's design-board repository (#780 S4): one feature with two live rounds (`design.json` from
// the tc-design/v1 golden fixture) over an older screenshot round, one older screenshot-only feature with G1/G2
// `screens.json` keys awaiting approval, a folder-only feature and an ADR that mentions them. Run from the workspace
// root after changing anything here or the golden fixture:
//
//   node libs/worker/github/fixtures/design-board.mjs
//
// The screenshots reuse design issue 90004's PNG bytes (see design-images.mjs); no image tooling is needed.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'mock-github.json');
const GOLDEN = join(HERE, '../../../shared/contracts/fixtures/design/781-team-graph.design.json');
const REPO = 'geeera/design-board';

const fixtures = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const source = fixtures.repositories['geeera/team-console'];
const phone = source.binaryFiles['docs/design/90004-demo-screen/phone-01-list.png'];
const mac = source.binaryFiles['docs/design/90004-demo-screen/mac-01-list.png'];
if (typeof phone !== 'string' || typeof mac !== 'string') {
  throw new Error('run design-images.mjs first: the 90004 PNG fixtures are missing');
}

const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
const documentOf = (round) => `${JSON.stringify({ ...golden, round }, null, 2)}\n`;

const graph = 'docs/design/781-team-graph';
const wizard = 'docs/design/766-setup-wizard';

const files = {
  '.product-team/project.yml': 'name: design-board\ndecisions_dir: docs/decisions\n',
  'docs/decisions/0010-team-graph.md':
    '# Команда как живая схема\n\nРешение по #781; мастер настройки #766 остаётся как есть.\n',
  'docs/decisions/0001-stack.md': '# Стек\n\nБез связей с дизайнами.\n',
  [`${graph}/screens.json`]: `${JSON.stringify(
    [
      { file: 'mac-01-running-light.png', title: 'Идёт прогон', state: 'running' },
      { file: 'phone-01-running-dark.png', title: 'Идёт прогон', state: 'running' },
    ],
    null,
    2,
  )}\n`,
  [`${graph}/v3/design.json`]: documentOf('v3'),
  [`${graph}/v4/design.json`]: documentOf('v4'),
  [`${wizard}/screens.json`]: `${JSON.stringify(
    [
      { file: '01-start-375.png', title: 'Старт', device: 'phone', theme: 'light', state: 'start' },
      { file: 'day-1440-start.png', title: 'День', variant: 'day', state: 'start' },
      { file: 'night-1440-start.png', title: 'Ночь', variant: 'night', state: 'start', picked: true },
    ],
    null,
    2,
  )}\n`,
  'docs/design/790-folder-only/wireframe.html': '<!doctype html><title>790</title>\n',
};

const binaryFiles = {
  [`${graph}/mac-01-running-light.png`]: mac,
  [`${graph}/phone-01-running-dark.png`]: phone,
  [`${graph}/v1/mac-01-idle.png`]: mac,
  [`${graph}/v4/mac-01-running.png`]: mac,
  [`${wizard}/01-start-375.png`]: phone,
  [`${wizard}/day-1440-start.png`]: mac,
  [`${wizard}/night-1440-start.png`]: mac,
  'docs/design/790-folder-only/02-board.png': mac,
};

const author = { author_association: 'OWNER', user: { login: 'geeera', id: 100001, type: 'User' } };
const issue = (number, title, state, labels) => ({
  number,
  title,
  body: '',
  state,
  html_url: `https://github.com/${REPO}/issues/${number}`,
  labels: labels.map((name) => ({ name })),
  updated_at: '2026-12-03T10:00:00Z',
  ...author,
});

const entry = {
  installationId: 1001,
  repository: {
    id: 900010,
    full_name: REPO,
    private: false,
    default_branch: 'dev',
    html_url: `https://github.com/${REPO}`,
    owner: { login: 'geeera', id: 100001 },
  },
  files,
  binaryFiles,
  issues: [
    issue(781, 'Команда как живая схема', 'closed', ['design:approved']),
    issue(766, 'Мастер настройки', 'open', ['design:awaiting-approval']),
  ],
  pulls: [],
};

// Splice this repository in as the last one, so the rest of the file keeps its hand formatting; prettier then lays
// out the spliced part (`npx prettier --write libs/worker/github/fixtures/mock-github.json`).
const text = readFileSync(FIXTURE, 'utf8');
const marker = `,\n    ${JSON.stringify(REPO)}: {`;
const end = text.lastIndexOf('\n  }\n}');
if (end === -1) {
  throw new Error('mock-github.json does not end with the repositories object');
}
const start = text.includes(marker) ? text.indexOf(marker) : end;
const body = JSON.stringify(entry, null, 2).replace(/\n/g, '\n    ');
writeFileSync(FIXTURE, `${text.slice(0, start)},\n    ${JSON.stringify(REPO)}: ${body}${text.slice(end)}`);
