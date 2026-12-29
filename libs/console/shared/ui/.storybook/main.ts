import type { StorybookConfig } from '@analogjs/storybook-angular';
import { resolve } from 'node:path';
import { mergeConfig, type UserConfig } from 'vite';
import { workspaceAliasesOf } from './workspace-aliases';

const WORKSPACE_ROOT = resolve(import.meta.dirname, '../../../../..');

/**
 * The workspace aliases from tsconfig.base.json. Vite's own `resolve.tsconfigPaths` reads the nearest tsconfig that
 * includes a file, and no lib tsconfig includes its `*.stories.ts`, so stories would not resolve `@console/*` (#1497).
 */
function workspaceAliases(): Record<string, string> {
  return workspaceAliasesOf(WORKSPACE_ROOT);
}

/**
 * Vite-built Storybook for the kit (the Analog framework reuses the same Angular Vite plugin as
 * the unit tests, so the workspace carries no webpack build of its own).
 */
const config: StorybookConfig = {
  // Widget presenters whose states are part of a design (#194), the design preview and the viewer (#277) and the
  // question card's previews (#276) sit next to the kit.
  stories: [
    '../src/lib/**/*.stories.ts',
    '../../../widgets/github-repositories/src/**/*.stories.ts',
    '../../../widgets/question-list/src/**/*.stories.ts',
    // The Artifacts design canvas (#780 S5).
    '../../../widgets/design-canvas/src/**/*.stories.ts',
    '../../../entities/design/src/**/*.stories.ts',
    '../../../features/design-viewer/src/**/*.stories.ts',
    '../../../features/design-edit/src/**/*.stories.ts',
    // Settings › Team's role row, access source, save bar and diff table (#688).
    '../../../features/team-config/src/**/*.stories.ts',
    // The Needs-you budget row (#684).
    '../../../features/budget-stop/src/**/*.stories.ts',
    // A task's and a sprint's cost with its breakdown (#1562).
    '../../../features/cost-breakdown/src/**/*.stories.ts',
    // The runner card's states (#464, Settings › Runners).
    '../../../entities/runner/src/**/*.stories.ts',
    // The add-runner wizard's steps (#634 PR 4, Settings › Runners).
    '../../../features/add-runner/src/**/*.stories.ts',
    // The PR page's readiness card (#1556 slice 1).
    '../../../entities/gate/src/**/*.stories.ts',
    // The owner notice card's states (#793, /notices).
    '../../../entities/notice/src/**/*.stories.ts',
    // The decision log's entry states (#1327, /decisions).
    '../../../widgets/decision-log/src/**/*.stories.ts',
    // The one-time import of earlier decisions (#1327 S4, /decisions/import).
    '../../../features/import-decisions/src/**/*.stories.ts',
    // «Заменено»: the owner's sheet that links a decision to the later one (#1327 S5).
    '../../../features/supersede-decision/src/**/*.stories.ts',
    // The job card's states (#464, the board's runs section).
    '../../../entities/job/src/**/*.stories.ts',
    // The PM chat's message row and the wake line under the thread (#17).
    '../../../entities/chat/src/**/*.stories.ts',
    '../../../widgets/chat-thread/src/**/*.stories.ts',
    // The team's Start/Stop beside Run now (#1042, the board's runs section).
    '../../../features/orchestration/src/**/*.stories.ts',
    // The GitHub Actions setup ledger's states (#759).
    '../../../features/actions-setup/src/**/*.stories.ts',
    // The board's folder states (#557).
    '../../../widgets/sprint-board/src/**/*.stories.ts',
    // The team run view's states S0–S15 (#1036).
    '../../../widgets/run-view/src/**/*.stories.ts',
    // The team graph on Пульт, every state of #781 (replaces the design-781 prototype).
    '../../../widgets/team-graph/src/**/*.stories.ts',
    // «До цели» (#1324): every block and screen state, phone and Mac.
    '../../../widgets/goal/src/**/*.stories.ts',
    // The analytics dashboard and its chart presenters (#783 S3).
    '../../../widgets/analytics-dashboard/src/**/*.stories.ts',
    // «Лимиты» (#1326 S2): the page states, one runner's card, the concurrency rule.
    '../../../widgets/limits-panel/src/**/*.stories.ts',
    '../../../features/limit-policy/src/**/*.stories.ts',
    // #1037: the schedule section of Settings › Team.
    '../../../features/schedule/src/**/*.stories.ts',
    // Settings › App › Вид (#1179).
    '../../../features/skin-setting/src/**/*.stories.ts',
    // The Needs-you row of a stalled Run-now job (#1320 S3).
    '../../../features/run-now/src/**/*.stories.ts',
    // The option card, its confirmation sheet and safety states (#1323).
    '../../../features/answer-question/src/**/*.stories.ts',
    // «По очереди»: the queue's card, stamp, leave question and end screens (#1323 slice 3).
    '../../../widgets/answer-queue/src/**/*.stories.ts',
    // Attached files (#1555): the control and its rows, the grid of a sent message, the viewer.
    '../../../entities/attachment/src/**/*.stories.ts',
    '../../../features/attachment-viewer/src/**/*.stories.ts',
    // `/stop` (#1559): one account's stop in every state.
    '../../../widgets/stop-panel/src/**/*.stories.ts',
    '../../../features/stop-account/src/**/*.stories.ts',
    // The runner help's views (#1552).
    '../../../widgets/runner-help/src/**/*.stories.ts',
  ],
  // One design render on the api's file route, so the preview and viewer stories show a real image (#277).
  staticDirs: [
    { from: './public', to: '/' },
    // One picture on the content route of ten files (#1555), so the grid and the viewer show real images.
    ...Array.from({ length: 10 }, (_, n) => ({
      from: './attachment',
      to: `/api/v1/projects/tc/attachments/01KD00000000000000000000${String(n + 1).padStart(2, '0')}`,
    })),
    // The app's own font files, so stories and screenshots render the faces that ship (#375).
    { from: '../../../../../apps/console/public/fonts', to: '/fonts' },
  ],
  addons: ['@storybook/addon-a11y'],
  framework: {
    name: '@analogjs/storybook-angular',
    options: { tsconfig: 'libs/console/shared/ui/.storybook/tsconfig.json' },
  },
  core: { disableTelemetry: true },
  viteFinal(viteConfig: UserConfig) {
    return mergeConfig(viteConfig, { resolve: { alias: workspaceAliases() } });
  },
};

export default config;
