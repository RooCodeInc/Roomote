import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  TaskPayloadKind,
  type ServiceInfo,
  type SourceControlProvider,
} from '@roomote/types';

import { ExecutionError } from '../../../command-executor';
import { ToolConfigGuard } from '../../../env/tool-config-guard';
import type { StartupLogger } from '../../../logging';
import { WorkspaceManager, type WorkspaceConfig } from '../../../workspace';

const {
  mockStartServices,
  mockStartPortProxies,
  mockListRepositories,
  mockFindRepository,
  mockFindToolConfigSourceRun,
  tempWorkspaceRoot,
} = vi.hoisted(() => ({
  tempWorkspaceRoot: { current: undefined as string | undefined },
  mockStartServices: vi.fn<() => Promise<ServiceInfo[]>>(),
  mockStartPortProxies: vi
    .fn<
      () => Promise<{
        servers: [];
        stop: () => Promise<void>;
      }>
    >()
    .mockResolvedValue({
      servers: [],
      stop: async () => {},
    }),
  mockListRepositories: vi.fn<
    () => Promise<
      Array<{
        fullName: string;
        sourceControlProvider?: SourceControlProvider;
        defaultBranch?: string;
        description?: string | null;
        private?: boolean;
      }>
    >
  >(),
  mockFindRepository: vi.fn(),
  mockFindToolConfigSourceRun: vi.fn(),
}));

vi.mock('@roomote/sdk/client', () => ({
  sdk: {
    repositories: {
      listRepositories: () => mockListRepositories(),
      findRepository: mockFindRepository,
    },
    taskRuns: { findToolConfigSourceRun: mockFindToolConfigSourceRun },
  },
}));

// The on-demand manifest is written to the workspace root, which the real
// resolver derives from the compute runtime. Point it at a temp dir per test.
vi.mock('../workspace/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workspace/shared')>();

  return {
    ...actual,
    createWorkspaceManager: (
      ...args: Parameters<typeof actual.createWorkspaceManager>
    ) => {
      const resolved = actual.createWorkspaceManager(...args);

      return tempWorkspaceRoot.current
        ? { ...resolved, workspaceRoot: tempWorkspaceRoot.current }
        : resolved;
    },
  };
});

function createTempWorkspaceRoot(): string {
  const workspaceRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'on-demand-workspace-'),
  );
  tempWorkspaceRoot.current = workspaceRoot;

  return workspaceRoot;
}

vi.mock('../../../services/service-manager', () => {
  class MockServiceManager {
    constructor(
      _cwd: string,
      _env: Record<string, string | undefined>,
      _dataDir?: string,
      _verbose?: boolean,
    ) {}

    async startServices() {
      return mockStartServices();
    }
  }

  return {
    ServiceManager: MockServiceManager,
  };
});

vi.mock('../../../services/port-proxy-service', () => {
  return {
    startPortProxies: mockStartPortProxies,
  };
});

const {
  initializeRepositories,
  initializeSystemServices,
  initializeEnvironmentServices,
  setupOrganizationEnvironment,
} = await import('../workspace');

