import { Type } from '@angular/core';
import { Route, Routes } from '@angular/router';
import { CHAT_TAB_ENABLED } from '@shared/contracts';
import { DEFAULT_SPACE_SECTION, SPACE_SECTIONS, SpaceSection } from '@console/entities/project';
import { ArtifactsSectionPage } from './artifacts-section.page';
import { BoardSectionPage } from './board-section.page';
import { ChatSectionPage } from './chat-section.page';
import { DemoSectionPage } from './demo-section.page';
import { GoalSectionPage } from './goal-section.page';
import { QuestionsSectionPage } from './questions-section.page';

// A new section fails to compile until it has a screen here.
const SECTION_PAGES: Readonly<Record<SpaceSection, Type<unknown>>> = {
  questions: QuestionsSectionPage,
  chat: ChatSectionPage,
  board: BoardSectionPage,
  goal: GoalSectionPage,
  artifacts: ArtifactsSectionPage,
  demo: DemoSectionPage,
};

/**
 * One section's child route: a real screen, or — for `chat` while `CHAT_TAB_ENABLED` is off (#203) — a redirect
 * to the default section, so a typed URL, an old bookmark or the `pm-reply` push never shows an error screen.
 */
function routeOf(section: SpaceSection): Route {
  if (section === 'chat' && !CHAT_TAB_ENABLED) {
    return { path: section, pathMatch: 'full', redirectTo: DEFAULT_SPACE_SECTION };
  }
  return { path: section, component: SECTION_PAGES[section], data: { section } };
}

/**
 * The children of `/p/:slug`. The space root redirects to the default section; the shell has already
 * sent a returning visitor to the project's last path, so this only sees a bare `/p/{slug}`.
 */
export const projectSpaceChildRoutes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: DEFAULT_SPACE_SECTION },
  ...SPACE_SECTIONS.map(routeOf),
  // #435: a task of the console tracker, a pane beside the board (a page on the phone); its own lazy chunk.
  {
    path: 't/:n',
    loadComponent: () => import('./task-section.page').then((m) => m.TaskSectionPage),
    data: { section: 'board' },
  },
  // #1036: the team run, a pane beside the board (a page on the phone); its own lazy chunk.
  {
    path: 'run',
    loadComponent: () => import('./run-section.page').then((m) => m.RunSectionPage),
    data: { section: 'board' },
  },
  // #1106: a pull request's console gate and verdicts, its own lazy chunk.
  {
    path: 'prs/:number',
    loadComponent: () => import('./pr-section.page').then((m) => m.PrSectionPage),
    data: { section: 'board' },
  },
  // #435: Find a task (`?q=`), its own lazy chunk.
  {
    path: 'find',
    loadComponent: () => import('./find-section.page').then((m) => m.FindSectionPage),
    data: { section: 'board' },
  },
];
