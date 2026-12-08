import { TaskPayloadKind } from '@roomote/types';

const { findRepository, findToolConfigSourceRun } = vi.hoisted(() => ({
  findRepository: vi.fn(),
  findToolConfigSourceRun: vi.fn(),
}));

vi.mock('@roomote/sdk/client', () => ({
  sdk: {
    repositories: { findRepository },
    taskRuns: { findToolConfigSourceRun },
  },
}));

import { resolveGuardedRepositoryNames } from '../tool-config-policy';

const workspaceRoot = '/sandbox/repos';

describe('repository tool config policy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findRepository.mockResolvedValue({ defaultBranch: 'main' });
  });

  it('keeps trusted default-branch versions even with a provider map', async () => {
    const names = await resolveGuardedRepositoryNames({
      taskRunType: TaskPayloadKind.StandardTask,
      workspace: {
        type: 'repository',
        repository: 'acme/api',
        branch: 'main',
      },
      repositoryProviders: { 'acme/api': 'github' },
      workspaceRoot,
    });

    expect(names).toEqual([]);
    expect(findRepository).toHaveBeenCalledWith({
      fullName: 'acme/api',
      sourceControlProvider: 'github',
    });
  });

  it('guards only the selected non-default branch', async () => {
    const names = await resolveGuardedRepositoryNames({
      taskRunType: TaskPayloadKind.StandardTask,
      workspace: {
        type: 'environment',
        environmentId: 'env-1',
        environmentConfig: {
          name: 'Test',
          repositories: [
            { repository: 'acme/api', branch: 'feature/from-pr' },
            { repository: 'acme/web', branch: 'main' },
          ],
        },
      },
      workspaceRoot,
    });

    expect(names).toEqual(['acme/api']);
  });

  it('guards only the PR source in a multi-repository workspace', async () => {
    const names = await resolveGuardedRepositoryNames({
      taskRunType: TaskPayloadKind.GithubPrReview,
      taskRunPayload: { repo: 'acme/api' },
      workspace: {
        type: 'repository_set',
        repositories: ['acme/api', 'acme/web'],
      },
      workspaceRoot,
    });

    expect(names).toEqual(['acme/api']);
  });

  it('inherits the original decision on resume without guarding a trusted run', async () => {
    findToolConfigSourceRun.mockResolvedValue({
      taskRunType: TaskPayloadKind.StandardTask,
      payload: { repo: 'acme/api', branch: 'main' },
      guardedRepositoryNames: [],
    });

    const names = await resolveGuardedRepositoryNames({
      runId: 42,
      taskRunType: TaskPayloadKind.SnapshotResume,
      taskRunPayload: { sourceRunId: 41 },
      workspace: { type: 'repository', repository: 'acme/api' },
      workspaceRoot,
    });

    expect(names).toEqual([]);
    expect(findToolConfigSourceRun).toHaveBeenCalledWith({ runId: 42 });
  });

  it('inherits PR and on-demand branch guards on resume', async () => {
    findToolConfigSourceRun.mockResolvedValue({
      taskRunType: TaskPayloadKind.GithubPrReview,
      payload: { repo: 'acme/api' },
      guardedRepositoryNames: ['acme/web'],
    });

    const names = await resolveGuardedRepositoryNames({
      runId: 42,
      taskRunType: TaskPayloadKind.SnapshotResume,
      taskRunPayload: { sourceRunId: 41 },
      workspace: { type: 'repository', repository: 'acme/api' },
      workspaceRoot,
    });

    expect(names).toEqual(['acme/web', 'acme/api']);
  });
});
