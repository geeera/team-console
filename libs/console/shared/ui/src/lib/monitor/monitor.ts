import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * The monitor (#1160 M3, ADR 0012 decision 4): the ink screen of the team graph (#781) and analytics (#783) — a slow
 * colour field and the control-room palette, ink in both schemes. Everything inside reads the remapped tokens
 * (`tc-night`, tokens.css § 11c), so kit primitives put in it need no colours of their own. The caller owns the
 * element, its name and the layout inside. It leaves with its last screen (#1618 slice 17).
 *
 * ```html
 * <section tc-monitor aria-labelledby="pulse">…</section>
 * <a tc-monitor routerLink="run">Команда · шаг 3 из 20 → Открыть</a>
 * ```
 */
@Component({
  selector: '[tc-monitor], tc-monitor',
  template: '<ng-content />',
  styleUrl: './monitor.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-monitor tc-night' },
})
export class Monitor {}
