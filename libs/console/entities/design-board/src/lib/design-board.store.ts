import { computed, inject, Injectable, signal, type Signal, type WritableSignal } from '@angular/core';
import type { DesignBoardDto } from '@shared/contracts';
import { DesignBoardApi, type DesignBoardFailure, type DesignLiveDoc } from './design-board.api';

export type DesignBoardState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading'; readonly slug: string }
  | {
      readonly kind: 'ready';
      readonly slug: string;
      readonly board: DesignBoardDto;
      /** A read is under way; the board stays on screen meanwhile. */
      readonly refreshing: boolean;
      /** The last refresh failed: the board shown is the one before it (offline keeps the last board, C7). */
      readonly stale: DesignBoardFailure | null;
    }
  | { readonly kind: 'failed'; readonly slug: string; readonly failure: DesignBoardFailure };

export type LiveDocState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly doc: DesignLiveDoc | null }
  | { readonly kind: 'failed'; readonly failure: DesignBoardFailure };

const LOADING_DOC: LiveDocState = { kind: 'loading' };

/**
 * The open project's design board (#780 S5), one project at a time: switching projects drops the previous board,
 * coming back to the same project keeps it on screen while it reads again. Live documents are read once per feature
 * on the first look, shared by every frame of that feature, and dropped with the board on «Проверить снова».
 */
@Injectable({ providedIn: 'root' })
export class DesignBoardStore {
  private readonly api = inject(DesignBoardApi);
  private ticket = 0;
  private readonly docs = new Map<string, WritableSignal<LiveDocState>>();

  readonly state = signal<DesignBoardState>({ kind: 'idle' });
  readonly board = computed(() => {
    const state = this.state();
    return state.kind === 'ready' ? state.board : null;
  });

  async load(slug: string): Promise<void> {
    const current = this.state();
    if (current.kind !== 'idle' && current.slug !== slug) {
      this.docs.clear();
    }
    await this.read(slug);
  }

  /** «Проверить снова»: the board and every live document are read again; what is on screen stays meanwhile. */
  async checkAgain(): Promise<void> {
    const state = this.state();
    if (state.kind === 'idle') return;
    const prefix = `${state.slug}#`;
    const reloads = [...this.docs].flatMap(([key, doc]) => {
      if (!key.startsWith(prefix)) return [];
      if (doc().kind === 'failed') doc.set(LOADING_DOC);
      return [this.fillDoc(state.slug, Number(key.slice(prefix.length)), key)];
    });
    await Promise.all([this.read(state.slug), ...reloads]);
  }

  /** The feature's live document read again (the design moved under a revision, #1171 L8); the old one stays meanwhile. */
  async refreshDoc(slug: string, issue: number): Promise<void> {
    const key = `${slug}#${issue}`;
    if (!this.docs.has(key)) {
      this.docs.set(key, signal(LOADING_DOC));
    }
    await this.fillDoc(slug, issue, key);
  }

  /** The feature's live document; reading it starts the read when nothing has yet. */
  liveDocOf(slug: string, issue: number): Signal<LiveDocState> {
    const key = `${slug}#${issue}`;
    const existing = this.docs.get(key);
    if (existing !== undefined) return existing.asReadonly();
    this.docs.set(key, signal(LOADING_DOC));
    void this.fillDoc(slug, issue, key);
    return this.liveDocOf(slug, issue);
  }

  private async fillDoc(slug: string, issue: number, key: string): Promise<void> {
    const read = await this.api.liveDoc(slug, issue);
    const entry = this.docs.get(key);
    if (entry === undefined) return; // Another project took over meanwhile.
    if (read.ok) {
      entry.set({ kind: 'ready', doc: read.value });
    } else if (entry().kind !== 'ready') {
      entry.set({ kind: 'failed', failure: read.failure });
    }
  }

  private async read(slug: string): Promise<void> {
    const ticket = ++this.ticket;
    const current = this.state();
    const isSameBoard = current.kind === 'ready' && current.slug === slug;
    if (isSameBoard) {
      this.state.set({ ...current, refreshing: true });
    } else {
      this.state.set({ kind: 'loading', slug });
    }
    const read = await this.api.board(slug);
    if (ticket !== this.ticket) return; // A newer read (or another project) owns the state now.
    if (read.ok) {
      this.state.set({ kind: 'ready', slug, board: read.value, refreshing: false, stale: null });
      return;
    }
    const shown = this.state();
    this.state.set(
      shown.kind === 'ready' && shown.slug === slug
        ? { ...shown, refreshing: false, stale: read.failure }
        : { kind: 'failed', slug, failure: read.failure },
    );
  }
}
