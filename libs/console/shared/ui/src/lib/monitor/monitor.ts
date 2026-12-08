import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** How a monitor looks in Paper Desk: `ink` (the default), or `plain`, where it draws nothing of its own (#1182). */
export type MonitorPaper = 'ink' | 'plain';

/**
 * The «Пульт» monitor (#1160 M3, ADR 0012 decision 4): the ink screen of the team graph (#781) and analytics (#783) —
 * the instrument grid, a slow colour field and the control-room palette. It is ink in both schemes and in Paper Desk
 * too: the monitor is the signature, not a skin detail. Everything inside reads the remapped tokens (`tc-night`), so
 * kit primitives put in it need no colours of their own. The caller owns the element, its name and the layout inside.
 *
 * A screen adopting «Пульт» on an existing line wraps it in `paper="plain"`: the ink and the frame appear under the
 * skin only, so Paper Desk keeps that screen as it was (base.css; the remap in tokens.css § 11c).
 *
 * ```html
 * <section tc-monitor aria-labelledby="pulse">…</section>
 * <div tc-monitor paper="plain"><p>Ждут ответа: 3</p></div>
 * <a tc-monitor routerLink="run">Команда · шаг 3 из 20 → Открыть</a>
 * ```
 */
@Component({
  selector: '[tc-monitor], tc-monitor',
  template: '<ng-content />',
  styleUrl: './monitor.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-monitor',
    '[class.tc-night]': 'paper() === "ink"',
    '[class.tc-monitor--plain]': 'paper() === "plain"',
  },
})
export class Monitor {
  readonly paper = input<MonitorPaper>('ink');
}
