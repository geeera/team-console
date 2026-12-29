import { TestBed } from '@angular/core/testing';
import { ACCOUNT_FIXTURE_ID, AccountStopsStore, membershipFixture } from '@console/entities/account-stop';
import { ProjectsStore } from '@console/entities/project';
import { ProjectStops } from './project-stops';

const at = '2026-12-25T11:05:00.000Z';

describe('ProjectStops', () => {
  function setup(role: 'owner' | 'member', stoppedAt: string | null): ProjectStops {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ProjectsStore,
          useValue: {
            bySlug: (slug: string) => (slug === 'atlas' ? { accountId: ACCOUNT_FIXTURE_ID } : undefined),
          },
        },
      ],
    });
    TestBed.inject(AccountStopsStore).memberships.set([membershipFixture({ role, stoppedAt })]);
    return TestBed.inject(ProjectStops);
  }

  it('tells an owner to resume first and a member who stopped the work', () => {
    expect(setup('owner', at).offReasonOf('atlas')).toBe('stop.off.owner');
    TestBed.resetTestingModule();
    expect(setup('member', at).offReasonOf('atlas')).toBe('stop.off.member');
  });

  it('holds nothing back while the account works, or in a project it does not know', () => {
    expect(setup('owner', null).offReasonOf('atlas')).toBeNull();
    TestBed.resetTestingModule();
    expect(setup('owner', at).offReasonOf('elsewhere')).toBeNull();
  });
});
