import { ADD_PROJECT_URL } from './add-project-route';
import {
  BOARD_RUNS_QUERY,
  projectBoardRouteOf,
  projectEnvironmentGuideRouteOf,
  projectEnvironmentRouteOf,
  projectActionsRouteOf,
  projectQuestionsRouteOf,
  projectRunRouteOf,
  projectSetupRouteOf,
} from './project-routes';

describe('project routes', () => {
  it('sends Add project to the GitHub section of All projects', () => {
    expect(ADD_PROJECT_URL).toBe('/overview#add-project');
  });

  it('builds the setup page commands from the slug', () => {
    expect(projectSetupRouteOf('storify')).toEqual(['/settings/projects', 'storify']);
  });

  it('puts the project environment and its guides under the setup page (#750)', () => {
    expect(projectActionsRouteOf('storify')).toEqual(['/settings/projects', 'storify', 'actions']);
    expect(projectEnvironmentRouteOf('storify')).toEqual(['/settings/projects', 'storify', 'environment']);
    expect(projectEnvironmentGuideRouteOf('storify', 'production', 'ROUTINE_TOKEN_STORIFY')).toEqual([
      '/settings/projects',
      'storify',
      'environment',
      'production',
      'ROUTINE_TOKEN_STORIFY',
    ]);
  });

  it('puts the team run and the questions in the project space (#1036)', () => {
    expect(projectRunRouteOf('storify')).toEqual(['/p', 'storify', 'run']);
    expect(projectQuestionsRouteOf('storify')).toEqual(['/p', 'storify', 'questions']);
  });

  it('opens the board at its jobs section (#1320)', () => {
    expect(projectBoardRouteOf('storify')).toEqual(['/p', 'storify', 'board']);
    expect(BOARD_RUNS_QUERY).toEqual({ tab: 'runs' });
  });
});
