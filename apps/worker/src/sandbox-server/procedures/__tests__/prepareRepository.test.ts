import { installRepositoryJudgement } from '../../../run-task/repository-judgement';
vi.mock('../../../run-task/repository-judgement', () => ({
  installRepositoryJudgement: vi.fn(),
}));
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { RunTokenContext } from '@roomote/types';

import {
  engageCredentialWriteBarrier,
  resetCredentialWriteBarrierForTesting,
} from '../../../lib/credential-write-barrier';
import { WorkspaceManager } from '../../../workspace';
import { WorkerEnv } from '../../../env';
import { appRouter } from '../../routers';
import type { Context } from '../../trpc';

const {
  mockFindRepository,
  mockListRepositories,
  mockFindFirstById,
  mockRecordEvent,
  mockSetCommandEnv,
  mockWriteToolConfigShellGuard,
  workspaceRootRef,
} = vi.hoisted(() => ({
  mockFindRepository: vi.fn(),
  mockListRepositories: vi.fn(),
  mockFindFirstById: vi.fn(),
  mockRecordEvent: vi.fn(),
  mockSetCommandEnv: vi.fn(),
  mockWriteToolConfigShellGuard: vi.fn(),
  workspaceRootRef: { current: '' },
}));

vi.mock('@roomote/sdk/client', () => ({
  sdk: {
    repositories: {
      findRepository: mockFindRepository,
      listRepositories: mockListRepositories,
    },
    taskRuns: {
      findFirstById: mockFindFirstById,
      recordEvent: mockRecordEvent,
    },
  },
}));

vi.mock('../../../commands/utils/env-vars', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../commands/utils/env-vars')
  >()),
  writeToolConfigShellGuard: mockWriteToolConfigShellGuard,
}));

vi.mock('../../../commands/setup/workspace/shared', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../commands/setup/workspace/shared')
    >();

  return {
    ...actual,
    createWorkspaceManager: (
      ...args: Parameters<typeof actual.createWorkspaceManager>
    ): ReturnType<typeof actual.createWorkspaceManager> => ({
      workspaceRoot: workspaceRootRef.current,
      workspaceManager: new WorkspaceManager(
        workspaceRootRef.current,
        args[0],
        false,
        undefined,
        args[2],
      ),
    }),
  };
});

function createWorkerEnv() {
  return new WorkerEnv({
    systemBase: {},
    workerConfig: {
      authToken: 'test-token',
      trpcUrl: 'http://localhost',
      roomoteAppUrl: 'http://localhost',
    },
  });
}

function createCaller(
  runtimeEnv: Record<string, string> = {},
  workerEnv = createWorkerEnv(),
) {
  workerEnv.setRuntimeEnv(runtimeEnv);
  const ctx = {
    workingDirectory: workspaceRootRef.current,
    harness: {
      isConnected: true,
      getCommandEnv: () => ({}),
      setCommandEnv: mockSetCommandEnv,
    },
    auth: {
      runId: 1,
      userId: 'user-1',
      principal: 'user',
      tokenType: 'run',
      version: 1,
    } satisfies RunTokenContext,
    runId: 1,
    taskRuntime: { homeDir: '/home/testuser', runtimeEnv },
    workerEnv,
  } as unknown as Context;

  return appRouter.createCaller(ctx);
}

const apiRepository = {
  id: 'repo-1',
  fullName: 'acme/api',
  sourceControlProvider: 'github',
  defaultBranch: 'main',
  description: 'REST API',
  private: false,
};

const gitlabRepository = {
  ...apiRepository,
  id: 'repo-3',
  fullName: 'acme/gitlab-app',
  sourceControlProvider: 'gitlab',
};

function stubTaskRun(payload: Record<string, unknown>) {
  mockFindFirstById.mockResolvedValue({ id: 1, taskId: 'task-1', payload });
}

