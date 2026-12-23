import { computed, effect, inject, type Signal, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Title } from '@angular/platform-browser';
import { NavigationEnd, Router } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import { TranslocoService } from '@console/shared/i18n';
import { filter, map } from 'rxjs';
import { documentTitleOf, pageTitleSourceOf } from './shell-location';

/**
 * Names the window after the screen (#1517 P2-9): «Решения — Team Console», so tabs, history and the window list tell
 * screens apart. A screen reader does not notice a single-page navigation, so each change after the first page is
 * also returned as an announcement for a polite live region the caller renders (not the CDK's `LiveAnnouncer`, which
 * would bring its module into the initial bundle). Call once from the root component's constructor; `appName` is
 * `null` until the Worker says which environment this is, and nothing is written before then (index.html's title
 * stands).
 */
export function syncDocumentTitle(appName: Signal<string | null>): Signal<string> {
  const router = inject(Router);
  const title = inject(Title);
  const transloco = inject(TranslocoService);
  const projects = inject(ProjectsStore);
  const announcement = signal('');

  const url = toSignal(
    router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    { initialValue: null },
  );
  // Re-reads the copy once a language's catalogue has loaded (each is a lazy chunk, #433).
  const catalogue = toSignal(transloco.selectTranslation(), { initialValue: null });

  const pageTitle = computed(() => {
    const name = appName();
    const current = url();
    if (name === null || current === null) {
      return null;
    }
    catalogue();
    const source = pageTitleSourceOf(current);
    const page =
      source.key === null
        ? null
        : transloco.translate(source.key, source.n === null ? undefined : { n: source.n });
    const project = source.slug === null ? null : (projects.bySlug(source.slug)?.displayName ?? null);
    return { title: documentTitleOf(name, page, project), path: current.split(/[?#]/, 1)[0] ?? current };
  });

  let shownPath: string | null = null;
  effect(() => {
    const shown = pageTitle();
    if (shown === null) {
      return;
    }
    title.setTitle(shown.title);
    // The browser reads the first page itself. A changed query (a filter, a range) is the same page, and a title that
    // only filled in (the project's name loaded, the language switched) is not a new one either.
    if (shownPath !== null && shownPath !== shown.path) {
      announcement.set(shown.title);
    }
    shownPath = shown.path;
  });
  return announcement.asReadonly();
}