function createLogger(): StartupLogger {
  return {
    userLog: {
      log: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
    debug: {
      log: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  } as unknown as StartupLogger;
}

describe('initializeRepositories', () => {
  afterEach(() => {
    tempWorkspaceRoot.current = undefined;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockListRepositories.mockResolvedValue([]);
    mockFindRepository.mockResolvedValue({ defaultBranch: 'main' });
  });

  it('guards PR workspaces against repository tool installation and shim auto-install', async () => {
    const toolConfigGuard = new ToolConfigGuard();
    const workspaceRoot = createTempWorkspaceRoot();
    const envVars: Record<string, string> = {
      MISE_IGNORED_CONFIG_PATHS: '/already-ignored',
    };
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    const prepareRepositorySpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareRepository')
      .mockResolvedValue(path.join(workspaceRoot, 'acme/api'));

    await initializeRepositories(createLogger(), {
      workspace: { type: 'repository', repository: 'acme/api' },
      envVars,
      taskRunType: TaskPayloadKind.GithubPrReview,
      toolConfigGuard,
    });

    expect(prepareRepositorySpy).toHaveBeenCalledWith(
      'acme/api',
      undefined,
      undefined,
      false,
      false,
      { skipRepositoryToolInstallation: true },
    );
    expect(toolConfigGuard.project(envVars).MISE_IGNORED_CONFIG_PATHS).toBe(
      `/already-ignored${path.delimiter}${path.join(workspaceRoot, 'acme/api')}`,
    );
    expect(toolConfigGuard.project(envVars).MISE_AUTO_INSTALL).toBe('false');
  });

  it('keeps repository tool versions for a default-branch task without on-demand scope', async () => {
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    const prepareRepositorySpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareRepository')
      .mockResolvedValue('/tmp/acme/api');
    const envVars: Record<string, string> = {};

    await initializeRepositories(createLogger(), {
      workspace: { type: 'repository', repository: 'acme/api' },
      envVars,
      taskRunType: TaskPayloadKind.StandardTask,
    });

    expect(prepareRepositorySpy).toHaveBeenCalledWith(
      'acme/api',
      undefined,
      undefined,
      false,
      false,
      {},
    );
    expect(envVars.MISE_IGNORED_CONFIG_PATHS).toBeUndefined();
    expect(envVars.MISE_AUTO_INSTALL).toBeUndefined();
  });

  it.each([
    ['branch-selected task', TaskPayloadKind.StandardTask, 'feature/from-pr'],
    ['resumed review', TaskPayloadKind.SnapshotResume, undefined],
  ])(
    'guards a %s without a pinned commit',
    async (_name, taskRunType, branch) => {
      mockFindToolConfigSourceRun.mockResolvedValue({
        taskRunType: TaskPayloadKind.GithubPrReview,
        payload: { repo: 'acme/api' },
        guardedRepositoryNames: [],
      });
      vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
        undefined,
      );
      const prepareRepositorySpy = vi
        .spyOn(WorkspaceManager.prototype, 'prepareRepository')
        .mockResolvedValue('/tmp/acme/api');

      await initializeRepositories(createLogger(), {
        workspace: { type: 'repository', repository: 'acme/api', branch },
        envVars: {},
        taskRunType,
        ...(taskRunType === TaskPayloadKind.SnapshotResume
          ? { runId: 42 }
          : {}),
        ...(taskRunType === TaskPayloadKind.SnapshotResume
          ? { taskRunPayload: { sourceRunId: 41 } }
          : {}),
      });

      expect(prepareRepositorySpy).toHaveBeenCalledWith(
        'acme/api',
        branch,
        undefined,
        false,
        false,
        { skipRepositoryToolInstallation: true },
      );
    },
  );

  it('keeps administrator-selected environment branches trusted', async () => {
    const envVars: Record<string, string> = {};
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    const prepareEnvironmentRepositoriesSpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareEnvironmentRepositories')
      .mockResolvedValue({ repoPaths: {} });
    vi.spyOn(
      WorkspaceManager.prototype,
      'installWorkspaceToolVersions',
    ).mockResolvedValue(undefined);

    await initializeRepositories(createLogger(), {
      workspace: {
        type: 'environment',
        environmentId: 'env_123',
        environmentConfig: {
          name: 'Review',
          repositories: [{ repository: 'acme/api', branch: 'feature/from-pr' }],
          env: { MISE_AUTO_INSTALL: 'true' },
        },
      } as WorkspaceConfig,
      envVars,
      taskRunType: TaskPayloadKind.StandardTask,
    });

    expect(prepareEnvironmentRepositoriesSpy).toHaveBeenCalledWith(
      expect.any(Object),
      false,
      false,
      expect.any(Object),
      expect.objectContaining({ guardedRepositoryNames: [] }),
    );
    expect(envVars.MISE_AUTO_INSTALL).toBe('true');
  });

  it('prepares only the selected repository subset for scoped multi-repo workspaces', async () => {
    const logger = createLogger();
    const configureSpy = vi
      .spyOn(WorkspaceManager.prototype, 'configure')
      .mockResolvedValue(undefined);
    const prepareRepositorySpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareRepository')
      .mockImplementation(async (repo) => `/tmp/${repo}`);

    const result = await initializeRepositories(logger, {
      workspace: {
        type: 'repository_set',
        repositories: ['acme/api', 'acme/web'],
      },
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
    });

    expect(configureSpy).toHaveBeenCalledTimes(1);
    expect(mockListRepositories).not.toHaveBeenCalled();
    expect(prepareRepositorySpy).toHaveBeenCalledTimes(2);
    expect(prepareRepositorySpy).toHaveBeenNthCalledWith(
      1,
      'acme/api',
      undefined,
      undefined,
      false,
      false,
      {},
    );
    expect(prepareRepositorySpy).toHaveBeenNthCalledWith(
      2,
      'acme/web',
      undefined,
      undefined,
      false,
      false,
      {},
    );
    expect(result.usesSharedWorkspaceRoot).toBe(true);
    expect(logger.debug.log).toHaveBeenCalledWith(
      expect.stringContaining(
        'initializeRepositories: configure git (done in ',
      ),
    );
    expect(logger.debug.log).toHaveBeenCalledWith(
      expect.stringContaining(
        'initializeRepositories: prepare acme/api (done in ',
      ),
    );
    expect(logger.debug.log).toHaveBeenCalledWith(
      expect.stringContaining(
        'initializeRepositories: prepare acme/web (done in ',
      ),
    );
  });

  it('indexes additional authorized repositories after preparing a scoped workspace', async () => {
    const workspaceRoot = createTempWorkspaceRoot();
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    vi.spyOn(
      WorkspaceManager.prototype,
      'prepareRepository',
    ).mockImplementation(async (repo) => path.join(workspaceRoot, repo));
    mockListRepositories.mockResolvedValue([
      { fullName: 'acme/api', sourceControlProvider: 'github' },
      { fullName: 'acme/web', sourceControlProvider: 'github' },
    ]);

    const result = await initializeRepositories(createLogger(), {
      workspace: {
        type: 'repository_set',
        repositories: ['acme/api'],
      },
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
      repositoryProviders: {
        'acme/api': 'github',
        'acme/web': 'github',
      },
    });

    expect(result.repoPaths).toEqual({
      'acme/api': path.join(workspaceRoot, 'acme/api'),
    });
    expect(
      result.onDemandRepositories?.map((repository) => repository.fullName),
    ).toEqual(['acme/api', 'acme/web']);
    const manifest = fs.readFileSync(
      path.join(workspaceRoot, 'REPOSITORIES.md'),
      'utf8',
    );
    expect(manifest).toContain(
      `| \`acme/api\` | yes (\`${path.join(workspaceRoot, 'acme/api')}\`) |`,
    );
    expect(manifest).toContain('| `acme/web` | no |');
  });

  it('configures git for a Blank slate workspace without listing or preparing repositories', async () => {
    const configureSpy = vi
      .spyOn(WorkspaceManager.prototype, 'configure')
      .mockResolvedValue(undefined);
    const prepareRepositorySpy = vi.spyOn(
      WorkspaceManager.prototype,
      'prepareRepository',
    );

    const result = await initializeRepositories(createLogger(), {
      workspace: { type: 'no_repositories' },
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
      gitAuthorName: 'Roomote',
      gitAuthorEmail: 'roomote@roomote.dev',
    });

    expect(result).toEqual({
      workspacePath: expect.any(String),
      repoPaths: {},
      repoLocalSkills: [],
      usesSharedWorkspaceRoot: true,
    });
    // A hand-cloned repository still needs an author to commit and the
    // credential helper to push.
    expect(configureSpy).toHaveBeenCalledWith({
      gitAuthorName: 'Roomote',
      gitAuthorEmail: 'roomote@roomote.dev',
    });
    expect(mockListRepositories).not.toHaveBeenCalled();
    expect(prepareRepositorySpy).not.toHaveBeenCalled();
  });

  it('indexes repositories for on-demand checkout in a Blank slate workspace with a stamped scope', async () => {
    const workspaceRoot = createTempWorkspaceRoot();
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    mockListRepositories.mockResolvedValue([
      { fullName: 'acme/api', sourceControlProvider: 'github' },
      { fullName: 'acme/web', sourceControlProvider: 'github' },
    ]);
    const prepareRepositorySpy = vi.spyOn(
      WorkspaceManager.prototype,
      'prepareRepository',
    );
    const logger = createLogger();

    const result = await initializeRepositories(logger, {
      workspace: { type: 'no_repositories' },
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
      sourceControlProvider: 'github',
      repositoryProviders: { 'acme/api': 'github', 'acme/web': 'github' },
    });

    expect(prepareRepositorySpy).not.toHaveBeenCalled();
    expect(result.repoPaths).toEqual({});
    expect(result.usesSharedWorkspaceRoot).toBe(true);
    expect(
      result.onDemandRepositories?.map((repository) => repository.fullName),
    ).toEqual(['acme/api', 'acme/web']);
    expect(
      fs.readFileSync(path.join(workspaceRoot, 'REPOSITORIES.md'), 'utf8'),
    ).toContain(
      '2 repositories are available to this task; 0 are checked out.',
    );
    expect(logger.userLog.info).toHaveBeenCalledWith(
      'Indexed 2 repositories for on-demand checkout',
    );
  });

  it('resolves repository providers from the map before the scalar fallback', async () => {
    createTempWorkspaceRoot();
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    const prepareRepositorySpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareRepository')
      .mockImplementation(async (repo) => `/tmp/${repo}`);

    await initializeRepositories(createLogger(), {
      workspace: {
        type: 'repository_set',
        repositories: ['acme/github-app', 'acme/gitlab-app'],
      },
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
      sourceControlProvider: 'github',
      repositoryProviders: {
        'acme/gitlab-app': 'gitlab',
      },
    });

    expect(prepareRepositorySpy).toHaveBeenCalledWith(
      'acme/github-app',
      undefined,
      undefined,
      false,
      false,
      {},
    );
    expect(prepareRepositorySpy).toHaveBeenCalledWith(
      'acme/gitlab-app',
      undefined,
      undefined,
      false,
      false,
      {
        sourceControlProvider: 'gitlab',
      },
    );
  });

  it('uses a mapped provider for a single-repository workspace', async () => {
    createTempWorkspaceRoot();
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    const prepareRepositorySpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareRepository')
      .mockResolvedValue('/tmp/acme/app');

    mockListRepositories.mockResolvedValue([
      { fullName: 'acme/app', sourceControlProvider: 'gitlab' },
    ]);

    const result = await initializeRepositories(createLogger(), {
      workspace: {
        type: 'repository',
        repository: 'acme/app',
      },
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
      repositoryProviders: { 'acme/app': 'gitlab' },
    });

    expect(prepareRepositorySpy).toHaveBeenCalledWith(
      'acme/app',
      undefined,
      undefined,
      false,
      false,
      {
        sourceControlProvider: 'gitlab',
      },
    );
    expect(result.onDemandRepositories).toHaveLength(1);
  });

  it('continues scoped multi-repo workspace setup when at least one selected repository prepares successfully', async () => {
    const logger = createLogger();
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    vi.spyOn(
      WorkspaceManager.prototype,
      'prepareRepository',
    ).mockImplementation(async (repo) => {
      if (repo === 'acme/api') {
        throw new Error('Repository not found: acme/api');
      }

      return `/tmp/${repo}`;
    });

    const result = await initializeRepositories(logger, {
      workspace: {
        type: 'repository_set',
        repositories: ['acme/api', 'acme/web'],
      },
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
    });

    expect(mockListRepositories).not.toHaveBeenCalled();
    expect(result.workspacePath).toBeTruthy();
    expect(result.repositoryPreparationOutcome).toEqual({
      mode: 'continued',
      workspaceType: 'repository_set',
      totalRepositories: 2,
      preparedRepositoryCount: 1,
      repositories: [
        {
          repository: 'acme/api',
          reason: 'Repository not found: acme/api',
          diagnostics: undefined,
        },
      ],
    });
    expect(logger.userLog.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'Skipped 1 repository while preparing the repository_set workspace and continued with 1 prepared repository: acme/api',
      ),
    );
  });

  it('indexes all-repositories workspaces for on-demand checkout instead of cloning them', async () => {
    const logger = createLogger();
    const workspaceRoot = createTempWorkspaceRoot();
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    mockListRepositories.mockResolvedValue([
      {
        fullName: 'acme/api',
        sourceControlProvider: 'github',
        defaultBranch: 'develop',
        description: 'Public REST API',
        private: true,
      },
      { fullName: 'acme/web' },
    ]);
    const prepareRepositorySpy = vi.spyOn(
      WorkspaceManager.prototype,
      'prepareRepository',
    );

    const result = await initializeRepositories(logger, {
      workspace: {
        type: 'all_repositories',
      },
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
    });

    expect(mockListRepositories).toHaveBeenCalledTimes(1);
    expect(prepareRepositorySpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      workspacePath: workspaceRoot,
      repoPaths: {},
      repoLocalSkills: [],
      usesSharedWorkspaceRoot: true,
      onDemandRepositories: [
        {
          fullName: 'acme/api',
          sourceControlProvider: 'github',
          defaultBranch: 'develop',
          description: 'Public REST API',
          private: true,
        },
        {
          fullName: 'acme/web',
          sourceControlProvider: 'github',
          defaultBranch: 'main',
          description: null,
          private: false,
        },
      ],
    });
    expect(result.repositoryPreparationOutcome).toBeUndefined();

    const manifest = fs.readFileSync(
      path.join(workspaceRoot, 'REPOSITORIES.md'),
      'utf8',
    );
    expect(manifest).toContain(
      '2 repositories are available to this task; 0 are checked out.',
    );
    expect(manifest).toContain(
      '| `acme/api` | no | `develop` | private | Public REST API |',
    );
    expect(manifest).toContain('| `acme/web` | no | `main` | public |  |');
    expect(logger.userLog.info).toHaveBeenCalledWith(
      'Indexed 2 repositories for on-demand checkout',
    );
  });

  it('keeps existing checkouts and mapped providers when indexing all-repositories workspaces', async () => {
    const workspaceRoot = createTempWorkspaceRoot();
    fs.mkdirSync(path.join(workspaceRoot, 'acme', 'gitlab-app', '.git'), {
      recursive: true,
    });
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    mockListRepositories.mockResolvedValue([
      { fullName: 'acme/github-app', sourceControlProvider: 'github' },
      { fullName: 'acme/gitlab-app', sourceControlProvider: 'gitlab' },
      { fullName: 'acme/unselected', sourceControlProvider: 'github' },
    ]);
    const prepareRepositorySpy = vi.spyOn(
      WorkspaceManager.prototype,
      'prepareRepository',
    );

    const result = await initializeRepositories(createLogger(), {
      workspace: { type: 'all_repositories' },
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
      repositoryProviders: {
        'acme/github-app': 'github',
        'acme/gitlab-app': 'gitlab',
      },
    });

    expect(prepareRepositorySpy).not.toHaveBeenCalled();
    expect(result.repoPaths).toEqual({
      'acme/gitlab-app': path.join(workspaceRoot, 'acme', 'gitlab-app'),
    });
    expect(
      result.onDemandRepositories?.map((repository) => [
        repository.fullName,
        repository.sourceControlProvider,
      ]),
    ).toEqual([
      ['acme/github-app', 'github'],
      ['acme/gitlab-app', 'gitlab'],
    ]);

    const manifest = fs.readFileSync(
      path.join(workspaceRoot, 'REPOSITORIES.md'),
      'utf8',
    );
    expect(manifest).toContain(
      `| \`acme/gitlab-app\` | yes (\`${path.join(workspaceRoot, 'acme', 'gitlab-app')}\`) |`,
    );
    expect(manifest).not.toContain('acme/unselected');
  });

  it('fails scoped multi-repo workspace setup when no selected repositories can be prepared', async () => {
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    vi.spyOn(WorkspaceManager.prototype, 'prepareRepository').mockRejectedValue(
      new Error('Repository not found: acme/api'),
    );

    await expect(
      initializeRepositories(createLogger(), {
        workspace: {
          type: 'repository_set',
          repositories: ['acme/api'],
        },
        envVars: {},
        taskRunType: TaskPayloadKind.StandardTask,
      }),
    ).rejects.toThrow(
      'Failed to prepare 1 workspace repository:\n- acme/api: Repository not found: acme/api',
    );

    expect(mockListRepositories).not.toHaveBeenCalled();
  });

  it('wraps single-repository preparation failures with structured repository diagnostics', async () => {
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    vi.spyOn(WorkspaceManager.prototype, 'prepareRepository').mockRejectedValue(
      new ExecutionError('Command failed with exit code 128', {
        command: {
          name: 'Git clone',
          run: 'git clone https://github.com/acme/api.git',
          timeout: 300,
          continue_on_error: false,
        },
        success: false,
        duration: 2,
        exitCode: 128,
        stdout: '',
        stderr:
          "remote: Repository not found.\nfatal: repository 'https://github.com/acme/api.git/' not found",
        error: 'Command failed with exit code 128',
      }),
    );

    await expect(
      initializeRepositories(createLogger(), {
        workspace: {
          type: 'repository',
          repository: 'acme/api',
        },
        envVars: {},
        taskRunType: TaskPayloadKind.StandardTask,
      }),
    ).rejects.toMatchObject({
      failure: {
        mode: 'fatal',
        workspaceType: 'repository',
        totalRepositories: 1,
        preparedRepositoryCount: 0,
        repositories: [
          expect.objectContaining({
            repository: 'acme/api',
            reason: 'Command failed with exit code 128',
            diagnostics: expect.stringContaining(
              'remote: Repository not found.',
            ),
          }),
        ],
      },
    });
  });

  it('installs root-level tool versions for environment workspaces at the shared workspace root', async () => {
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    vi.spyOn(
      WorkspaceManager.prototype,
      'prepareEnvironmentRepositories',
    ).mockResolvedValue({
      repoPaths: {
        'acme/api': '/tmp/acme/api',
        'acme/web': '/tmp/acme/web',
      },
    });
    const installWorkspaceToolVersionsSpy = vi
      .spyOn(WorkspaceManager.prototype, 'installWorkspaceToolVersions')
      .mockResolvedValue(undefined);

    const result = await initializeRepositories(createLogger(), {
      workspace: {
        type: 'environment',
        environmentId: 'env_123',
        environmentConfig: {
          name: 'Test Environment',
          repositories: [
            { repository: 'acme/api' },
            { repository: 'acme/web' },
          ],
          tool_versions: {
            node: '22.14.0',
          },
        },
      } as WorkspaceConfig,
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
    });

    expect(installWorkspaceToolVersionsSpy).toHaveBeenCalledWith({
      node: '22.14.0',
    });
    expect(result.usesSharedWorkspaceRoot).toBe(true);
  });

  it('installs admin workspace tools for a commit-pinned task', async () => {
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    const prepareEnvironmentRepositoriesSpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareEnvironmentRepositories')
      .mockResolvedValue({ repoPaths: {} });
    const installWorkspaceToolVersionsSpy = vi
      .spyOn(WorkspaceManager.prototype, 'installWorkspaceToolVersions')
      .mockResolvedValue(undefined);
    const envVars: Record<string, string> = {};

    await initializeRepositories(createLogger(), {
      workspace: {
        type: 'environment',
        environmentId: 'env_123',
        environmentConfig: {
          name: 'Test Environment',
          repositories: [{ repository: 'acme/api' }],
          tool_versions: { node: '22.14.0' },
        },
        sourceRepo: 'acme/api',
        sourceSha: 'deadbeef',
      } as WorkspaceConfig,
      envVars,
      taskRunType: TaskPayloadKind.StandardTask,
    });

    expect(prepareEnvironmentRepositoriesSpy).toHaveBeenCalledWith(
      expect.anything(),
      false,
      false,
      expect.objectContaining({ sourceSha: 'deadbeef' }),
      { guardedRepositoryNames: ['acme/api'] },
    );
    expect(installWorkspaceToolVersionsSpy).toHaveBeenCalledWith({
      node: '22.14.0',
    });
    // Runtime policy is projected for commands, not stored in the ordinary env.
    expect(envVars.MISE_IGNORED_CONFIG_PATHS).toBeUndefined();
  });

  it('indexes additional authorized repositories without preparing their environment', async () => {
    const workspaceRoot = createTempWorkspaceRoot();
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    const prepareEnvironmentRepositoriesSpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareEnvironmentRepositories')
      .mockResolvedValue({
        repoPaths: { 'acme/api': path.join(workspaceRoot, 'acme/api') },
      });
    vi.spyOn(
      WorkspaceManager.prototype,
      'installWorkspaceToolVersions',
    ).mockResolvedValue(undefined);
    mockListRepositories.mockResolvedValue([
      { fullName: 'acme/api', sourceControlProvider: 'github' },
      { fullName: 'acme/web', sourceControlProvider: 'github' },
    ]);

    const result = await initializeRepositories(createLogger(), {
      workspace: {
        type: 'environment',
        environmentId: 'env_123',
        environmentConfig: {
          name: 'API Environment',
          repositories: [{ repository: 'acme/api' }],
        },
      } as WorkspaceConfig,
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
      repositoryProviders: {
        'acme/api': 'github',
        'acme/web': 'github',
      },
    });

    expect(prepareEnvironmentRepositoriesSpy).toHaveBeenCalledTimes(1);
    expect(
      result.onDemandRepositories?.map((repository) => repository.fullName),
    ).toEqual(['acme/api', 'acme/web']);
    expect(
      fs.readFileSync(path.join(workspaceRoot, 'REPOSITORIES.md'), 'utf8'),
    ).toContain('| `acme/web` | no |');
  });

  it('prepares repository-free environments without repository paths', async () => {
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    const prepareEnvironmentRepositoriesSpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareEnvironmentRepositories')
      .mockResolvedValue({ repoPaths: {} });
    const installWorkspaceToolVersionsSpy = vi
      .spyOn(WorkspaceManager.prototype, 'installWorkspaceToolVersions')
      .mockResolvedValue(undefined);

    const result = await initializeRepositories(createLogger(), {
      workspace: {
        type: 'environment',
        environmentId: 'env_repository_free',
        environmentConfig: {
          name: 'Repository-free Environment',
          repositories: [],
          tool_versions: { node: '22.14.0' },
        },
      } as WorkspaceConfig,
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
    });

    expect(prepareEnvironmentRepositoriesSpy).toHaveBeenCalled();
    expect(installWorkspaceToolVersionsSpy).toHaveBeenCalledWith({
      node: '22.14.0',
    });
    expect(result).toMatchObject({
      repoPaths: {},
      repoLocalSkills: [],
      usesSharedWorkspaceRoot: true,
    });
  });

  it('enables legacy-path cleanup only for snapshot environment preparation', async () => {
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    const prepareEnvironmentRepositoriesSpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareEnvironmentRepositories')
      .mockResolvedValue({
        repoPaths: {
          'acme/api': '/tmp/acme/api',
        },
      });
    vi.spyOn(
      WorkspaceManager.prototype,
      'installWorkspaceToolVersions',
    ).mockResolvedValue(undefined);

    await initializeRepositories(createLogger(), {
      workspace: {
        type: 'environment',
        environmentId: 'env_123',
        environmentConfig: {
          name: 'Snapshot Environment',
          repositories: [{ repository: 'acme/api' }],
        },
      } as WorkspaceConfig,
      envVars: {},
      taskRunType: TaskPayloadKind.SnapshotEnvironment,
      cleanupLegacyPaths: true,
    });

    expect(prepareEnvironmentRepositoriesSpy).toHaveBeenCalledWith(
      {
        name: 'Snapshot Environment',
        repositories: [{ repository: 'acme/api' }],
      },
      false,
      true,
      {
        sourceRepo: undefined,
        sourceBranch: undefined,
        sourceSha: undefined,
      },
      { guardedRepositoryNames: [] },
    );
  });

  it('passes repository provider overrides to environment preparation', async () => {
    createTempWorkspaceRoot();
    vi.spyOn(WorkspaceManager.prototype, 'configure').mockResolvedValue(
      undefined,
    );
    const prepareEnvironmentRepositoriesSpy = vi
      .spyOn(WorkspaceManager.prototype, 'prepareEnvironmentRepositories')
      .mockResolvedValue({ repoPaths: {} });
    vi.spyOn(
      WorkspaceManager.prototype,
      'installWorkspaceToolVersions',
    ).mockResolvedValue(undefined);

    await initializeRepositories(createLogger(), {
      workspace: {
        type: 'environment',
        environmentId: 'env_123',
        environmentConfig: {
          name: 'Mixed Providers',
          repositories: [
            { repository: 'acme/github-app' },
            { repository: 'acme/gitlab-app' },
          ],
        },
      } as WorkspaceConfig,
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
      sourceControlProvider: 'github',
      repositoryProviders: {
        'acme/gitlab-app': 'gitlab',
      },
    });

    expect(prepareEnvironmentRepositoriesSpy).toHaveBeenCalledWith(
      expect.any(Object),
      false,
      false,
      expect.any(Object),
      {
        repositoryProviders: { 'acme/gitlab-app': 'gitlab' },
        guardedRepositoryNames: [],
      },
    );
  });
});

