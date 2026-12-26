import {
  isLiveJob,
  nowLineOf,
  runPhaseOf,
  type NowLine,
  type RunPhase,
} from '@console/entities/orchestration';
import { projectQuestionsRouteOf } from '@console/entities/project';
import type { QuestionItem } from '@console/entities/question';
import { ORCHESTRATE_MAX_STEPS, type OrchestrationRunDto } from '@shared/contracts';

/**
 * What the chat's rails show (#1643, design 1618 §Chat): beside the conversation, what waits for the owner and what
 * the team is working on — from the reads the console already has (the project's questions, the team run), never a
 * request of their own.
 */

/** The rail names the first questions; the link under them says how many there are. */
export const RAIL_QUESTIONS_SHOWN = 3;
/** The rail lists the first live tasks; «Открыть доску» has the rest. */
export const RAIL_WORK_ROWS_SHOWN = 5;

export interface RailQuestion {
  readonly number: number;
  readonly title: string;
  /** `questions.section.<section>`: what kind of decision waits. */
  readonly sectionKey: string;
  /** A console item opens its task screen, where it is answered (#435); a GitHub issue opens the Questions section. */
  readonly link: readonly string[];
}

export function railQuestionsOf(items: readonly QuestionItem[], slug: string): readonly RailQuestion[] {
  return items.slice(0, RAIL_QUESTIONS_SHOWN).map((item) => ({
    number: item.number,
    title: item.title,
    sectionKey: `questions.section.${item.section}`,
    link: item.key ? ['/p', slug, 't', String(item.number)] : projectQuestionsRouteOf(slug),
  }));
}

export interface RailWorkRow {
  /** The child job's id. */
  readonly key: string;
  readonly kind: 'task' | 'review';
  readonly items: readonly number[];
  /** `teamConfig.role.name.<role>`; `null` for a job whose role is blank. */
  readonly roleKey: string | null;
  /** `jobs.state.<state>`. */
  readonly stateKey: string;
  readonly prNumber: number | null;
  /** The first item's task screen; a review without an item has none. */
  readonly link: readonly string[] | null;
}

export interface RailWork {
  readonly phase: RunPhase | null;
  /** The run's one sentence, or `null` where there is nothing to say (no run, a stalled one). */
  readonly line: NowLine | null;
  readonly rows: readonly RailWorkRow[];
  /** How many live children the rows leave out. */
  readonly more: number;
  /** Nothing is being worked on: no run, or one that ended. */
  readonly isEmpty: boolean;
}

export function railWorkOf(run: OrchestrationRunDto | null, slug: string, nowMs: number): RailWork {
  if (run === null) {
    return { phase: null, line: null, rows: [], more: 0, isEmpty: true };
  }
  const phase = runPhaseOf(run, nowMs);
  if (phase === 'never' || phase === 'ended') {
    return { phase, line: null, rows: [], more: 0, isEmpty: true };
  }
  const seen = new Set<string>();
  const live: RailWorkRow[] = [];
  // Steps come newest first and a step's children oldest first: the newest step's work reads first.
  for (const step of run.steps) {
    for (const child of step.children) {
      if (!isLiveJob(child.job) || seen.has(child.job.id)) {
        continue;
      }
      seen.add(child.job.id);
      const first = child.job.items[0];
      live.push({
        key: child.job.id,
        kind: child.job.kind === 'review' ? 'review' : 'task',
        items: child.job.items,
        roleKey: child.job.role === '' ? null : `teamConfig.role.name.${child.job.role}`,
        stateKey: `jobs.state.${child.job.state}`,
        prNumber: child.prNumber,
        link: first === undefined ? null : ['/p', slug, 't', String(first)],
      });
    }
  }
  const rows = live.slice(0, RAIL_WORK_ROWS_SHOWN);
  return {
    phase,
    line: nowLineOf(run, phase, ORCHESTRATE_MAX_STEPS),
    rows,
    more: live.length - rows.length,
    isEmpty: false,
  };
}
