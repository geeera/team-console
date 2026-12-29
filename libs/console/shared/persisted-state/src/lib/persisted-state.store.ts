import { DOCUMENT } from '@angular/common';
import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import {
  DEFAULT_SKIN,
  DEFAULT_TEAM_VIEW,
  emptyProjectUiState,
  parsePersistedState,
  storedStateOf,
  PersistedStateV1,
  ProjectUiState,
  QuickTaskDraft,
  Skin,
  TeamView,
  TASK_DRAFTS_MAX,
  TaskDraft,
} from './persisted-state.model';
import { PERSISTED_STATE_STORAGE } from './persisted-state.storage';

/** Scroll and path updates are frequent; at most one write per window is plenty. */
export const PERSISTED_STATE_WRITE_DELAY_MS = 250;

type Updater = (state: PersistedStateV1) => PersistedStateV1;

/**
 * Device-local UI state behind signals. Screens read and write here and never touch storage:
 * the store versions, validates, debounces and flushes (`visibilitychange` → hidden, `pagehide`).
 * The chat draft is written immediately because iOS may evict a backgrounded PWA at any time.
 * Another tab writes the same key, so a write makes this tab's changes on what is stored then: writing this tab's whole
 * state would undo what the other one chose since (#1689).
 */
@Injectable({ providedIn: 'root' })
export class PersistedStateStore {
  private readonly storage = inject(PERSISTED_STATE_STORAGE);
  private readonly document = inject(DOCUMENT);

  private readonly state = signal<PersistedStateV1>(parsePersistedState(this.storage.read()));
  private pendingWrite: ReturnType<typeof setTimeout> | null = null;
  /** This tab's changes since its last write, in order. */
  private unwritten: Updater[] = [];
  /** Storage lacks changes a failed write dropped: the next write takes the whole state from memory. */
  private hasLostWrite = false;
  private reportedWriteFailure = false;

  readonly activeSlug = computed(() => this.state().activeSlug);
  readonly pinned = computed(() => this.state().pinned);
  readonly collapsed = computed(() => this.state().collapsed);
  readonly projects = computed(() => this.state().projects);
  readonly quickTaskDraft = computed(() => this.state().quickTaskDraft);
  readonly skin = computed<Skin>(() => this.state().skin ?? DEFAULT_SKIN);
  readonly teamView = computed<TeamView>(() => this.state().teamView ?? DEFAULT_TEAM_VIEW);

  /** `undefined` on a device that has not learned it yet. */
  readonly ownsAccount = computed(() => this.state().ownsAccount);
  readonly showsStop = computed(() => this.state().showsStop === true);

  constructor() {
    const flushWhenHidden = (): void => {
      if (this.document.visibilityState === 'hidden') {
        this.flush();
      }
    };
    const flush = (): void => this.flush();
    this.document.addEventListener('visibilitychange', flushWhenHidden);
    this.document.defaultView?.addEventListener('pagehide', flush);
    inject(DestroyRef).onDestroy(() => {
      this.document.removeEventListener('visibilitychange', flushWhenHidden);
      this.document.defaultView?.removeEventListener('pagehide', flush);
      this.flush();
    });
  }

  projectState(slug: string): ProjectUiState | undefined {
    return this.state().projects[slug];
  }

  isPinned(slug: string): boolean {
    return this.state().pinned.includes(slug);
  }

  setActiveSlug(slug: string | null): void {
    this.update((state) => (state.activeSlug === slug ? state : { ...state, activeSlug: slug }));
  }

  setLastPath(slug: string, lastPath: string): void {
    this.updateProject(slug, (project) =>
      project.lastPath === lastPath ? project : { ...project, lastPath },
    );
  }

  setScroll(slug: string, key: string, top: number): void {
    this.updateProject(slug, (project) =>
      project.scroll[key] === top ? project : { ...project, scroll: { ...project.scroll, [key]: top } },
    );
  }

  scrollOf(slug: string, key: string): number {
    return this.state().projects[slug]?.scroll[key] ?? 0;
  }

