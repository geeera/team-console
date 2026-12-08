import {
  DESIGN_BOARD_PARTIALS,
  DESIGN_CUSTOM_SIZE_LIMITS,
  DESIGN_DOC_REASON_CODES,
  DESIGN_LINKED_PR_STATES,
  DESIGN_STAMPS,
  DESIGN_THEMES,
  isCommitSha,
  isDesignDevice,
  isDesignImageType,
  isGitHubPageUrl,
  type DesignBoardDecisionDto,
  type DesignBoardDto,
  type DesignBoardFeatureDto,
  type DesignBoardFrameDto,
  type DesignBoardLinksDto,
  type DesignBoardPartial,
  type DesignBoardRoundDto,
  type DesignBoardScreenDto,
  type DesignDocReason,
  type DesignFrameDevice,
  type DesignInteractiveDto,
  type DesignLinkedPrDto,
  type DesignStamp,
  type DesignTheme,
} from '@shared/contracts';

type JsonRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

function isIssueNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isRepoPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.startsWith('docs/design/') &&
    value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
  );
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

/** Keeps the items `parse` accepts: one bad entry of repository text costs that entry, never the board. */
function listOf<T>(value: unknown, parse: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((item) => {
    const parsed = parse(item);
    return parsed === null ? [] : [parsed];
  });
}

function screenOf(value: unknown): DesignBoardScreenDto | null {
  if (
    !isRecord(value) ||
    !isRepoPath(value['path']) ||
    typeof value['file'] !== 'string' ||
    typeof value['caption'] !== 'string' ||
    !isDesignImageType(value['type']) ||
    !(value['device'] === null || isDesignDevice(value['device'])) ||
    !(value['theme'] === null || isOneOf(DESIGN_THEMES, value['theme'])) ||
    typeof value['state'] !== 'string' ||
    !isNullableString(value['variant']) ||
    typeof value['picked'] !== 'boolean' ||
    typeof value['size'] !== 'number' ||
    typeof value['tooLarge'] !== 'boolean'
  ) {
    return null;
  }
  return {
    path: value['path'],
    file: value['file'],
    caption: value['caption'],
    type: value['type'],
    device: value['device'],
    theme: value['theme'],
    state: value['state'],
    variant: value['variant'],
    picked: value['picked'],
    size: value['size'],
    tooLarge: value['tooLarge'],
  };
}

function frameDeviceOf(value: unknown): DesignFrameDevice | null {
  if (isDesignDevice(value)) return value;
  if (!isRecord(value)) return null;
  const { w, h } = value;
  const { min, maxW, maxH } = DESIGN_CUSTOM_SIZE_LIMITS;
  const fits = (size: unknown, max: number): size is number =>
    typeof size === 'number' && Number.isInteger(size) && size >= min && size <= max;
  return fits(w, maxW) && fits(h, maxH) ? { w, h } : null;
}

function frameOf(value: unknown): DesignBoardFrameDto | null {
  if (!isRecord(value)) return null;
  const device = frameDeviceOf(value['device']);
  const themes = value['themes'];
  if (
    typeof value['id'] !== 'string' ||
    typeof value['name'] !== 'string' ||
    typeof value['state'] !== 'string' ||
    device === null ||
    !Array.isArray(themes) ||
    themes.length === 0 ||
    !themes.every((theme) => isOneOf(DESIGN_THEMES, theme)) ||
    !isNullableString(value['variant'])
  ) {
    return null;
  }
  return {
    id: value['id'],
    name: value['name'],
    state: value['state'],
    device,
    themes: themes as DesignTheme[],
    variant: value['variant'],
  };
}

function docReasonOf(value: unknown): DesignDocReason | null {
  if (
    !isRecord(value) ||
    !isOneOf(DESIGN_DOC_REASON_CODES, value['code']) ||
    typeof value['path'] !== 'string' ||
    typeof value['detail'] !== 'string'
  ) {
    return null;
  }
  const reason = { code: value['code'], path: value['path'], detail: value['detail'] };
  return typeof value['value'] === 'string' ? { ...reason, value: value['value'] } : reason;
}

