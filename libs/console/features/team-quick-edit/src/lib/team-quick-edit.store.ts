import { computed, inject, Injectable, signal } from '@angular/core';
import { TeamConfigClient } from '@console/entities/team-config';
import type { ResolvedTeamConfigDto, TeamConfigDto } from '@shared/contracts';
import {
  isQuickChangeAllowed,
  isQuickNoop,
  quickDocumentOf,
  quickPreviousOf,
  type QuickChange,
} from './quick-edit';

/** Why the last quick edit did not land; the panel words it and nothing on the node changed. */
export type QuickEditNotice =
  /** 412: another revision was saved meanwhile; it is loaded now and nothing was overwritten. */
  | { readonly kind: 'stale' }
  /** 403: the caller is not (or no longer) the owner; the panel is read-only from here on. */
  | { readonly kind: 'forbidden' }
  /** 422: `field` is the document path the Worker refused. */
  | { readonly kind: 'invalid'; readonly field: string }
  /** No answer or a 5xx: `change` is what Retry sends again. */
  | { readonly kind: 'failed'; readonly change: QuickChange; readonly isUndo: boolean };

/** The last save that landed: its revision, and the change Undo sends back (`null` once it was the undo). */
export interface QuickEditSaved {
  readonly revision: number;
  readonly undo: QuickChange | null;
  /** The change this save made, so the Receipt (#1547 P1-4) can word it the same way whether this was a direct
      edit or an undo. */
  readonly change: QuickChange;
  /** The value `change` replaced, for the Receipt's "{{from}} → {{to}}". */
  readonly from: QuickChange['value'];
}

/**
 * The team config as the graph's details show and edit it (#781 S4). Provided by the graph, so the nodes and the
 * details read the same view: it changes only from a 2xx answer, never before. Each edit is one `PUT …/team-config`
 * of the complete document over the revision held, with `If-Match`; a 412 reloads and never retries over it.
 */
@Injectable()
export class TeamQuickEditStore {
  private readonly client = inject(TeamConfigClient);
  private slug = '';

  readonly view = signal<TeamConfigDto | null>(null);
  readonly isSaving = signal(false);
  readonly saved = signal<QuickEditSaved | null>(null);
  readonly notice = signal<QuickEditNotice | null>(null);
  /** Bumped after every edit that did not land, so a control the owner moved goes back to the held value. */
  readonly resets = signal(0);

  readonly resolved = computed((): ResolvedTeamConfigDto | null => this.view()?.resolved ?? null);
  /** The Worker's owner signal, and no 403 since: the client never decides this on its own. */
  readonly canEdit = computed(() => (this.view()?.canManage ?? false) && this.notice()?.kind !== 'forbidden');

  async load(slug: string): Promise<void> {
    if (slug !== this.slug) {
      this.slug = slug;
      this.view.set(null);
      this.saved.set(null);
      this.notice.set(null);
    }
    const read = await this.client.load(slug);
    // A late answer for another project is dropped.
    if (read.ok && slug === this.slug) {
      this.view.set(read.view);
    }
  }

  /** Another stage opened: the last save's line and Undo belong to the one before. A 403 stays. */
  dismiss(): void {
    this.saved.set(null);
    if (this.notice()?.kind !== 'forbidden') {
      this.notice.set(null);
    }
  }

  /** Saves one change; `reason` goes into the revision's history. Does nothing while a save is in flight. */
  async apply(change: QuickChange, reason: string): Promise<void> {
    await this.save(change, reason, false);
  }

  /** Sends the last saved change back, as its own revision over the one it made. */
  async undo(reason: string): Promise<void> {
    const undo = this.saved()?.undo ?? null;
    if (undo !== null) {
      await this.save(undo, reason, true);
    }
  }

  async retry(reason: string): Promise<void> {
    const notice = this.notice();
    if (notice?.kind === 'failed') {
      await this.save(notice.change, reason, notice.isUndo);
    }
  }

  private async save(change: QuickChange, reason: string, isUndo: boolean): Promise<void> {
    const view = this.view();
    if (view === null || this.isSaving() || !this.canEdit() || !isQuickChangeAllowed(view, change)) {
      this.resets.update((n) => n + 1);
      return;
    }
    if (isQuickNoop(view, change)) {
      return;
    }
    const slug = this.slug;
    const previous = quickPreviousOf(view, change);
    this.isSaving.set(true);
    this.notice.set(null);
    try {
      const result = await this.client.save(slug, view.revision, quickDocumentOf(view, change), reason);
      if (slug !== this.slug) {
        return;
      }
      switch (result.kind) {
        case 'saved':
          this.view.set(result.view);
          this.saved.set({
            revision: result.view.revision,
            undo: isUndo ? null : previous,
            change,
            from: previous.value,
          });
          return;
        case 'stale':
          await this.reloadAfterConflict(slug);
          break;
        case 'forbidden':
          this.saved.set(null);
          this.notice.set({ kind: 'forbidden' });
          break;
        case 'invalid':
          this.notice.set({ kind: 'invalid', field: result.field });
          break;
        case 'hosted':
          this.notice.set({ kind: 'invalid', field: 'access.source' });
          break;
        case 'failed':
          this.notice.set({ kind: 'failed', change, isUndo });
          break;
      }
      this.resets.update((n) => n + 1);
    } finally {
      this.isSaving.set(false);
    }
  }

  /** The revision that won, shown as it is: the owner's change is dropped, and its Undo with it. */
  private async reloadAfterConflict(slug: string): Promise<void> {
    this.saved.set(null);
    const read = await this.client.load(slug);
    if (slug !== this.slug) {
      return;
    }
    if (read.ok) {
      this.view.set(read.view);
    }
    this.notice.set({ kind: 'stale' });
  }
}
