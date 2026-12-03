import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  Button,
  Chip,
  Icon,
  IconButton,
  LiveDot,
  Meter,
  Recommendation,
  Segment,
  SegmentedRadio,
  Switch,
  type IconName,
} from '@console/shared/ui';
import { GLYPHS, TeamGraphProto } from '../design-781/team-graph-proto';
import { RUNNING, type NodeId } from '../design-781/team-graph.mock';
import {
  C,
  LANES,
  PROJECTS,
  QUESTIONS,
  ROLES,
  RUNNERS,
  TASK_EVENTS,
  TIER_WORD,
  VERDICTS,
  type Family,
  type PcScreen,
} from './pult-console.mock';

// Design exploration for #1160: the console's key screens over mock data, in Paper Desk or in the «Пульт» skin.
// The skin is only `data-skin="pult"` on the host (tokens.css § 11c remaps the semantic tokens); this component's
// stylesheet uses semantic tokens alone, so the same markup renders in every skin. The few signature pieces (the
// monitor, glyph hues, glow) are the kit primitives the migration plan proposes. Never exported from the lib.

export type PcDevice = 'mac' | 'phone';
export type PcSkin = 'paper' | 'pult';
export type PcScheme = 'day' | 'night';

/** One glyph per family, borrowed from the team graph's stages (#781) so a role reads the same everywhere. */
const FAMILY_GLYPH: Readonly<Record<Family, NodeId>> = {
  intake: 'pm',
  plan: 'orch',
  build: 'devs',
  check: 'qa',
  guard: 'security',
  ship: 'merge',
};

const PROJECT_SCREENS: readonly PcScreen[] = ['board', 'task', 'run', 'pr'];

@Component({
  selector: 'tc-pult-console-proto',
  imports: [
    Button,
    Chip,
    FormsModule,
    Icon,
    IconButton,
    LiveDot,
    Meter,
    NgTemplateOutlet,
    Recommendation,
    Segment,
    SegmentedRadio,
    Switch,
    TeamGraphProto,
  ],
  templateUrl: './pult-console-proto.html',
  styleUrl: './pult-console-proto.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'pc',
    lang: 'ru',
    '[attr.data-skin]': 'skin() === "pult" ? "pult" : null',
    '[attr.data-scheme]': 'skin() === "pult" ? scheme() : null',
    '[class.pc--phone]': 'device() === "phone"',
  },
})
export class PultConsoleProto {
  readonly screen = input<PcScreen>('overview');
  readonly device = input<PcDevice>('mac');
  readonly skin = input<PcSkin>('pult');
  readonly scheme = input<PcScheme>('night');

  protected readonly c = C;
  protected readonly projects = PROJECTS;
  protected readonly lanes = LANES;
  protected readonly tierWord = TIER_WORD;
  protected readonly events = TASK_EVENTS;
  protected readonly verdicts = VERDICTS;
  protected readonly roles = ROLES;
  protected readonly runners = RUNNERS;
  protected readonly questions = QUESTIONS;
  protected readonly graphScenario = RUNNING;
  protected readonly glyphs = GLYPHS;

  protected readonly inProject = computed(() => PROJECT_SCREENS.includes(this.screen()));
  protected readonly isSettings = computed(() => ['settings-team', 'runners'].includes(this.screen()));
  protected readonly tabIcons: readonly IconName[] = ['question', 'chat', 'board', 'stack', 'play'];

  protected readonly pageTitle = computed(() => {
    const titles: Readonly<Record<PcScreen, string>> = {
      overview: C.overviewTitle,
      board: 'team-console',
      task: 'team-console',
      run: 'team-console',
      pr: 'team-console',
      'settings-team': C.settings,
      runners: C.settings,
      'needs-you': C.needsYouTitle,
      'sign-in': C.product,
    };
    return titles[this.screen()];
  });

  protected glyphOf(family: Family): NodeId {
    return FAMILY_GLYPH[family];
  }
}
