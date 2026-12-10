import type { InboxDto, InboxItemDto, QuestionDto, QuestionsDto } from '@shared/contracts';
import {
  ANSWERS,
  askOf,
  categoriesOf,
  categoryOf,
  itemSectionOf,
  kindOf,
  recommendationOf,
  sectionRank,
} from '@shared/owner-grammar';
import { withoutInvisibles } from '@shared/plain-text';
import type { IssueRecord } from './github-records';
import { ownerQuestionsFieldOf } from './owner-questions';
import { questionContextOf } from './question-context';
import { githubUrlOrNull, isTrustedAuthor } from './untrusted-text';

/**
 * The owner's inbox for one repository, as the plugin's `scripts/inbox` builds it and `brief.needs` lists it:
 * open issues without pull requests, the inbox and the run-log issues left out, classified, sorted by
 * section order and then issue number.
 */

/** Flags of the plugin's own bookkeeping issues, never an owner's item (`scripts/inbox`'s `mine`). */
export const INBOX_EXCLUDED_FLAGS: readonly string[] = ['team:inbox', 'team:run-log'];

/** The issues `scripts/inbox` classifies (`mine`). */
function ownerFacing(issues: readonly IssueRecord[]): IssueRecord[] {
  return issues.filter(
    (issue) => !issue.isPullRequest && !INBOX_EXCLUDED_FLAGS.some((flag) => issue.labels.includes(flag)),
  );
}

interface Classified {
  readonly issue: IssueRecord;
  readonly item: InboxItemDto;
}

function classified(issues: readonly IssueRecord[]): Classified[] {
  const found: Classified[] = [];
  for (const issue of ownerFacing(issues)) {
    const authorTrusted = isTrustedAuthor(issue);
    // #1321: a needs:owner issue whose team-written body asks owner questions is a question, not an action item.
    const section = itemSectionOf(issue.labels, kindOf(issue.labels), issue.body, authorTrusted);
    if (section === null) {
      continue;
    }
    // brief.needs: an empty answer line is no answer line (`issue.get("ask") or …` → None).
    const ask = askOf(issue.body) || null;
    found.push({
      issue,
      item: {
        section,
        number: issue.number,
        key: null,
        askId: null,
        // Titles come from any author: a bidi override or zero-width run could pose as another item (#287).
        title: withoutInvisibles(issue.title),
        url: githubUrlOrNull(issue.htmlUrl),
        ask,
        authorTrusted,
        category: categoryOf(issue.labels),
        categories: categoriesOf(issue.labels),
        recommendation: recommendationOf(ask),
        // An outsider's body never shapes the card (#276): only the team's own questions are read for context.
        context: authorTrusted ? questionContextOf(issue.body) : null,
        ...ownerQuestionsFieldOf(authorTrusted && section === 'question' ? issue.body : null),
      },
    });
  }
  return found.sort(
    (a, b) => sectionRank(a.item.section) - sectionRank(b.item.section) || a.item.number - b.item.number,
  );
}

/** `brief.needs` over a repository's open issues. */
export function needsOf(openIssues: readonly IssueRecord[]): InboxItemDto[] {
  return classified(openIssues).map(({ item }) => item);
}

export interface InboxInput {
  /** The repository's open issues (pull requests may be in the list; they are dropped). */
  readonly openIssues: readonly IssueRecord[];
  /** `team.reviewer_logins` of project.yml: empty means the agents may act as the owner. */
  readonly reviewerLogins: readonly string[];
  /** `owner/name`, already validated (`RepoName.fullName`): the owner checklist link is built from it. */
  readonly repoFullName: string;
}

export function buildInbox(input: InboxInput): InboxDto {
  // `scripts/inbox`: any open issue labelled team:paused (the run log) pauses the team.
  const paused = input.openIssues.find(
    (issue) => !issue.isPullRequest && issue.labels.includes('team:paused'),
  );
  const setup = input.reviewerLogins.length === 0;
  return {
    items: needsOf(input.openIssues),
    setup,
    setupUrl: setup
      ? `https://github.com/${input.repoFullName}/blob/HEAD/.product-team/owner-checklist.md`
      : null,
    paused: paused !== undefined,
    pausedUrl: paused === undefined ? null : githubUrlOrNull(paused.htmlUrl),
  };
}

/** Question cards: every inbox item with its body and the answers the owner grammar allows for its section. */
export function buildQuestions(openIssues: readonly IssueRecord[]): QuestionsDto {
  return {
    items: classified(openIssues).map(({ issue, item }): QuestionDto => ({
      ...item,
      body: issue.body,
      allowedCommands: ANSWERS[item.section],
    })),
  };
}