describe('initializeSystemServices', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not inject service connection env vars into command env', async () => {
    mockStartServices.mockResolvedValue([
      {
        name: 'postgres17',
        port: 5432,
        host: 'localhost',
        connectionString: 'postgresql://postgres@localhost:5432/postgres',
        envVars: {
          DATABASE_URL: 'postgresql://postgres@localhost:5432/postgres',
          POSTGRES_HOST: 'localhost',
          POSTGRES_PORT: '5432',
        },
      },
    ]);

    const envVars: Record<string, string | undefined> = {
      EXISTING_ENV: 'keep-me',
    };

    const workspace = {
      type: 'environment',
      environmentId: 'env_123',
      environmentConfig: {
        name: 'Test Environment',
        repositories: [{ repository: 'owner/repo' }],
        services: ['postgres17'],
      },
    } as WorkspaceConfig;

    const result = await initializeSystemServices(createLogger(), {
      workspace,
      envVars,
      taskRunType: TaskPayloadKind.StandardTask,
    });

    expect(mockStartServices).toHaveBeenCalledTimes(1);
    expect(result.services).toHaveLength(1);
    expect(result.env.EXISTING_ENV).toBe('keep-me');
    expect(result.env.DATABASE_URL).toBeUndefined();
    expect(result.env.POSTGRES_HOST).toBeUndefined();
    expect(envVars.DATABASE_URL).toBeUndefined();
    expect(envVars.POSTGRES_HOST).toBeUndefined();
  });

  it('injects AWS web identity env vars from environment OIDC config', async () => {
    const envVars: Record<string, string | undefined> = {};

    const workspace = {
      type: 'environment',
      environmentId: 'env_123',
      environmentConfig: {
        name: 'Test Environment',
        repositories: [{ repository: 'owner/repo' }],
        oidc: {
          aws: {
            role_arn: 'arn:aws:iam::123456789012:role/example',
            token_file: '/home/roomote/.roomote/oidc/aws/token',
            region: 'us-east-1',
          },
        },
      },
    } as WorkspaceConfig;

    await initializeSystemServices(createLogger(), {
      workspace,
      envVars,
      taskRunType: TaskPayloadKind.StandardTask,
    });

    expect(envVars.AWS_WEB_IDENTITY_TOKEN_FILE).toBe(
      '/home/roomote/.roomote/oidc/aws/token',
    );
    expect(envVars.AWS_ROLE_ARN).toBe('arn:aws:iam::123456789012:role/example');
    expect(envVars.AWS_REGION).toBe('us-east-1');
    expect(envVars.AWS_DEFAULT_REGION).toBe('us-east-1');
  });
});