  setChatDraft(slug: string, chatDraft: string): void {
    this.updateProject(
      slug,
      (project) => (project.chatDraft === chatDraft ? project : { ...project, chatDraft }),
      {
        immediate: true,
      },
    );
  }

  /** The board's last tab on a narrow screen (#275), so the project opens on it again. */
  setBoardTab(slug: string, boardTab: string): void {
    this.updateProject(slug, (project) =>
      project.boardTab === boardTab ? project : { ...project, boardTab },
    );
  }

  /** Open board folders (#562): compared as a set, so toggling the same folders in another order never writes. */
  setBoardFolders(slug: string, folders: readonly string[]): void {
    this.updateProject(slug, (project) => {
      const before = new Set(project.boardFolders ?? []);
      const after = new Set(folders);
      if (before.size === after.size && [...before].every((key) => after.has(key))) {
        return project;
      }
      return { ...project, boardFolders: [...after] };
    });
  }

  taskDraftOf(slug: string, number: number): TaskDraft | undefined {
    return this.state().projects[slug]?.taskDrafts?.[String(number)];
  }

  /**
   * Keeps one part of a task's draft (`edit` or `comment`), written at once like the chat draft: iOS may evict a
   * backgrounded PWA at any time. `null` drops that part; a draft with no part left is removed.
   */
  setTaskDraft(
    slug: string,
    number: number,
    part: { readonly edit: TaskDraft['edit'] | null } | { readonly comment: string | null },
    savedAt: string = new Date().toISOString(),
  ): void {
    const key = String(number);
    this.updateProject(
      slug,
      (project) => {
        const drafts = { ...(project.taskDrafts ?? {}) };
        const before = drafts[key];
        const merged: Record<string, unknown> = { ...(before ?? {}), savedAt };
        if ('edit' in part) {
          if (part.edit === null) delete merged['edit'];
          else merged['edit'] = part.edit;
        } else if (part.comment === null || part.comment === '') {
          delete merged['comment'];
        } else {
          merged['comment'] = part.comment;
        }
        if (merged['edit'] === undefined && merged['comment'] === undefined) {
          if (before === undefined) {
            return project;
          }
          delete drafts[key];
        } else {
          drafts[key] = merged as unknown as TaskDraft;
        }
        // Bounded: the oldest drafts go first.
        const kept = Object.entries(drafts)
          .sort(([, a], [, b]) => b.savedAt.localeCompare(a.savedAt))
          .slice(0, TASK_DRAFTS_MAX);
        return { ...project, taskDrafts: Object.fromEntries(kept) };
      },
      { immediate: true },
    );
  }

  /** Written at once, like the chat draft: iOS may evict a backgrounded PWA at any time (#107). */
  setQuickTaskDraft(draft: QuickTaskDraft): void {
    this.update((state) => (state.quickTaskDraft === draft ? state : { ...state, quickTaskDraft: draft }), {
      immediate: true,
    });
  }

  /** The draft is gone once its item was created, or the owner discarded it. */
  clearQuickTaskDraft(): void {
    this.update(
      (state) => {
        if (state.quickTaskDraft === undefined) {
          return state;
        }
        const { quickTaskDraft: _discarded, ...rest } = state;
        return rest;
      },
      { immediate: true },
    );
  }

  /**
   * Written at once: the pre-paint script reads it on the next load, and the choice must survive a quick close.
   * Stored even when it equals today's default, so a later change of the default never overrides a choice (#1253).
   */
  setSkin(skin: Skin): void {
    this.update(
      (state) => {
        if (state.skin === skin) {
          return state;
        }
        return { ...state, skin };
      },
      { immediate: true },
    );
  }

  /** The run page's «Схема · Шаги» choice (#1155), for every project on this device. */
  setTeamView(teamView: TeamView): void {
    this.update((state) =>
      (state.teamView ?? DEFAULT_TEAM_VIEW) === teamView ? state : { ...state, teamView },
    );
  }

