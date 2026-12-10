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
import { ToolConfigGuard } from '../../env/tool-config-guard';

const workspaceRoot = '/nonexistent-tool-policy-workspace';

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

  it('guards every checkout instead of failing when a recorded guard is invalid', async () => {
    findToolConfigSourceRun.mockResolvedValue({
      taskRunType: TaskPayloadKind.StandardTask,
      payload: {},
      guardedRepositoryNames: ['../escape'],
    });

    const names = await resolveGuardedRepositoryNames({
      runId: 42,
      taskRunType: TaskPayloadKind.SnapshotResume,
      taskRunPayload: { sourceRunId: 41 },
      workspace: { type: 'repository', repository: 'acme/api' },
      workspaceRoot,
    });

    expect(names).toEqual(['acme/api']);
  });

  it('looks up the default branch on the run provider without a provider map', async () => {
    await resolveGuardedRepositoryNames({
      taskRunType: TaskPayloadKind.StandardTask,
      workspace: {
        type: 'repository',
        repository: 'acme/api',
        branch: 'feature',
      },
      sourceControlProvider: 'gitlab',
      workspaceRoot,
    });

    expect(findRepository).toHaveBeenCalledWith({
      fullName: 'acme/api',
      sourceControlProvider: 'gitlab',
    });
  });

  it('skips runtime directories when discovering retained checkouts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tool-config-runtime-'));
    try {
      await mkdir(join(root, 'acme', 'api', '.git'), { recursive: true });
      await mkdir(join(root, 'acme', '.github', '.git'), { recursive: true });
      await mkdir(join(root, '.roomote-runtime-home', 'pkg', '.git'), {
        recursive: true,
      });
      await mkdir(join(root, 'node_modules', 'pkg', '.git'), {
        recursive: true,
      });
      findToolConfigSourceRun.mockRejectedValue(new Error('source pruned'));

      const names = await resolveGuardedRepositoryNames({
        runId: 42,
        taskRunType: TaskPayloadKind.SnapshotResume,
        workspace: { type: 'all_repositories' },
        workspaceRoot: root,
      });

      expect(names.sort()).toEqual(['acme/.github', 'acme/api']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('tool config guard env', () => {
  it('does not add an empty path entry', () => {
    const env: Record<string, string | undefined> = {
      MISE_IGNORED_CONFIG_PATHS: '',
    };
    const guard = new ToolConfigGuard();
    guard.addRepositories('/sandbox/repos', ['acme/api']);

    expect(guard.project(env)).toEqual({
      MISE_IGNORED_CONFIG_PATHS: '/sandbox/repos/acme/api',
      MISE_AUTO_INSTALL: 'false',
    });
  });

  it('keeps guarded paths when another env layer overrides them', () => {
    const env: Record<string, string | undefined> = {
      MISE_IGNORED_CONFIG_PATHS: '/opt/other',
      MISE_AUTO_INSTALL: 'true',
    };
    const guard = new ToolConfigGuard();
    guard.addRepositories('/sandbox/repos', ['acme/api']);

    expect(guard.project(env)).toEqual({
      MISE_IGNORED_CONFIG_PATHS: '/opt/other:/sandbox/repos/acme/api',
      MISE_AUTO_INSTALL: 'false',
    });
  });

  it('also guards a legacy single-segment checkout retained in a snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tool-config-legacy-'));
    const paths = () => {
      const guard = new ToolConfigGuard();
      guard.addRepositories(root, ['acme/api']);
      return guard.project({}).MISE_IGNORED_CONFIG_PATHS?.split(':');
    };
    try {
      expect(paths()).toEqual([join(root, 'acme', 'api')]);

      await mkdir(join(root, 'api', '.git'), { recursive: true });
      expect(paths()).toEqual([join(root, 'acme', 'api'), join(root, 'api')]);

      await mkdir(join(root, 'acme', 'api'), { recursive: true });
      expect(paths()).toEqual([join(root, 'acme', 'api')]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