describe('initializeEnvironmentServices', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('passes per-port proxy routing settings through when starting port proxies', async () => {
    const workspace = {
      type: 'environment',
      environmentId: 'env_123',
      environmentConfig: {
        name: 'Test Environment',
        repositories: [{ repository: 'owner/repo' }],
      },
    } as WorkspaceConfig;

    const unauthenticatedPorts = new Set(['PUBLIC']);
    const wildcardPrefixPorts = new Set(['PREVIEW']);

    await initializeEnvironmentServices(createLogger(), {
      workspace,
      envVars: {},
      taskRunType: TaskPayloadKind.StandardTask,
      serviceContext: {
        taskId: 'task_123',
        publicKey: 'base64-public-key',
        proxyPorts: { DASHBOARD: 49152 },
        appPorts: { DASHBOARD: 3000 },
        unauthenticatedPorts,
        subdomains: { DASHBOARD: 'dashboard.pocketflows' },
        wildcardPrefixPorts,
        authCookieName: 'preview_auth_nested',
        authBypassPaths: { DASHBOARD: ['/health'] },
        authBypassHeaderValue: 'bypass-token',
        authBypassHeaderName: 'x-roomote-bypass',
      } as never,
    });

    expect(mockStartPortProxies).toHaveBeenCalledWith({
      proxyPorts: { DASHBOARD: 49152 },
      appPorts: { DASHBOARD: 3000 },
      taskId: 'task_123',
      publicKey: 'base64-public-key',
      unauthenticatedPorts,
      subdomains: { DASHBOARD: 'dashboard.pocketflows' },
      wildcardPrefixPorts,
      authCookieName: 'preview_auth_nested',
      authBypassPaths: { DASHBOARD: ['/health'] },
      authBypassHeaderValue: 'bypass-token',
      authBypassHeaderName: 'x-roomote-bypass',
    });
  });
});

