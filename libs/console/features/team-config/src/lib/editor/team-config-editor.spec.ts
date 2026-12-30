import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import { openSelect } from '@console/shared/ui/testing';
import {
  LANGUAGE_INFO,
  NEVER_OFF_ROLES,
  TEAM_CONFIG_SCHEMA,
  TEAM_LANGUAGES,
  type TeamConfig,
  type TeamConfigDto,
  type TeamStatusDto,
} from '@shared/contracts';
import { teamStatusUrl, teamResumeUrl } from '@console/entities/team-run';
import { teamConfigUrlOf } from '@console/entities/team-config';
import { teamConfigViewOf, teamStatusOf } from '../testing';
import { TeamConfigEditor } from './team-config-editor';

const URL = teamConfigUrlOf('acme');
const stored: TeamConfig = {
  schema: TEAM_CONFIG_SCHEMA,
  access: { source: 'api_key' },
  roles: { qa: { model: 'claude-sonnet-5', effort: 'medium' } },
};

async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }
}

const overlay = (): HTMLElement => document.querySelector('.cdk-overlay-container') as HTMLElement;

async function open(
  view: TeamConfigDto,
  status: TeamStatusDto | null = null,
  focus: string | null = null,
  fragment: string | null = null,
): Promise<{
  fixture: ComponentFixture<TeamConfigEditor>;
  http: HttpTestingController;
  el: HTMLElement;
  t: (key: string, params?: Record<string, unknown>) => string;
}> {
  TestBed.configureTestingModule({
    providers: [provideConsoleI18n(), provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
  });
  const fixture = TestBed.createComponent(TeamConfigEditor);
  fixture.componentRef.setInput('slug', 'acme');
  fixture.componentRef.setInput('projectName', 'Acme');
  fixture.componentRef.setInput('focus', focus);
  fixture.componentRef.setInput('fragment', fragment);
  fixture.detectChanges();
  const http = TestBed.inject(HttpTestingController);
  const statusRequest = http.expectOne(teamStatusUrl('acme'));
  if (status === null) {
    statusRequest.flush('x', { status: 500, statusText: 'x' });
  } else {
    statusRequest.flush(status);
  }
  http.expectOne(URL).flush(view);
  await settle(fixture);
  const transloco = TestBed.inject(TranslocoService);
  return {
    fixture,
    http,
    el: fixture.nativeElement as HTMLElement,
    t: (key, params) => transloco.translate(key, params),
  };
}

const testId = (el: HTMLElement, id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);

describe('TeamConfigEditor', () => {
  afterEach(() =>
    document.querySelectorAll('.cdk-overlay-container').forEach((node) => (node.innerHTML = '')),
  );

  it('locks the five never-off roles with their reason and gives security no switch', async () => {
    const { el, t } = await open(teamConfigViewOf(stored));
    for (const role of NEVER_OFF_ROLES) {
      const row = testId(el, `role-${role}`) as HTMLElement;
      const toggle = row.querySelector('[role="switch"]') as HTMLElement;
      expect(toggle.getAttribute('aria-disabled')).toBe('true');
      expect(toggle.getAttribute('aria-checked')).toBe('true');
      // #1649: «Always on» under the name, then the list's one line on why, read as the switch's description.
      const description = (toggle.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent?.trim());
      expect(description).toEqual([t('teamConfig.role.lockedShort'), t('teamConfig.role.lockedLead')]);
    }
    const security = testId(el, 'role-security') as HTMLElement;
    expect(security.querySelector('[role="switch"]')).toBeNull();
    expect(security.textContent).toContain(t('teamConfig.role.security'));
  });

  it('marks an overridden role and counts it in the preset line', async () => {
    const { el, t } = await open(teamConfigViewOf(stored));
    expect(testId(testId(el, 'role-qa') as HTMLElement, 'role-override')?.textContent).toContain(
      t('teamConfig.role.override'),
    );
    expect(testId(el, 'role-dev')?.querySelector('[data-testid="role-override"]')).toBeNull();
    expect(testId(el, 'preset-line')?.textContent).toContain('1');
  });

  it('gives every role its glyph and model hue, a helper role its own (#1259)', async () => {
    const { el } = await open(teamConfigViewOf(stored));
    const qa = testId(el, 'role-qa') as HTMLElement;
    expect(qa.style.getPropertyValue('--role-hue')).toBe('var(--role-check)');
    expect(testId(qa, 'role-glyph')).not.toBeNull();
    expect(qa.querySelector('[data-testid="role-model"] .role-row__hue')).not.toBeNull();
    const architect = testId(el, 'role-architect') as HTMLElement;
    expect(architect.style.getPropertyValue('--role-hue')).toBe('var(--role-plan)');
    expect(testId(architect, 'role-glyph')).not.toBeNull();
    expect(architect.querySelector('[data-testid="role-model"] .role-row__hue')).not.toBeNull();
  });

  it('reads a role’s limits as one line and wraps them only between their parts (#1649)', async () => {
    const { el } = await open(teamConfigViewOf(stored));
    const limits = testId(testId(el, 'role-qa') as HTMLElement, 'role-limits') as HTMLElement;
    const parts = [...limits.querySelectorAll('.role-row__limit')].map((part) => part.textContent);
    expect(parts).toHaveLength(3);
    expect(limits.textContent?.replace(/\s+/g, ' ').trim()).toBe(parts.join(' · '));
  });

  it('shows a member every value as text: no switch, no input, no save bar, the read-only note', async () => {
    const { el, t } = await open(teamConfigViewOf(stored, { canManage: false }));
    expect(el.querySelectorAll('[role="switch"], input, textarea, button[tc-picker]').length).toBe(0);
    expect(testId(el, 'team-read-only')?.textContent).toContain(t('teamConfig.readOnly'));
    expect(testId(el, 'save-bar')).toBeNull();
    expect(testId(testId(el, 'role-qa') as HTMLElement, 'role-model')?.textContent).toContain('Sonnet 5');
  });

  it('says why the subscription is off while a hosted runner can reach the project', async () => {
    const { el, t } = await open(teamConfigViewOf(stored, { subscriptionBlocked: true }));
    const radio = testId(el, 'access-subscription') as HTMLInputElement;
    expect(radio.closest('label')?.getAttribute('aria-disabled') ?? radio.getAttribute('aria-disabled')).toBe(
      'true',
    );
    expect(radio.getAttribute('aria-describedby')).toContain('-blocked');
    expect(testId(el, 'access-blocked')?.textContent).toContain(t('teamConfig.access.blocked'));
    expect(testId(el, 'access-runners')).not.toBeNull();
  });

  it('holds the reviewer context under a subscription: off with its reason, a click changes nothing (#1293)', async () => {
    const { fixture, el } = await open(teamConfigViewOf({ ...stored, access: { source: 'subscription' } }));
    const group = testId(el, 'cost-context') as HTMLElement;
    expect(group.classList).toContain('tc-segmented--off');
    const radios = [...group.querySelectorAll<HTMLInputElement>('input[type=radio]')];
    const before = radios.map((radio) => radio.checked);
    const other = radios.find((radio) => !radio.checked) as HTMLInputElement;
    expect(other.getAttribute('aria-disabled')).toBe('true');
    expect(other.getAttribute('aria-describedby')).toBe('tc-team-cost-off tc-team-context-hint');
    expect(other.disabled).toBe(false);

    other.click();
    await settle(fixture);
    expect(radios.map((radio) => radio.checked)).toEqual(before);
    expect(testId(el, 'save-bar')).toBeNull();
  });

  it('shows the Batch API off with its reason and the unsupported status (#689)', async () => {
    const { el, t } = await open(teamConfigViewOf(stored));
    const toggle = testId(el, 'cost-batch-api') as HTMLElement;
    expect(toggle.getAttribute('aria-disabled')).toBe('true');
    expect(testId(el, 'cost-batch-reason')?.textContent).toContain(t('teamConfig.rules.cost.batchReason'));
    expect(testId(el, 'cost-batch-status')?.textContent).toContain(t('teamConfig.rules.cost.batchStatus'));
  });

  it('offers the suggested budget as a hint and never fills it in', async () => {
    const { el } = await open(teamConfigViewOf({ schema: TEAM_CONFIG_SCHEMA, preset: 'recommended' }));
    const field = testId(el, 'input-budget.monthly_usd') as HTMLInputElement;
    expect(field.value).toBe('');
    expect(el.textContent?.replace(/\s/g, ' ')).toContain('700 $');
  });

  it('counts an edit in the save bar and saves it through the review, focusing the title', async () => {
    const { fixture, el, http, t } = await open(teamConfigViewOf(stored, { revision: 4 }));
    const field = testId(el, 'input-budget.monthly_usd') as HTMLInputElement;
    field.value = '250';
    field.dispatchEvent(new Event('input'));
    await settle(fixture);
    expect(testId(el, 'save-bar-count')?.textContent).toContain('1');
    (testId(el, 'save-bar-review') as HTMLButtonElement).click();
    await settle(fixture);
    expect(
      overlay().querySelector('[data-testid="changes-table"]')?.textContent?.replace(/\s/g, ' '),
    ).toContain('250 $');
    (overlay().querySelector('[data-testid="review-save"]') as HTMLButtonElement).click();
    await settle(fixture);
    const request = http.expectOne((req) => req.method === 'PUT');
    expect(request.request.headers.get('If-Match')).toBe('"4"');
    request.flush(teamConfigViewOf({ ...stored, budget: { monthly_usd: 250 } }, { revision: 5 }));
    await settle(fixture);
    expect(testId(el, 'save-bar')).toBeNull();
    expect(testId(el, 'team-revision')?.textContent).toContain('5');
    expect(document.activeElement).toBe(testId(el, 'team-title'));
    expect(t('teamConfig.saved', { n: 5 })).toContain('5');
  });

  it('blocks the review while a typed value is out of range, saying why', async () => {
    const { fixture, el, t } = await open(teamConfigViewOf(stored));
    const field = testId(el, 'input-sprint.length_days') as HTMLInputElement;
    field.value = '99';
    field.dispatchEvent(new Event('input'));
    await settle(fixture);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(testId(el, 'save-bar-review')?.getAttribute('aria-disabled')).toBe('true');
    expect(testId(el, 'save-bar-reason')?.textContent).toContain(t('teamConfig.bar.invalid'));

    // QA on #1500: leaving the field keeps the text and its error, and correcting it lets the review go.
    field.dispatchEvent(new Event('blur'));
    await settle(fixture);
    expect(field.value).toBe('99');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(testId(el, 'save-bar-review')?.getAttribute('aria-disabled')).toBe('true');
    field.value = '21';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('blur'));
    await settle(fixture);
    expect(field.getAttribute('aria-invalid')).toBeNull();
    expect(testId(el, 'save-bar-review')?.getAttribute('aria-disabled')).not.toBe('true');
  });

  it('a preset that leaves a number as it was still replaces invalid text typed over it (#1423 S9b)', async () => {
    const { fixture, el } = await open(teamConfigViewOf(stored));
    const field = testId(el, 'input-sprint.length_days') as HTMLInputElement;
    const saved = field.value;
    field.value = 'abc';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('blur'));
    await settle(fixture);
    expect(field.value).toBe('abc');
    expect(field.getAttribute('aria-invalid')).toBe('true');

    // Reset to the preset: the sprint length is the same value, the typed text goes with it.
    testId(el, 'preset-reset')?.click();
    await settle(fixture);
    expect(field.value).toBe(saved);
    expect(field.getAttribute('aria-invalid')).toBeNull();
    expect(testId(el, 'save-bar-review')?.getAttribute('aria-disabled')).not.toBe('true');
  });

  it('names every team language in its own tongue and marks each with its lang (#1423 V8)', async () => {
    const { fixture, el } = await open(teamConfigViewOf(stored));
    const trigger = testId(el, 'team-language') as HTMLElement;
    expect(trigger.querySelector('.tc-select__value')?.getAttribute('lang')).toBe('ru');
    const listbox = await openSelect(trigger);
    const options = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]')).map((option) => {
      const label = option.querySelector('.tc-select-panel__label');
      return [option.dataset['value'], label?.textContent?.trim(), label?.getAttribute('lang')];
    });
    expect(options).toEqual(
      TEAM_LANGUAGES.map((language) => [language, LANGUAGE_INFO[language].nativeName, language]),
    );
    listbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle(fixture);
  });

  it('shows the current reason as text beside the revision, Import and History to the owner, History alone to a member', async () => {
    const reason = '<img src=x onerror="alert(1)"> raised QA turns';
    const owner = await open(teamConfigViewOf(stored, { revision: 12, reason, updatedByName: 'anna' }));
    expect(testId(owner.el, 'team-revision-reason')?.textContent).toBe(reason);
    expect(owner.el.querySelector('img')).toBeNull();
    expect(testId(owner.el, 'team-import')?.textContent).toContain(owner.t('teamConfig.import.title'));
    expect(testId(owner.el, 'team-history')).not.toBeNull();
    TestBed.resetTestingModule();
    const member = await open(teamConfigViewOf(stored, { canManage: false }));
    expect(testId(member.el, 'team-import')).toBeNull();
    expect(testId(member.el, 'team-history')).not.toBeNull();
  });

  it('shows Budget used up with the figures; Raise budget unfolds Limits and focuses the budget', async () => {
    const status = teamStatusOf({
      state: 'paused-by-budget',
      budget: { month: '2026-11', spentUsd: 200, budgetUsd: 200, waivedAt: null },
    });
    const { el, t, fixture } = await open(
      teamConfigViewOf({ ...stored, budget: { monthly_usd: 200 } }),
      status,
    );
    const callout = testId(el, 'team-budget-stop') as HTMLElement;
    expect(callout.querySelector('h2')?.textContent).toContain(t('teamConfig.budget.title'));
    expect(testId(callout, 'team-budget-body')?.textContent?.replace(/\s/g, ' ')).toContain(
      'потрачено 200 $ из 200 $',
    );
    testId(callout, 'team-budget-raise')?.click();
    await settle(fixture);
    expect(document.activeElement?.getAttribute('data-testid')).toBe('input-budget.monthly_usd');
  });

  it('Resume this month asks the one line first and resumes through the shared action', async () => {
    const status = teamStatusOf({
      state: 'paused-by-budget',
      budget: { month: '2026-11', spentUsd: 200, budgetUsd: 200, waivedAt: null },
    });
    const { el, http, fixture } = await open(teamConfigViewOf(stored), status);
    testId(el, 'team-budget-resume')?.click();
    await settle(fixture);
    expect(overlay().textContent?.replace(/\s/g, ' ')).toContain('Расходы могут превысить 200 $.');
    (overlay().querySelector('.tc-confirm__ok') as HTMLButtonElement).click();
    await settle(fixture);
    const resume = http.expectOne(teamResumeUrl('acme'));
    expect(resume.request.body).toEqual({ waiveBudget: true });
    resume.flush({});
    await settle(fixture);
    http.expectOne(teamStatusUrl('acme')).flush(teamStatusOf());
    await settle(fixture);
    expect(testId(el, 'team-budget-stop')).toBeNull();
  });

  it('a member sees the stop without its actions and, sent no spend or budget (#1419, #1428), without an amount', async () => {
    const status = teamStatusOf({
      state: 'paused-by-budget',
      budget: { month: '2026-11', waivedAt: null },
    });
    const { el } = await open(teamConfigViewOf(stored, { canManage: false }), status);
    expect(testId(el, 'team-budget-readonly')).not.toBeNull();
    expect(testId(el, 'team-budget-resume')).toBeNull();
    expect(testId(el, 'team-budget-body')?.textContent?.trim().replace(/\s/g, ' ')).toBe(
      'Команда остановилась: бюджет за ноябрь исчерпан. Идущие задачи завершены, новые не начнутся.',
    );
  });

  it('an owner without a budget gets no stop callout (budgetUsd: null is "no budget", not hidden)', async () => {
    const status = teamStatusOf({
      state: 'paused-by-budget',
      budget: { month: '2026-11', spentUsd: 3, budgetUsd: null, waivedAt: null },
    });
    const { el } = await open(teamConfigViewOf(stored), status);
    expect(testId(el, 'team-budget-stop')).toBeNull();
  });

  it('a member sees a waived month without an amount or "no limit" in the title (#1419, #1428, #1446)', async () => {
    const status = teamStatusOf({
      budget: { month: '2026-11', waivedAt: '2026-11-16T09:00:00.000Z' },
    });
    const { el, t } = await open(teamConfigViewOf(stored, { canManage: false }), status);
    const body = testId(el, 'team-waived-body')?.textContent?.trim().replace(/\s/g, ' ') ?? '';
    expect(body).toContain('выбрано «Возобновить на этот месяц»: бюджет не остановит команду до 1 декабря.');
    expect(body).not.toContain('Потрачено');
    expect(body).not.toContain('$');
    const title = testId(el, 'team-waived')?.querySelector('h3')?.textContent?.trim() ?? '';
    expect(title).toBe(t('teamConfig.budget.waivedTitleMember', { month: 'Ноябрь' }));
    expect(title).not.toContain('лимит');
    // #1457: "a changed budget ends the exception" names an owner-only action, so a member's line stays empty.
    expect(testId(el, 'team-waived-ends')?.textContent?.trim()).toBe('');
  });

  it('a member’s Limits shows no budget amount and never "no limit" (#1428)', async () => {
    const { el, t } = await open(
      teamConfigViewOf({ ...stored, budget: { monthly_usd: 300 } }, { canManage: false }),
    );
    expect(testId(el, 'input-budget.monthly_usd')).toBeNull();
    expect(testId(el, 'team-budget-owner-only')?.textContent?.trim()).toBe(
      t('teamConfig.limits.budgetOwnerOnly'),
    );
    expect(el.textContent).not.toContain(t('teamConfig.value.noBudget'));
    expect(el.textContent).not.toContain('300');
    // #1446: the generic overshoot help line also names the budget's shape, so a member gets neither.
    expect(testId(el, 'team-budget-overshoot')).toBeNull();
  });

  it('the owner’s Limits keeps the overshoot help line (#1446 leaves the owner as is)', async () => {
    const { el, t } = await open(teamConfigViewOf({ ...stored, budget: { monthly_usd: 300 } }));
    expect(testId(el, 'team-budget-overshoot')?.textContent?.trim()).toBe(t('teamConfig.limits.overshoot'));
  });

  it('the owner’s Limits shows the budget field (#1428 leaves the owner as is)', async () => {
    const { el } = await open(teamConfigViewOf({ ...stored, budget: { monthly_usd: 300 } }));
    expect(testId(el, 'team-budget-owner-only')).toBeNull();
    expect(testId(el, 'input-budget.monthly_usd')).not.toBeNull();
  });

  describe('the section index (#1423 S4a/S4b)', () => {
    const entries = (el: HTMLElement): { title: string; summary: string }[] =>
      [...(testId(el, 'team-index')?.querySelectorAll('li') ?? [])].map((item) => ({
        title: item.querySelector('a')?.textContent?.trim() ?? '',
        summary: item.querySelector('.tc-section-index__summary')?.textContent?.trim() ?? '',
      }));

    it('names every section with its value: preset, access, roles on, the month’s budget, the QA gate', async () => {
      const { el, t } = await open(teamConfigViewOf({ ...stored, budget: { monthly_usd: 300 } }));
      const index = entries(el);
      expect(index.map((entry) => entry.title)).toEqual(
        ['preset', 'access', 'roles', 'limits', 'rules'].map((name) => t(`teamConfig.section.${name}`)),
      );
      expect(index[1]?.summary).toBe(t('teamConfig.value.api_key'));
      expect(index[2]?.summary).toMatch(/\d+/);
      expect(index[3]?.summary).toContain('300');
      expect(index[4]?.summary.startsWith(`${t('teamConfig.rules.gate.qa')}: `)).toBe(true);
    });

    it('says «no budget» to an owner without one and never names an amount to a member', async () => {
      const owner = await open(teamConfigViewOf(stored));
      expect(entries(owner.el)[3]?.summary).toBe(owner.t('teamConfig.value.noBudget'));
      TestBed.resetTestingModule();
      const member = await open(
        teamConfigViewOf({ ...stored, budget: { monthly_usd: 300 } }, { canManage: false }),
      );
      expect(entries(member.el)[3]?.summary).toBe(member.t('teamConfig.value.ownerOnly'));
      expect(testId(member.el, 'team-index')?.textContent).not.toContain('300');
    });

    it('follows the draft: switching a role changes the roles count, the rest stays', async () => {
      const { fixture, el, t } = await open(teamConfigViewOf(stored));
      const before = entries(el)[2]?.summary;
      (testId(el, 'role-architect')?.querySelector('[role="switch"]') as HTMLElement).click();
      await settle(fixture);
      expect(entries(el)[2]?.summary).not.toBe(before);
      expect(entries(el)[1]?.summary).toBe(t('teamConfig.value.api_key'));
    });

    it('a pick unfolds the section, marks it current and focuses its heading toggle', async () => {
      const { fixture, el } = await open(teamConfigViewOf(stored));
      const toggle = testId(el, 'section-toggle-limits') as HTMLElement;
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      const link = el.querySelector('[data-testid="section-index-tc-team-limits"]') as HTMLAnchorElement;
      expect(link.getAttribute('href')).toBe('#tc-team-limits');
      expect(el.querySelector('#tc-team-limits')?.getAttribute('data-testid')).toBe('section-limits');
      link.click();
      await settle(fixture);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(toggle);
      expect(link.getAttribute('aria-current')).toBe('location');
    });
  });

  it('says the month is waived and that a changed budget ends the waiver', async () => {
    const status = teamStatusOf({
      budget: { month: '2026-11', spentUsd: 212, budgetUsd: 200, waivedAt: '2026-11-16T09:00:00.000Z' },
    });
    const { el, t } = await open(teamConfigViewOf(stored), status);
    const waived = testId(el, 'team-waived') as HTMLElement;
    expect(waived.querySelector('h3')?.textContent?.trim()).toBe(
      t('teamConfig.budget.waivedTitle', { month: 'Ноябрь' }),
    );
    expect(testId(waived, 'team-waived-body')?.textContent).toContain('1 декабря');
    expect(testId(waived, 'team-waived-ends')?.textContent?.trim()).toBe(t('teamConfig.budget.waivedEnds'));
    expect(testId(el, 'team-budget-stop')).toBeNull();
  });

  it('opens at the budget when the link asked for it (?focus=budget)', async () => {
    const { fixture } = await open(teamConfigViewOf(stored), null, 'budget');
    await settle(fixture);
    expect(document.activeElement?.getAttribute('data-testid')).toBe('input-budget.monthly_usd');
  });

  it('scrolls to a role row and focuses its switch for #role-<role>', async () => {
    const { fixture, el } = await open(teamConfigViewOf(stored), null, null, 'role-dev');
    await settle(fixture);
    const row = el.querySelector('#role-dev') as HTMLElement;
    expect(row).toBe(testId(el, 'role-dev'));
    expect(document.activeElement).toBe(row.querySelector('[data-control="roles.dev.enabled"]'));
  });

  it('focuses the model button of security, which has no switch', async () => {
    const { fixture, el } = await open(teamConfigViewOf(stored), null, null, 'role-security');
    await settle(fixture);
    expect(document.activeElement).toBe(el.querySelector('[data-control="roles.security.model"]'));
  });

  it('focuses the first gate control for #gates', async () => {
    const { fixture, el } = await open(teamConfigViewOf(stored), null, null, 'gates');
    await settle(fixture);
    expect(el.querySelector('#gates')).not.toBeNull();
    expect(document.activeElement).toBe(el.querySelector('[data-control="gates.qa"]'));
  });

  it('does nothing for a fragment it does not know', async () => {
    const { fixture } = await open(teamConfigViewOf(stored), null, null, 'role-nobody');
    await settle(fixture);
    expect(document.activeElement).toBe(document.body);
  });

  it('only scrolls to a row for a member, who has no controls', async () => {
    const { fixture, el } = await open(teamConfigViewOf(stored, { canManage: false }), null, null, 'role-qa');
    await settle(fixture);
    expect(el.querySelector('#role-qa')).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it('while the budget is changed in a waived month, the note says it is capped again and the review row ends the waiver', async () => {
    const status = teamStatusOf({
      budget: { month: '2026-11', spentUsd: 212, budgetUsd: 200, waivedAt: '2026-11-16T09:00:00.000Z' },
    });
    const { el, t, fixture } = await open(
      teamConfigViewOf({ ...stored, budget: { monthly_usd: 200 } }),
      status,
    );
    const waived = testId(el, 'team-waived') as HTMLElement;
    expect(waived.getAttribute('data-editing')).toBeNull();
    const field = testId(el, 'input-budget.monthly_usd') as HTMLInputElement;
    field.value = '300';
    field.dispatchEvent(new Event('input'));
    await settle(fixture);
    expect(waived.getAttribute('data-editing')).toBe('true');
    expect(testId(waived, 'team-waived-ends')?.textContent?.replace(/\s/g, ' ')).toContain(
      'После сохранения ноябрь снова будет ограничен суммой 300 $.',
    );
    testId(el, 'save-bar-review')?.click();
    await settle(fixture);
    expect(overlay().querySelector('[data-testid="change-note-budget.monthly_usd"]')?.textContent).toBe(
      t('teamConfig.budget.waivedReview', { month: 'ноябрь' }),
    );
  });
});
