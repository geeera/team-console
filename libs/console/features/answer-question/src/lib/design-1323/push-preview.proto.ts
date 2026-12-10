import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Icon } from '@console/shared/ui';
import { fill, type ProtoCopy } from './owner-decisions.copy';
import type { ProtoItem } from './owner-decisions.mock';

export type PushPlatform = 'android' | 'ios' | 'chrome' | 'safari';

/**
 * The push as each platform draws it (UX spec §5). The OS draws the notification, not the console: this is a sketch
 * on the «Пульт» night palette, only to show what the owner sees — the same words everywhere, and the
 * «Как рекомендовано» action only where the platform has actions (Android and desktop Chrome / Edge).
 */
@Component({
  selector: 'tc-proto-push-preview',
  imports: [Icon],
  template: `
    <div class="push" [attr.data-platform]="platform()">
      @if (isPhone()) {
        <p class="push__clock">{{ copy().lockTime }}</p>
        <p class="push__date">{{ copy().lockDate }}</p>
      }
      <article class="push__note" [attr.aria-label]="title()">
        <header class="push__app">
          <span class="push__icon" aria-hidden="true">{{ copy().pushIcon }}</span>
          <span>{{ copy().pushApp }}</span>
          <span class="push__when">· {{ copy().pushNow }}</span>
        </header>
        <p class="push__title">{{ title() }}</p>
        <p class="push__body">#{{ proto().item.number }} {{ proto().item.title }}</p>
        @if (hasAction()) {
          <div class="push__actions">
            <span class="push__action">{{ copy().pushAction }}</span>
          </div>
        }
      </article>
      <p class="push__caption">
        <tc-icon [name]="hasAction() ? 'bell' : 'bell-off'" size="sm" />
        {{ hasAction() ? copy().pushAndroidNote : copy().pushIosNote }}
      </p>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }

    .push {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      min-height: 100%;
      padding: var(--space-12) var(--space-4) var(--space-6);
      background:
        radial-gradient(
          120% 60% at 20% 0%,
          color-mix(in srgb, var(--night-ship) 45%, transparent),
          transparent
        ),
        radial-gradient(
          90% 50% at 100% 100%,
          color-mix(in srgb, var(--night-check) 35%, transparent),
          transparent
        ),
        var(--night-bg);
      color: var(--night-text);
      font-family:
        system-ui,
        -apple-system,
        'Roboto',
        sans-serif;
    }

    .push[data-platform='chrome'],
    .push[data-platform='safari'] {
      align-items: flex-end;
      padding: var(--space-4);
      min-height: 0;
      border-radius: var(--r-md);
    }

    .push__clock {
      margin: 0;
      text-align: center;
      font-size: calc(var(--fs-2xl) * 2.6);
      font-weight: var(--fw-semibold);
      line-height: var(--lh-none);
    }

    .push__date {
      margin: 0 0 var(--space-8);
      text-align: center;
      color: var(--night-text-2);
      font-size: var(--fs-md);
    }

    .push__note {
      display: grid;
      gap: var(--space-1);
      width: 100%;
      max-width: calc(var(--dialog-max-w) - var(--space-8));
      padding: var(--space-3) var(--space-4);
      border-radius: var(--r-lg);
      background: color-mix(in srgb, var(--night-surface) 88%, transparent);
      box-shadow: var(--shadow-2);
      backdrop-filter: blur(12px);
      align-self: center;
    }

    .push[data-platform='android'] .push__note,
    .push[data-platform='chrome'] .push__note {
      border-radius: var(--r-md);
    }

    .push__app {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      color: var(--night-text-2);
      font-size: var(--fs-xs);
    }

    .push__icon {
      display: inline-grid;
      place-items: center;
      width: var(--space-5);
      height: var(--space-5);
      border-radius: var(--r-sm);
      background: var(--night-build);
      color: var(--night-bg);
      font-size: var(--fs-2xs);
      font-weight: var(--fw-bold);
    }

    .push[data-platform='android'] .push__icon,
    .push[data-platform='chrome'] .push__icon {
      border-radius: var(--r-round);
    }

    .push__title {
      margin: 0;
      font-size: var(--fs-md);
      font-weight: var(--fw-semibold);
    }

    .push__body {
      margin: 0;
      color: var(--night-text-2);
      font-size: var(--fs-sm);
      line-height: var(--lh-snug);
    }

    .push__actions {
      display: flex;
      gap: var(--space-4);
      margin-top: var(--space-2);
      padding-top: var(--space-2);
      border-top: var(--border-w) solid var(--night-border);
    }

    .push__action {
      color: var(--night-build);
      font-size: var(--fs-sm);
      font-weight: var(--fw-semibold);
    }

    .push__caption {
      display: flex;
      align-items: flex-start;
      gap: var(--space-2);
      max-width: calc(var(--dialog-max-w) - var(--space-8));
      margin: auto auto 0;
      color: var(--night-text-2);
      font-size: var(--fs-xs);
      line-height: var(--lh-snug);
    }

    .push[data-platform='chrome'] .push__caption,
    .push[data-platform='safari'] .push__caption {
      margin: 0;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProtoPushPreview {
  readonly platform = input.required<PushPlatform>();
  readonly proto = input.required<ProtoItem>();
  readonly copy = input.required<ProtoCopy>();

  protected readonly isPhone = computed(() => this.platform() === 'android' || this.platform() === 'ios');
  protected readonly hasAction = computed(
    () => this.platform() === 'android' || this.platform() === 'chrome',
  );
  protected readonly title = computed(() =>
    fill(this.copy().pushTitle, { project: this.proto().item.project.name }),
  );
}