function roundOf(value: unknown): DesignBoardRoundDto | null {
  if (!isRecord(value)) return null;
  const screens = listOf(value['screens'], screenOf);
  const frames = value['frames'] === null ? null : listOf(value['frames'], frameOf);
  const docInvalid = value['docInvalid'] === null ? null : docReasonOf(value['docInvalid']);
  if (
    !isNullableString(value['id']) ||
    !isNullableString(value['picked']) ||
    typeof value['live'] !== 'boolean' ||
    screens === null ||
    (value['frames'] !== null && frames === null) ||
    (value['docInvalid'] !== null && docInvalid === null)
  ) {
    return null;
  }
  return {
    id: value['id'],
    picked: value['picked'],
    live: value['live'],
    // A live round whose frames were all refused draws as screenshots, never as an empty live round.
    frames: frames !== null && frames.length > 0 ? frames : null,
    docInvalid,
    screens,
  };
}

function linkedPrOf(value: unknown): DesignLinkedPrDto | null {
  if (!isRecord(value) || !isIssueNumber(value['number'])) return null;
  const state = value['state'];
  return state === null || isOneOf(DESIGN_LINKED_PR_STATES, state)
    ? { number: value['number'], state }
    : null;
}

function linksOf(value: unknown): DesignBoardLinksDto | null {
  if (!isRecord(value) || !isGitHubPageUrl(value['issueUrl'])) return null;
  const designPr = value['designPr'];
  const isDesignPr =
    designPr === null ||
    (isRecord(designPr) && isIssueNumber(designPr['number']) && isGitHubPageUrl(designPr['url']));
  const prs = value['prs'] === null ? null : listOf(value['prs'], linkedPrOf);
  if (!isDesignPr || (value['prs'] !== null && prs === null)) return null;
  return {
    issueUrl: value['issueUrl'],
    designPr:
      designPr === null ? null : { number: designPr['number'] as number, url: designPr['url'] as string },
    prs,
  };
}

function interactiveOf(value: unknown): DesignInteractiveDto | null {
  return isRecord(value) && isRepoPath(value['path']) && isGitHubPageUrl(value['url'])
    ? { path: value['path'], url: value['url'] }
    : null;
}

function featureOf(value: unknown): DesignBoardFeatureDto | null {
  if (!isRecord(value)) return null;
  const links = linksOf(value['links']);
  const rounds = listOf(value['rounds'], roundOf);
  const decisions = value['decisions'];
  const stamp = value['stamp'];
  if (
    !isIssueNumber(value['issue']) ||
    typeof value['title'] !== 'string' ||
    !(value['state'] === null || value['state'] === 'open' || value['state'] === 'closed') ||
    !(stamp === null || isOneOf<DesignStamp>(DESIGN_STAMPS, stamp)) ||
    !isCommitSha(value['sha']) ||
    !(value['ref'] === 'pull-request' || value['ref'] === 'default-branch') ||
    links === null ||
    rounds === null ||
    !Array.isArray(decisions) ||
    !decisions.every((ref) => typeof ref === 'string')
  ) {
    return null;
  }
  return {
    issue: value['issue'],
    title: value['title'],
    state: value['state'],
    stamp,
    sha: value['sha'],
    ref: value['ref'],
    links,
    rounds,
    interactive: value['interactive'] === null ? null : interactiveOf(value['interactive']),
    decisions: decisions as string[],
  };
}

function decisionOf(value: unknown): DesignBoardDecisionDto | null {
  if (
    !isRecord(value) ||
    typeof value['ref'] !== 'string' ||
    value['ref'] === '' ||
    typeof value['title'] !== 'string' ||
    !isGitHubPageUrl(value['url']) ||
    !Array.isArray(value['mentions']) ||
    !value['mentions'].every(isIssueNumber)
  ) {
    return null;
  }
  return { ref: value['ref'], title: value['title'], url: value['url'], mentions: value['mentions'] };
}

/**
 * The checked board (#780 S4 read model), or `null` when the body is not its shape. A feature, round, screen or
 * decision that fails the check is left out rather than failing the board; partial reasons this build does not know
 * are dropped. Every string stays plain text for interpolation.
 */
export function designBoardOf(body: unknown): DesignBoardDto | null {
  if (!isRecord(body) || !isCommitSha(body['sha']) || typeof body['loadedAt'] !== 'string') return null;
  const features = listOf(body['features'], featureOf);
  const decisions = listOf(body['decisions'], decisionOf);
  const partial = body['partial'];
  if (features === null || decisions === null || !Array.isArray(partial)) return null;
  return {
    sha: body['sha'],
    loadedAt: body['loadedAt'],
    features,
    decisions,
    partial: partial.filter((reason): reason is DesignBoardPartial => isOneOf(DESIGN_BOARD_PARTIALS, reason)),
  };
}