describe('setupOrganizationEnvironment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('installs environment skills before running repository commands', async () => {
    const installSkillsSpy = vi
      .spyOn(WorkspaceManager.prototype, 'installEnvironmentSkills')
      .mockResolvedValue(undefined);
    const installManualSkillsSpy = vi
      .spyOn(WorkspaceManager.prototype, 'installManualEnvironmentSkills')
      .mockResolvedValue(undefined);
    const executeRepoCommandsSpy = vi
      .spyOn(WorkspaceManager.prototype, 'executeEnvironmentRepositoryCommands')
      .mockResolvedValue(undefined);

    const workspace: Extract<WorkspaceConfig, { type: 'environment' }> = {
      type: 'environment',
      environmentId: 'env_123',
      environmentConfig: {
        name: 'Test Environment',
        repositories: [{ repository: 'owner/repo' }],
        skills: {
          'vercel-labs/agent-skills': ['web-design-guidelines'],
        },
        manualSkills: [
          {
            name: 'my-manual-skill',
            description: 'Adds a custom skill.',
            content: '# My Manual Skill\n',
          },
        ],
      },
    };

    await setupOrganizationEnvironment(createLogger(), {
      environment: workspace,
      envVars: {},
      preparedWorkspace: {
        workspacePath: '/tmp/workspace',
        environment: {
          repoPaths: {
            'owner/repo': '/tmp/workspace/owner/repo',
          },
        },
      },
    });

    expect(installSkillsSpy).toHaveBeenCalledWith({
      'vercel-labs/agent-skills': ['web-design-guidelines'],
    });
    expect(installManualSkillsSpy).toHaveBeenCalledWith([
      {
        name: 'my-manual-skill',
        description: 'Adds a custom skill.',
        content: '# My Manual Skill\n',
      },
    ]);
    expect(executeRepoCommandsSpy).toHaveBeenCalledWith(
      workspace.environmentConfig.repositories,
      { 'owner/repo': '/tmp/workspace/owner/repo' },
      undefined,
      {
        continueOnError: true,
        onCommandStart: expect.any(Function),
        onCommandResult: expect.any(Function),
        onCommandFailure: expect.any(Function),
      },
    );
    const installCallOrder = installSkillsSpy.mock.invocationCallOrder.at(0);
    const installManualCallOrder =
      installManualSkillsSpy.mock.invocationCallOrder.at(0);
    const executeCallOrder =
      executeRepoCommandsSpy.mock.invocationCallOrder.at(0);

    expect(installCallOrder).toBeDefined();
    expect(installManualCallOrder).toBeDefined();
    expect(executeCallOrder).toBeDefined();

    if (installCallOrder !== undefined && executeCallOrder !== undefined) {
      expect(installCallOrder).toBeLessThan(executeCallOrder);
    }

    if (
      installManualCallOrder !== undefined &&
      executeCallOrder !== undefined
    ) {
      expect(installManualCallOrder).toBeLessThan(executeCallOrder);
    }
  });

  it('warns and continues when snapshot resume repository commands fail', async () => {
    vi.spyOn(
      WorkspaceManager.prototype,
      'installEnvironmentSkills',
    ).mockResolvedValue(undefined);
    vi.spyOn(
      WorkspaceManager.prototype,
      'installManualEnvironmentSkills',
    ).mockResolvedValue(undefined);
    const executeRepoCommandsSpy = vi
      .spyOn(WorkspaceManager.prototype, 'executeEnvironmentRepositoryCommands')
      .mockImplementation(
        async (_repositories, _repoPaths, _userEnvVars, options) => {
          options?.onCommandFailure?.({
            repository: 'owner/repo',
            result: {
              command: {
                name: 'Build backend',
                run: 'pnpm build',
                timeout: 600,
                continue_on_error: true,
              },
              success: false,
              duration: 50,
              exitCode: 2,
              stdout: 'Build output',
              stderr: 'Type error',
              error: 'Command failed with exit code 2',
            },
          });
        },
      );
    const logger = createLogger();
    const workspace: Extract<WorkspaceConfig, { type: 'environment' }> = {
      type: 'environment',
      environmentId: 'env_123',
      environmentConfig: {
        name: 'Test Environment',
        repositories: [
          {
            repository: 'owner/repo',
            commands: [
              {
                name: 'Build backend',
                run: 'pnpm build',
                timeout: 600,
                continue_on_error: false,
              },
            ],
          },
        ],
      },
    };

    const warnings = await setupOrganizationEnvironment(logger, {
      environment: workspace,
      envVars: {},
      preparedWorkspace: {
        workspacePath: '/tmp/workspace',
        environment: {
          repoPaths: {
            repo: '/tmp/workspace/repo',
          },
        },
      },
      continueRepositoryCommandFailures: true,
    });

    expect(executeRepoCommandsSpy).toHaveBeenCalledWith(
      workspace.environmentConfig.repositories,
      { repo: '/tmp/workspace/repo' },
      undefined,
      {
        continueOnError: true,
        onCommandStart: expect.any(Function),
        onCommandResult: expect.any(Function),
        onCommandFailure: expect.any(Function),
      },
    );
    expect(warnings).toEqual([
      {
        message:
          'Optional environment command "Build backend" failed for owner/repo: Command failed with exit code 2',
      },
    ]);
    expect(logger.userLog.warn).toHaveBeenCalledWith(
      'Optional environment command "Build backend" failed for owner/repo: Command failed with exit code 2 Continuing without a fully configured environment.',
    );
    expect(logger.debug.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'Environment command "Build backend" failed during environment setup:',
      ),
    );
    expect(logger.debug.warn).toHaveBeenCalledWith(
      expect.stringContaining('stdout -> Build output'),
    );
    expect(logger.debug.warn).toHaveBeenCalledWith(
      expect.stringContaining('stderr -> Type error'),
    );
  });

  it('treats environment repository command failures as optional warnings', async () => {
    vi.spyOn(
      WorkspaceManager.prototype,
      'installEnvironmentSkills',
    ).mockResolvedValue(undefined);
    vi.spyOn(
      WorkspaceManager.prototype,
      'installManualEnvironmentSkills',
    ).mockResolvedValue(undefined);
    const executeRepoCommandsSpy = vi
      .spyOn(WorkspaceManager.prototype, 'executeEnvironmentRepositoryCommands')
      .mockImplementation(
        async (_repositories, _repoPaths, _userEnvVars, options) => {
          options?.onCommandFailure?.({
            repository: 'owner/repo',
            result: {
              command: {
                name: 'Build backend',
                run: 'pnpm build',
                timeout: 600,
                continue_on_error: false,
              },
              success: false,
              duration: 50,
              exitCode: 2,
              stdout: 'Build output',
              stderr: 'Type error',
              error: 'Command failed with exit code 2',
            },
          });
        },
      );
    const workspace: Extract<WorkspaceConfig, { type: 'environment' }> = {
      type: 'environment',
      environmentId: 'env_123',
      environmentConfig: {
        name: 'Test Environment',
        repositories: [
          {
            repository: 'owner/repo',
            commands: [
              {
                name: 'Build backend',
                run: 'pnpm build',
                timeout: 600,
                continue_on_error: false,
              },
            ],
          },
        ],
      },
    };

    const logger = createLogger();

    await expect(
      setupOrganizationEnvironment(logger, {
        environment: workspace,
        envVars: {},
        preparedWorkspace: {
          workspacePath: '/tmp/workspace',
          environment: {
            repoPaths: {
              repo: '/tmp/workspace/repo',
            },
          },
        },
        continueRepositoryCommandFailures: true,
      }),
    ).resolves.toEqual([
      {
        message:
          'Optional environment command "Build backend" failed for owner/repo: Command failed with exit code 2',
      },
    ]);

    expect(executeRepoCommandsSpy).toHaveBeenCalledWith(
      workspace.environmentConfig.repositories,
      { repo: '/tmp/workspace/repo' },
      undefined,
      {
        continueOnError: true,
        onCommandStart: expect.any(Function),
        onCommandResult: expect.any(Function),
        onCommandFailure: expect.any(Function),
      },
    );
    expect(logger.userLog.warn).toHaveBeenCalledWith(
      'Optional environment command "Build backend" failed for owner/repo: Command failed with exit code 2 Continuing without a fully configured environment.',
    );
  });
});