describe('prepareRepository procedure', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    resetCredentialWriteBarrierForTesting();
    workspaceRootRef.current = fs.mkdtempSync(
      path.join(os.tmpdir(), 'prepare-repository-'),
    );
    stubTaskRun({
      repo: '__all_repositories__',
      sourceControlProvider: 'github',
    });
    mockListRepositories.mockResolvedValue([
      apiRepository,
      { ...apiRepository, id: 'repo-2', fullName: 'acme/web' },
    ]);
  });

  it('clones the repository into the workspace and refreshes the manifest', async () => {
    mockFindRepository.mockResolvedValue(apiRepository);
    const prepareSpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareRepository')
      .mockImplementation(async (fullName) => {
        const repoPath = path.join(workspaceRootRef.current, fullName);
        fs.mkdirSync(path.join(repoPath, '.git'), { recursive: true });
        return repoPath;
      });

    const result = await createCaller({
      HOME: '/home/testuser',
    }).commands.prepareRepository({ repositoryFullName: 'acme/api' });

    expect(mockFindFirstById).toHaveBeenCalledWith(1);
    expect(mockFindRepository).toHaveBeenCalledWith({
      fullName: 'acme/api',
      sourceControlProvider: 'github',
    });
    expect(prepareSpy).toHaveBeenCalledWith(
      'acme/api',
      undefined,
      undefined,
      false,
      false,
      {},
    );
    expect(result).toEqual({
      success: true,
      repositoryFullName: 'acme/api',
      repositoryPath: path.join(workspaceRootRef.current, 'acme', 'api'),
      alreadyCheckedOut: false,
      manifestPath: path.join(workspaceRootRef.current, 'REPOSITORIES.md'),
    });
    expect(mockListRepositories).toHaveBeenCalledWith({
      sourceControlProvider: 'github',
    });
    const manifest = fs.readFileSync(result.manifestPath, 'utf8');
    expect(manifest).toContain(
      '2 repositories are available to this task; 1 is checked out.',
    );
    expect(manifest).toContain(
      `| \`acme/api\` | yes (\`${result.repositoryPath}\`) |`,
    );
  });

  it('keeps default-branch tool versions for on-demand checkouts in PR runs', async () => {
    mockFindFirstById.mockResolvedValue({
      id: 1,
      taskId: 'task-1',
      payloadKind: 'github_pr_review',
      payload: {
        repo: '__all_repositories__',
        sourceControlProvider: 'github',
      },
    });
    mockFindRepository.mockResolvedValue(apiRepository);
    const prepareSpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareRepository')
      .mockResolvedValue(path.join(workspaceRootRef.current, 'acme/api'));

    await createCaller().commands.prepareRepository({
      repositoryFullName: 'acme/api',
    });

    expect(prepareSpy).toHaveBeenCalledWith(
      'acme/api',
      undefined,
      undefined,
      false,
      false,
      {},
    );
    expect(mockWriteToolConfigShellGuard).not.toHaveBeenCalled();
  });

  it('resolves the provider from the stamped repository map and keeps mixed providers in the manifest', async () => {
    stubTaskRun({
      repo: '__all_repositories__',
      sourceControlProvider: 'github',
      repositoryProviders: {
        'acme/api': 'github',
        'acme/gitlab-app': 'gitlab',
      },
    });
    mockFindRepository.mockResolvedValue(gitlabRepository);
    mockListRepositories.mockResolvedValue([apiRepository, gitlabRepository]);
    const prepareSpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareRepository')
      .mockImplementation(async (fullName) => {
        const repoPath = path.join(workspaceRootRef.current, fullName);
        fs.mkdirSync(path.join(repoPath, '.git'), { recursive: true });
        return repoPath;
      });

    const workerEnv = createWorkerEnv();
    const result = await createCaller({}, workerEnv).commands.prepareRepository(
      {
        repositoryFullName: 'ACME/GitLab-App',
        branch: 'release',
      },
    );

    expect(mockFindRepository).toHaveBeenCalledWith({
      fullName: 'acme/gitlab-app',
      sourceControlProvider: 'gitlab',
    });
    expect(prepareSpy).toHaveBeenCalledWith(
      'acme/gitlab-app',
      'release',
      undefined,
      false,
      false,
      {
        sourceControlProvider: 'gitlab',
        skipRepositoryToolInstallation: true,
      },
    );
    expect(mockSetCommandEnv).toHaveBeenCalledWith(
      expect.objectContaining({ MISE_AUTO_INSTALL: 'false' }),
    );
    expect(mockWriteToolConfigShellGuard).toHaveBeenCalledWith({
      MISE_IGNORED_CONFIG_PATHS: path.join(
        workspaceRootRef.current,
        'acme/gitlab-app',
      ),
      MISE_AUTO_INSTALL: 'false',
    });
    expect(workerEnv.buildUserFacingEnv()).toMatchObject({
      MISE_IGNORED_CONFIG_PATHS: path.join(
        workspaceRootRef.current,
        'acme/gitlab-app',
      ),
      MISE_AUTO_INSTALL: 'false',
    });
    expect(workerEnv.getRuntimeEnv()).toEqual({});
    expect(workerEnv.getUserEnv()).toEqual({});
    expect(
      mockWriteToolConfigShellGuard.mock.invocationCallOrder[0],
    ).toBeLessThan(prepareSpy.mock.invocationCallOrder[0]!);
    expect(mockRecordEvent).toHaveBeenCalledWith({
      runId: 1,
      source: 'worker_runtime',
      eventType: 'decision',
      message: 'guard_repository_tool_config',
      details: { repositoryFullName: 'acme/gitlab-app' },
    });
    // The refresh lists every provider so the GitHub rows survive.
    expect(mockListRepositories).toHaveBeenCalledWith({});
    const manifest = fs.readFileSync(result.manifestPath, 'utf8');
    expect(manifest).toContain('| `acme/api` | no |');
    expect(manifest).toContain('| `acme/gitlab-app` | yes (');
  });

  it('does not publish a guard or clone if the snapshot barrier engages during checkout authorization', async () => {
    stubTaskRun({ repo: '__all_repositories__' });
    mockFindRepository.mockResolvedValue(apiRepository);
    mockRecordEvent.mockImplementationOnce(() =>
      engageCredentialWriteBarrier(),
    );
    const workerEnv = createWorkerEnv();
    const prepareSpy = vi.spyOn(
      WorkspaceManager.prototype,
      'prepareRepository',
    );
    await expect(
      createCaller({}, workerEnv).commands.prepareRepository({
        repositoryFullName: 'acme/api',
        branch: 'feature',
      }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(mockWriteToolConfigShellGuard).not.toHaveBeenCalled();
    expect(prepareSpy).not.toHaveBeenCalled();
    expect(
      workerEnv.buildUserFacingEnv().MISE_IGNORED_CONFIG_PATHS,
    ).toBeUndefined();
  });

  it('rejects repositories outside the stamped repository set before touching git', async () => {
    stubTaskRun({
      repo: '__all_repositories__',
      sourceControlProvider: 'gitlab',
      repositoryProviders: { 'acme/gitlab-app': 'gitlab' },
    });
    const prepareSpy = vi.spyOn(
      WorkspaceManager.prototype,
      'prepareRepository',
    );

    await expect(
      createCaller().commands.prepareRepository({
        repositoryFullName: 'acme/other',
      }),
    ).rejects.toThrow(
      "Repository 'acme/other' is not part of this task's repository set",
    );
    expect(mockFindRepository).not.toHaveBeenCalled();
    expect(prepareSpy).not.toHaveBeenCalled();
  });

  it.each([
    [
      'single-repository',
      {
        repo: 'acme/api',
        sourceControlProvider: 'github',
        repositoryProviders: { 'acme/api': 'github', 'acme/web': 'github' },
      },
    ],
    [
      'repository-set',
      {
        repo: '__all_repositories__',
        selectedRepositories: ['acme/api'],
        sourceControlProvider: 'github',
        repositoryProviders: { 'acme/api': 'github', 'acme/web': 'github' },
      },
    ],
    [
      'environment',
      {
        environmentId: 'env-1',
        repo: 'acme/api',
        sourceControlProvider: 'github',
        repositoryProviders: { 'acme/api': 'github', 'acme/web': 'github' },
      },
    ],
  ])(
    'checks out an authorized additional repository in a %s workspace',
    async (_label, payload) => {
      stubTaskRun(payload);
      mockFindRepository.mockResolvedValue({
        ...apiRepository,
        fullName: 'acme/web',
      });
      const prepareSpy = vi
        .spyOn(WorkspaceManager.prototype, 'prepareRepository')
        .mockImplementation(async (fullName) => {
          const repoPath = path.join(workspaceRootRef.current, fullName);
          fs.mkdirSync(path.join(repoPath, '.git'), { recursive: true });
          return repoPath;
        });

      const result = await createCaller().commands.prepareRepository({
        repositoryFullName: 'acme/web',
      });

      expect(prepareSpy).toHaveBeenCalledTimes(1);
      expect(installRepositoryJudgement).toHaveBeenCalledWith(
        result.repositoryPath,
      );
      expect(result).toMatchObject({
        success: true,
        repositoryFullName: 'acme/web',
        alreadyCheckedOut: false,
      });
    },
  );

  it('refuses a Blank slate run launched without a repository stamp', async () => {
    stubTaskRun({ repo: '__no_repositories__' });
    const prepareSpy = vi.spyOn(
      WorkspaceManager.prototype,
      'prepareRepository',
    );

    await expect(
      createCaller().commands.prepareRepository({
        repositoryFullName: 'acme/web',
      }),
    ).rejects.toThrow(
      'this Blank slate run was launched without connected source control',
    );
    expect(mockFindRepository).not.toHaveBeenCalled();
    expect(prepareSpy).not.toHaveBeenCalled();
  });

  it('refuses a scoped run without a stamped repository scope', async () => {
    stubTaskRun({ environmentId: 'env-1', repo: 'acme/api' });

    await expect(
      createCaller().commands.prepareRepository({
        repositoryFullName: 'acme/web',
      }),
    ).rejects.toThrow('this run has no authorized repository scope');
    expect(mockFindRepository).not.toHaveBeenCalled();
  });

  it('checks a stamped deployment repository out for a Blank slate run', async () => {
    stubTaskRun({
      repo: '__no_repositories__',
      sourceControlProvider: 'github',
      repositoryProviders: { 'acme/api': 'github', 'acme/web': 'github' },
    });
    mockFindRepository.mockResolvedValue(apiRepository);
    const prepareSpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareRepository')
      .mockImplementation(async (fullName) => {
        const repoPath = path.join(workspaceRootRef.current, fullName);
        fs.mkdirSync(path.join(repoPath, '.git'), { recursive: true });
        return repoPath;
      });

    const result = await createCaller().commands.prepareRepository({
      repositoryFullName: 'acme/api',
    });

    expect(prepareSpy).toHaveBeenCalledWith(
      'acme/api',
      undefined,
      undefined,
      false,
      false,
      {},
    );
    expect(result).toMatchObject({
      success: true,
      repositoryFullName: 'acme/api',
      repositoryPath: path.join(workspaceRootRef.current, 'acme', 'api'),
      alreadyCheckedOut: false,
    });
    expect(fs.readFileSync(result.manifestPath, 'utf8')).toContain(
      `| \`acme/api\` | yes (\`${result.repositoryPath}\`) |`,
    );
  });

  it('leaves an existing checkout untouched', async () => {
    stubTaskRun({
      environmentId: 'env-1',
      repo: 'acme/api',
      sourceControlProvider: 'github',
      repositoryProviders: { 'acme/api': 'github' },
    });
    mockFindRepository.mockResolvedValue(apiRepository);
    const repoPath = path.join(workspaceRootRef.current, 'acme', 'api');
    fs.mkdirSync(path.join(repoPath, '.git'), { recursive: true });
    const prepareSpy = vi.spyOn(
      WorkspaceManager.prototype,
      'prepareRepository',
    );

    const result = await createCaller().commands.prepareRepository({
      repositoryFullName: 'acme/api',
    });

    expect(prepareSpy).not.toHaveBeenCalled();
    expect(installRepositoryJudgement).toHaveBeenCalledWith(repoPath);
    expect(result).toMatchObject({
      success: true,
      repositoryPath: repoPath,
      alreadyCheckedOut: true,
    });
  });

  it('rejects repositories that are not active in the deployment', async () => {
    mockFindRepository.mockResolvedValue(undefined);
    const prepareSpy = vi.spyOn(
      WorkspaceManager.prototype,
      'prepareRepository',
    );

    await expect(
      createCaller().commands.prepareRepository({
        repositoryFullName: 'acme/missing',
      }),
    ).rejects.toThrow(
      "Repository 'acme/missing' is not an active repository of this deployment",
    );
    expect(prepareSpy).not.toHaveBeenCalled();
  });

  it('refuses to clone while the pre-snapshot credential barrier is engaged', async () => {
    await engageCredentialWriteBarrier();
    const prepareSpy = vi.spyOn(
      WorkspaceManager.prototype,
      'prepareRepository',
    );

    await expect(
      createCaller().commands.prepareRepository({
        repositoryFullName: 'acme/api',
      }),
    ).rejects.toThrow(
      'Repository checkout is unavailable while the sandbox prepares for a snapshot',
    );
    expect(mockFindFirstById).not.toHaveBeenCalled();
    expect(prepareSpy).not.toHaveBeenCalled();
  });

  it('coalesces concurrent calls for the same repository into one clone', async () => {
    mockFindRepository.mockResolvedValue(apiRepository);
    let resolveClone: ((value: string) => void) | undefined;
    const prepareSpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareRepository')
      .mockImplementation(
        () =>
          new Promise<string>((resolve) => {
            resolveClone = resolve;
          }),
      );
    const caller = createCaller();

    const first = caller.commands.prepareRepository({
      repositoryFullName: 'acme/api',
    });
    const second = caller.commands.prepareRepository({
      repositoryFullName: 'ACME/api',
    });
    await vi.waitFor(() => expect(resolveClone).toBeDefined());
    resolveClone?.(path.join(workspaceRootRef.current, 'acme', 'api'));

    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(prepareSpy).toHaveBeenCalledTimes(1);
    expect(firstResult.repositoryPath).toBe(secondResult.repositoryPath);
  });
});