  /** What the last answered owner-only read said (#1689). */
  setOwnsAccount(ownsAccount: boolean): void {
    this.update((state) => (state.ownsAccount === ownsAccount ? state : { ...state, ownsAccount }));
  }

  /** Whether the last answered read of the accounts gave the shell its stop row (#1559). */
  setShowsStop(showsStop: boolean): void {
    this.update((state) => (state.showsStop === showsStop ? state : { ...state, showsStop }));
  }

  /** Whoever signs in next may be another person (#1689): what the shell remembers of the last one goes. */
  forgetReader(): void {
    this.update((state) => {
      const next: { -readonly [K in keyof PersistedStateV1]: PersistedStateV1[K] } = { ...state };
      delete next.ownsAccount;
      delete next.showsStop;
      return next;
    });
  }

  togglePin(slug: string): void {
    // Decided once, by what the reader saw: made again on the stored state, a toggle could turn the other way.
    const pins = !this.isPinned(slug);
    this.update((state) => {
      if (state.pinned.includes(slug) === pins) {
        return state;
      }
      return {
        ...state,
        pinned: pins ? [...state.pinned, slug] : state.pinned.filter((pinned) => pinned !== slug),
      };
    });
  }

  setCollapsed(collapsed: boolean): void {
    this.update((state) => (state.collapsed === collapsed ? state : { ...state, collapsed }));
  }

  /** Drops state of projects that are no longer active, so the stored object stays bounded. */
  prune(activeSlugs: readonly string[]): void {
    const keep = new Set(activeSlugs);
    this.update((state) => {
      const projects = Object.fromEntries(Object.entries(state.projects).filter(([slug]) => keep.has(slug)));
      const pinned = state.pinned.filter((slug) => keep.has(slug));
      const activeSlug = state.activeSlug !== null && keep.has(state.activeSlug) ? state.activeSlug : null;
      const unchanged =
        Object.keys(projects).length === Object.keys(state.projects).length &&
        pinned.length === state.pinned.length &&
        activeSlug === state.activeSlug;
      return unchanged ? state : { ...state, projects, pinned, activeSlug };
    });
  }

  /** Writes whatever is pending right now; safe to call when nothing is. */
  flush(): void {
    if (this.pendingWrite !== null) {
      clearTimeout(this.pendingWrite);
      this.pendingWrite = null;
    }
    if (this.unwritten.length === 0) {
      return;
    }
    const changes = this.unwritten;
    this.unwritten = [];
    const stored = this.hasLostWrite ? null : storedStateOf(this.storage.read());
    const next = stored === null ? this.state() : changes.reduce((state, change) => change(state), stored);
    try {
      this.storage.write(JSON.stringify(next));
      this.hasLostWrite = false;
    } catch (error: unknown) {
      this.hasLostWrite = true;
      // Quota or a disabled storage: the UI keeps working from memory; say so once, never throw.
      if (!this.reportedWriteFailure) {
        this.reportedWriteFailure = true;
        console.warn('persisted-state: could not write UI state; continuing in memory', error);
      }
    }
  }

  private updateProject(
    slug: string,
    change: (project: ProjectUiState) => ProjectUiState,
    options: { readonly immediate?: boolean } = {},
  ): void {
    this.update((state) => {
      const before = state.projects[slug] ?? emptyProjectUiState();
      const after = change(before);
      return after === before ? state : { ...state, projects: { ...state.projects, [slug]: after } };
    }, options);
  }

  private update(updater: Updater, options: { readonly immediate?: boolean } = {}): void {
    const before = this.state();
    const after = updater(before);
    if (after === before) {
      return;
    }
    this.state.set(after);
    this.unwritten.push(updater);
    if (options.immediate) {
      this.flush();
      return;
    }
    if (this.pendingWrite === null) {
      this.pendingWrite = setTimeout(() => {
        this.pendingWrite = null;
        this.flush();
      }, PERSISTED_STATE_WRITE_DELAY_MS);
    }
  }
}
