import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

  it('keeps administrator-selected environment branches trusted', async () => {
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

    expect(names).toEqual([]);
  });

  it('guards a task-selected environment branch override', async () => {
    const names = await resolveGuardedRepositoryNames({
      taskRunType: TaskPayloadKind.StandardTask,
      taskRunPayload: { repo: 'acme/api', branch: 'feature/from-pr' },
      workspace: {
        type: 'environment',
        environmentId: 'env-1',
        sourceRepo: 'acme/api',
        sourceBranch: 'feature/from-pr',
        environmentConfig: {
          name: 'Test',
          repositories: [{ repository: 'acme/api', branch: 'release' }],
        },
      },
      workspaceRoot,
    });

    expect(names).toEqual(['acme/api']);
  });

  it('guards all static and retained on-demand checkouts if the resume source is gone', async () => {
    findToolConfigSourceRun.mockRejectedValue(new Error('source pruned'));
    const names = await resolveGuardedRepositoryNames({
      runId: 42,
      taskRunType: TaskPayloadKind.SnapshotResume,
      taskRunPayload: { sourceRunId: 41 },
      workspace: {
        type: 'repository_set',
        repositories: ['acme/api', 'acme/web'],
      },
      repositoryProviders: { 'acme/extra': 'github' },
      workspaceRoot,
    });

    expect(names).toEqual(['acme/api', 'acme/web', 'acme/extra']);
  });

  it('finds an on-demand checkout retained in a snapshot without a provider map', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tool-config-fallback-'));
    try {
      await mkdir(join(root, 'acme', 'extra', '.git'), { recursive: true });
      await mkdir(
        join(root, 'org', 'project', 'group', 'subgroup', 'repo', '.git'),
        {
          recursive: true,
        },
      );
      findToolConfigSourceRun.mockRejectedValue(new Error('source pruned'));

      const names = await resolveGuardedRepositoryNames({
        runId: 42,
        taskRunType: TaskPayloadKind.SnapshotResume,
        taskRunPayload: { sourceRunId: 41 },
        workspace: { type: 'all_repositories' },
        workspaceRoot: root,
      });

      expect(names).toEqual(
        expect.arrayContaining([
          'acme/extra',
          'org/project/group/subgroup/repo',
        ]),
      );
      expect(names).toHaveLength(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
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
