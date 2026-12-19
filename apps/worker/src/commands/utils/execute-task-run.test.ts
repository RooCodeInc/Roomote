import { ToolConfigGuard } from '../../env/tool-config-guard';

const {
  createHarnessLoggerMock,
  buildEnvironmentShellEnvVarsMock,
  createComputeProviderUsageIntervalMock,
  createWorkerHeartbeatIntervalMock,
  createStartupLoggerMock,
  findFirstByIdMock,
  findToolConfigSourceRunMock,
  finalizeJobMock,
  handleTaskRunErrorMock,
  injectEnvVarsMock,
  sdkTaskRunsRecordEventMock,
  sdkTaskRunsStampMilestoneMock,
  sdkTaskRunsUpdateEnvironmentSetupMock,
  sdkTaskRunsUpdateMock,
  setupMock,
  workerEnvFromProcessEnvMock,
  writeBashrcMock,
  writeToolConfigShellGuardMock,
  markEgressReadyMock,
  readEgressDeliveryMock,
} = vi.hoisted(() => ({
  buildEnvironmentShellEnvVarsMock: vi.fn(() => ({ FOO: 'bar' })),
  createHarnessLoggerMock: vi.fn(),
  createComputeProviderUsageIntervalMock: vi.fn(() => ({
    stop: vi.fn(),
    flush: vi.fn().mockResolvedValue(undefined),
  })),
  createWorkerHeartbeatIntervalMock: vi.fn(() => ({ __interval: true })),
  createStartupLoggerMock: vi.fn(),
  findFirstByIdMock: vi.fn(),
  findToolConfigSourceRunMock: vi.fn(),
  finalizeJobMock: vi.fn().mockResolvedValue(undefined),
  handleTaskRunErrorMock: vi.fn().mockResolvedValue('failed'),
  injectEnvVarsMock: vi.fn(),
  sdkTaskRunsRecordEventMock: vi.fn().mockResolvedValue(undefined),
  sdkTaskRunsStampMilestoneMock: vi.fn().mockResolvedValue(undefined),
  sdkTaskRunsUpdateEnvironmentSetupMock: vi.fn().mockResolvedValue(undefined),
  sdkTaskRunsUpdateMock: vi.fn().mockResolvedValue(undefined),
  setupMock: vi.fn(),
  workerEnvFromProcessEnvMock: vi.fn(),
  writeBashrcMock: vi.fn(),
  writeToolConfigShellGuardMock: vi.fn(),
  markEgressReadyMock: vi.fn().mockResolvedValue({ requested: true }),
  readEgressDeliveryMock: vi.fn(),
}));

const { captureWorkerExceptionMock } = vi.hoisted(() => ({
  captureWorkerExceptionMock: vi.fn(),
}));

const { resolveWorkerReleaseMetadataMock } = vi.hoisted(() => ({
  resolveWorkerReleaseMetadataMock: vi.fn(),
}));

vi.mock('@roomote/sdk/client', () => ({
  sdk: {
    mcpConnections: {
      markCredentialEgressBootstrapReady: markEgressReadyMock,
      getCredentialEgressDelivery: readEgressDeliveryMock,
    },
    taskRuns: {
      findFirstById: findFirstByIdMock,
      findToolConfigSourceRun: findToolConfigSourceRunMock,
      recordEvent: sdkTaskRunsRecordEventMock,
      stampMilestone: sdkTaskRunsStampMilestoneMock,
      update: sdkTaskRunsUpdateMock,
      updateEnvironmentSetup: sdkTaskRunsUpdateEnvironmentSetupMock,
    },
  },
}));

vi.mock('../../env', () => ({
  WorkerEnv: {
    fromProcessEnv: workerEnvFromProcessEnvMock,
  },
}));

vi.mock('../../logging', () => ({
  HARNESS_LOG_FILE_NAME: 'test-harness.log',
  createHarnessLogger: createHarnessLoggerMock,
  createStartupLogger: createStartupLoggerMock,
}));

vi.mock('../../monitoring/sentry', () => ({
  captureWorkerException: captureWorkerExceptionMock,
}));

vi.mock('../../monitoring/worker-release-metadata', () => ({
  resolveWorkerReleaseMetadata: resolveWorkerReleaseMetadataMock,
}));

vi.mock('../../run-task/polling/worker-heartbeat', () => ({
  createWorkerHeartbeatInterval: createWorkerHeartbeatIntervalMock,
}));

vi.mock('../../run-task/polling/compute-provider-usage', () => ({
  createComputeProviderUsageInterval: createComputeProviderUsageIntervalMock,
}));

vi.mock('../../callbacks', () => ({
  callbackMap: {
    standard: {},
    slack_app_mention: {},
  },
}));

vi.mock('../setup', () => ({
  setup: setupMock,
}));

vi.mock('./env-vars', () => ({
  buildEnvironmentShellEnvVars: buildEnvironmentShellEnvVarsMock,
  injectEnvVars: injectEnvVarsMock,
  writeBashrc: writeBashrcMock,
  writeToolConfigShellGuard: writeToolConfigShellGuardMock,
}));

vi.mock('./service-context', () => ({
  buildServiceContextForPreviewProxy: vi.fn(() => ({
    serviceContext: 'preview-proxy',
  })),
}));

vi.mock('./task-run-lifecycle', () => ({
  finalizeJob: finalizeJobMock,
  handleTaskRunError: handleTaskRunErrorMock,
}));

import { RunStatus, TaskPayloadKind } from '@roomote/types';

import { WorkspaceRepositoryPreparationError } from '../setup/workspace/types';
import * as executeTaskRunModule from './execute-task-run';

const { executeTaskRun } = executeTaskRunModule;

describe('executeTaskRun', () => {
  it('finishes normal bootstrap and waits for verified delivery before protected model execution', async () => {
    let release!: (value: { environment: Record<string, string> }) => void;
    readEgressDeliveryMock.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const nonce = '11111111-1111-4111-8111-111111111111';
    let admitted = false;
    const workerEnv = {
      toolConfigGuard: new ToolConfigGuard(),
      authToken: 'run-token-123',
      trpcUrl: 'http://api:3001',
      appEnv: 'development',
      credentialEgressBootstrapRequired: true,
      credentialEgressBootstrapNonce: nonce,
      setRuntimeEnv: vi.fn(),
      addUserEnv: vi.fn(),
      buildUserFacingEnv: vi.fn(() => ({ PATH: '/usr/bin' })),
      acceptCredentialEgressDelivery: vi.fn(() => {
        admitted = true;
      }),
      buildCredentialEgressClientEnv: vi.fn(() =>
        admitted
          ? {
              ROOMOTE_SERVICE_BASE_URL: 'http://api:3001/api/credential-egress',
            }
          : {},
      ),
    };
    workerEnvFromProcessEnvMock.mockReturnValueOnce(workerEnv);
    const runFn = vi.fn().mockResolvedValue({ status: RunStatus.Idle });
    const execution = executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn: vi.fn().mockResolvedValue({
        taskRun: {
          id: 42,
          taskId: 'task-42',
          payloadKind: TaskPayloadKind.StandardTask,
          harness: 'opencode-server',
          payload: { repo: 'owner/repo', environmentId: 'env-1' },
        },
        envVars: {},
      }),
      workspaceConfigFn: vi.fn().mockResolvedValue({
        type: 'environment',
        environmentId: 'env-1',
        environmentConfig: {
          name: 'Test',
          repositories: [{ repository: 'owner/repo' }],
        },
      }),
      runFn,
    });
    await vi.waitFor(() =>
      expect(readEgressDeliveryMock).toHaveBeenCalledWith(nonce),
    );
    expect(markEgressReadyMock).toHaveBeenCalledWith(nonce);
    expect(setupMock).toHaveBeenCalledWith(
      expect.objectContaining({ backgroundEnvironmentSetup: false }),
    );
    expect(runFn).not.toHaveBeenCalled();
    expect(workerEnv.acceptCredentialEgressDelivery).not.toHaveBeenCalled();
    release({
      environment: {
        ROOMOTE_SERVICE_BASE_URL: 'http://api:3001/api/credential-egress',
      },
    });
    await expect(execution).resolves.toBe(true);
    expect(workerEnv.acceptCredentialEgressDelivery).toHaveBeenCalledTimes(1);
    expect(workerEnv.addUserEnv).not.toHaveBeenCalled();
    expect(runFn).toHaveBeenCalledTimes(1);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();

    createStartupLoggerMock.mockReturnValue({
      debug: {
        log: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
      setFilePath: vi.fn(),
    });

    createHarnessLoggerMock.mockReturnValue({
      runId: 42,
      filePath: '/tmp/test-harness.log',
      log: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    });

    workerEnvFromProcessEnvMock.mockReturnValue({
      toolConfigGuard: new ToolConfigGuard(),
      buildCredentialEgressClientEnv: vi.fn(() => ({})),
      authToken: 'run-token-123',
      trpcUrl: 'https://api-example.ngrok.dev',
      appEnv: 'development',
      setRuntimeEnv: vi.fn(),
      addUserEnv: vi.fn(),
      buildUserFacingEnv: vi.fn(() => ({
        PATH: '/usr/bin',
      })),
    });
    resolveWorkerReleaseMetadataMock.mockReturnValue({
      workerReleaseTag: 'worker-v1.2.3',
      workerVersion: '1.2.3',
      workerCommit: 'abc123',
    });

    setupMock.mockResolvedValue({
      preparedWorkspace: {
        workspacePath: '/tmp/workspace',
        usesSharedWorkspaceRoot: false,
      },
    });
    findFirstByIdMock.mockResolvedValue(undefined);
  });

  it('keeps user env separate while routing model traffic through the proxy', async () => {
    const runFn = vi.fn().mockResolvedValue({
      status: RunStatus.Idle,
    });

    const fetchFn = vi.fn().mockResolvedValue({
      taskRun: {
        id: 42,
        taskId: 'task-42',
        payloadKind: TaskPayloadKind.StandardTask,
        harness: 'opencode-server',
        payload: {
          repo: 'owner/repo',
          repositoryProviders: {
            'owner/repo': 'gitlab',
          },
        },
      },
      envVars: {
        FOO: 'bar',
      },
      gitAuthor: {
        name: 'Chris',
        email: 'chris@example.com',
      },
    });

    const workspaceConfigFn = vi.fn().mockResolvedValue({
      env: {},
    });

    const result = await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn,
      workspaceConfigFn,
      runFn,
    });

    expect(result).toBe(true);
    expect(setupMock).toHaveBeenCalledTimes(1);
    expect(createWorkerHeartbeatIntervalMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 42,
        logger: expect.objectContaining({
          warn: expect.any(Function),
        }),
      }),
    );
    expect(createComputeProviderUsageIntervalMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 42,
        computeProvider: 'docker',
        logger: expect.objectContaining({
          warn: expect.any(Function),
        }),
      }),
    );
    expect(createHarnessLoggerMock).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        logToConsole: false,
      }),
    );

    const setupArgs = setupMock.mock.calls[0]?.[0];
    expect(setupArgs.workspace.userEnvVars).toEqual({
      FOO: 'bar',
    });
    expect(setupArgs.workspace.envVars).toMatchObject({
      FOO: 'bar',
    });
    expect(injectEnvVarsMock).toHaveBeenCalledWith(
      expect.objectContaining({ FOO: 'bar' }),
      expect.anything(),
      expect.objectContaining({
        toolConfigGuard: expect.any(ToolConfigGuard),
      }),
    );
    expect(setupArgs.workspace.repositoryProviders).toEqual({
      'owner/repo': 'gitlab',
    });
    expect(typeof setupArgs.recordPhase).toBe('function');
    expect(sdkTaskRunsStampMilestoneMock).toHaveBeenCalledWith({
      runId: 42,
      field: 'setupCompletedAt',
    });
  });

  it('scrubs the sandbox OpenRouter source key before shell and repository setup', async () => {
    const runFn = vi.fn().mockResolvedValue({ status: RunStatus.Idle });
    const fetchFn = vi.fn().mockResolvedValue({
      taskRun: {
        id: 42,
        taskId: 'task-42',
        payloadKind: TaskPayloadKind.StandardTask,
        harness: 'opencode-server',
        payload: { environmentId: 'environment-1' },
      },
      envVars: {
        FOO: 'bar',
        SANDBOX_OPENROUTER_API_KEY: 'sandbox-openrouter-key',
      },
    });

    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn,
      workspaceConfigFn: vi.fn().mockResolvedValue({ env: {} }),
      runFn,
    });

    expect(injectEnvVarsMock.mock.calls[0]?.[0]).toEqual(
      expect.not.objectContaining({
        SANDBOX_OPENROUTER_API_KEY: expect.anything(),
      }),
    );
    const setupArgs = setupMock.mock.calls[0]?.[0];
    expect(setupArgs.sandboxOpenRouterApiKey).toBe('sandbox-openrouter-key');
    expect(setupArgs.workspace.envVars).not.toHaveProperty(
      'SANDBOX_OPENROUTER_API_KEY',
    );
    expect(setupArgs.workspace.userEnvVars).toEqual({ FOO: 'bar' });
    expect(runFn.mock.calls[0]?.[0]?.jobContext.envVars).not.toHaveProperty(
      'SANDBOX_OPENROUTER_API_KEY',
    );
  });

  it('writes environment preview shell files without outer model transport values', async () => {
    const runFn = vi.fn().mockResolvedValue({ status: RunStatus.Idle });
    const buildUserFacingEnv = vi.fn(() => ({
      FOO: 'bar',
      R_MODEL: 'openai/outer-model',
      R_SMALL_MODEL_REASONING_EFFORT: 'low',
      R_VISION_MODEL: 'openai/nested-vision-model',
    }));
    workerEnvFromProcessEnvMock.mockReturnValueOnce({
      toolConfigGuard: new ToolConfigGuard(),
      buildCredentialEgressClientEnv: vi.fn(() => ({})),
      authToken: 'run-token-123',
      trpcUrl: 'https://api-example.ngrok.dev',
      appEnv: 'development',
      setRuntimeEnv: vi.fn(),
      addUserEnv: vi.fn(),
      buildUserFacingEnv,
    });

    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn: vi.fn().mockResolvedValue({
        taskRun: {
          id: 42,
          taskId: 'task-42',
          payloadKind: TaskPayloadKind.StandardTask,
          harness: 'opencode-server',
          payload: { environmentId: 'environment-1' },
        },
        envVars: {
          R_MODEL: 'openai/outer-model',
          R_SMALL_MODEL_REASONING_EFFORT: 'low',
        },
      }),
      workspaceConfigFn: vi.fn().mockResolvedValue({
        type: 'environment',
        environmentId: 'environment-1',
        environmentConfig: {
          name: 'Test Environment',
          repositories: [{ repository: 'owner/repo' }],
          env: { R_VISION_MODEL: 'openai/nested-vision-model' },
        },
      }),
      runFn,
    });

    expect(injectEnvVarsMock).toHaveBeenCalledWith(
      expect.objectContaining({ R_MODEL: 'openai/outer-model' }),
      expect.anything(),
      expect.objectContaining({
        omitInheritedModelRuntimeEnvFromShell: true,
      }),
    );
    expect(buildEnvironmentShellEnvVarsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        R_MODEL: 'openai/outer-model',
        R_VISION_MODEL: 'openai/nested-vision-model',
      }),
      ['R_VISION_MODEL'],
    );
    expect(writeBashrcMock).toHaveBeenCalledWith({ FOO: 'bar' });
    expect(runFn).toHaveBeenCalledTimes(1);
  });

  it('passes environment setup warnings through to the task runtime', async () => {
    const runFn = vi.fn().mockResolvedValue({
      status: RunStatus.Idle,
    });

    setupMock.mockResolvedValueOnce({
      preparedWorkspace: {
        workspacePath: '/tmp/workspace',
        usesSharedWorkspaceRoot: false,
        environmentSetupWarnings: [
          {
            message:
              'Environment command "pnpm install" failed for owner/repo: Command failed with exit code 1',
          },
        ],
      },
    });

    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn: vi.fn().mockResolvedValue({
        taskRun: {
          id: 42,
          taskId: 'task-42',
          payloadKind: TaskPayloadKind.StandardTask,
          harness: 'opencode-server',
          payload: {
            repo: 'owner/repo',
          },
        },
        envVars: {},
        gitAuthor: {
          name: 'Chris',
          email: 'chris@example.com',
        },
      }),
      workspaceConfigFn: vi.fn().mockResolvedValue({ env: {} }),
      runFn,
    });

    expect(runFn).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceReadinessWarnings: [
          'Environment command "pnpm install" failed for owner/repo: Command failed with exit code 1',
        ],
      }),
    );
  });

  it('records outer workspace-config and setup phases before the harness starts', async () => {
    const startupLogger = {
      debug: {
        log: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
      setFilePath: vi.fn(),
    };
    const runFn = vi.fn().mockResolvedValue({
      status: RunStatus.Idle,
    });

    createStartupLoggerMock.mockReturnValue(startupLogger);
    setupMock.mockResolvedValueOnce({
      preparedWorkspace: {
        workspacePath: '/tmp/workspace',
        usesSharedWorkspaceRoot: false,
      },
    });

    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn: vi.fn().mockResolvedValue({
        taskRun: {
          id: 42,
          taskId: 'task-42',
          payloadKind: TaskPayloadKind.StandardTask,
          harness: 'opencode-server',
          payload: {
            repo: 'owner/repo',
          },
        },
        envVars: {},
        gitAuthor: {
          name: 'Chris',
          email: 'chris@example.com',
        },
      }),
      workspaceConfigFn: vi.fn().mockResolvedValue({
        type: 'repository',
        env: {},
      }),
      runFn,
    });

    expect(sdkTaskRunsRecordEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 42,
        source: 'worker_runtime',
        eventType: 'phase',
        message: 'resolveWorkspaceConfig',
        details: expect.objectContaining({
          phase: 'resolveWorkspaceConfig',
          outcome: 'ok',
          durationMs: expect.any(Number),
          setupMode: 'full',
        }),
      }),
    );
    expect(sdkTaskRunsRecordEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 42,
        source: 'worker_runtime',
        eventType: 'phase',
        message: 'setupWorkspace',
        details: expect.objectContaining({
          phase: 'setupWorkspace',
          outcome: 'ok',
          durationMs: expect.any(Number),
          setupMode: 'full',
          workspaceType: 'repository',
        }),
      }),
    );
    expect(startupLogger.setFilePath).toHaveBeenCalledWith(
      expect.stringContaining('/tmp/test-harness.log'),
    );
  });

  it('starts eligible environment-backed tasks before background environment setup finishes', async () => {
    let releaseBackgroundSetup: (() => void) | undefined;
    const runFn = vi.fn().mockResolvedValue({
      status: RunStatus.Idle,
    });

    setupMock.mockResolvedValueOnce({
      preparedWorkspace: {
        workspacePath: '/tmp/workspace',
        usesSharedWorkspaceRoot: false,
        environmentSetupWarnings: [
          {
            message:
              'Environment setup is still running in the background. Docker projects may still be building or waiting for health checks, and repository setup commands may still be installing dependencies or preparing services.',
          },
        ],
      },
      backgroundEnvironmentSetup: new Promise((resolve) => {
        releaseBackgroundSetup = () =>
          resolve([
            {
              message:
                'Optional environment command "pnpm install" failed for owner/repo: Command failed with exit code 1',
            },
          ]);
      }),
    });

    const executionPromise = executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn: vi.fn().mockResolvedValue({
        taskRun: {
          id: 42,
          taskId: 'task-42',
          payloadKind: TaskPayloadKind.StandardTask,
          harness: 'opencode-server',
          payload: {
            repo: 'owner/repo',
            environmentId: 'env-1',
          },
        },
        envVars: {},
        gitAuthor: {
          name: 'Chris',
          email: 'chris@example.com',
        },
      }),
      workspaceConfigFn: vi.fn().mockResolvedValue({
        type: 'environment',
        environmentId: 'env-1',
        environmentConfig: {
          name: 'Test Environment',
          repositories: [{ repository: 'owner/repo' }],
        },
      }),
      runFn,
    });

    await vi.waitFor(() => {
      expect(runFn).toHaveBeenCalledTimes(1);
    });
    expect(finalizeJobMock).not.toHaveBeenCalled();
    expect(setupMock).toHaveBeenCalledWith(
      expect.objectContaining({
        backgroundEnvironmentSetup: true,
      }),
    );
    expect(runFn).toHaveBeenCalledWith(
      expect.objectContaining({
        backgroundEnvironmentSetup: expect.objectContaining({
          hasPendingBackgroundSetup: true,
        }),
      }),
    );
    expect(sdkTaskRunsUpdateEnvironmentSetupMock).toHaveBeenCalledWith({
      runId: 42,
      state: 'running',
    });

    releaseBackgroundSetup?.();
    await executionPromise;

    expect(finalizeJobMock).toHaveBeenCalledTimes(1);
    expect(sdkTaskRunsUpdateEnvironmentSetupMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 42,
        state: 'completed_with_warnings',
        completedAt: expect.any(Date),
      }),
    );
    expect(sdkTaskRunsRecordEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'decision',
        details: expect.objectContaining({
          reason: 'background_environment_setup_warning',
          warnings: [
            'Optional environment command "pnpm install" failed for owner/repo: Command failed with exit code 1',
          ],
        }),
      }),
    );
  });

  it('keeps Slack setup onboarding on the blocking environment setup path', async () => {
    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn: vi.fn().mockResolvedValue({
        taskRun: {
          id: 42,
          taskId: 'task-42',
          payloadKind: TaskPayloadKind.SlackAppMention,
          harness: 'opencode-server',
          payload: {
            repo: 'owner/repo',
            environmentId: 'env-1',
            webPath: '/setup',
            channel: 'C123',
            user: 'U123',
            text: 'start setup',
            ts: '1710000000.000100',
          },
        },
        envVars: {},
        setupOnboardingTask: true,
        gitAuthor: {
          name: 'Chris',
          email: 'chris@example.com',
        },
      }),
      workspaceConfigFn: vi.fn().mockResolvedValue({
        type: 'environment',
        environmentId: 'env-1',
        environmentConfig: {
          name: 'Test Environment',
          repositories: [{ repository: 'owner/repo' }],
        },
      }),
      runFn: vi.fn().mockResolvedValue({
        status: RunStatus.Idle,
      }),
    });

    expect(setupMock).toHaveBeenCalledWith(
      expect.objectContaining({
        backgroundEnvironmentSetup: false,
      }),
    );
  });

  it('keeps Slack setup onboarding on the blocking path when the typed flag is absent', async () => {
    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn: vi.fn().mockResolvedValue({
        taskRun: {
          id: 42,
          taskId: 'task-42',
          payloadKind: TaskPayloadKind.SlackAppMention,
          harness: 'opencode-server',
          payload: {
            repo: 'owner/repo',
            environmentId: 'env-1',
            webPath: '/setup',
            channel: 'C123',
            user: 'U123',
            text: 'start setup',
            ts: '1710000000.000100',
          },
        },
        envVars: {},
        gitAuthor: {
          name: 'Chris',
          email: 'chris@example.com',
        },
      }),
      workspaceConfigFn: vi.fn().mockResolvedValue({
        type: 'environment',
        environmentId: 'env-1',
        environmentConfig: {
          name: 'Test Environment',
          repositories: [{ repository: 'owner/repo' }],
        },
      }),
      runFn: vi.fn().mockResolvedValue({
        status: RunStatus.Idle,
      }),
    });

    expect(setupMock).toHaveBeenCalledWith(
      expect.objectContaining({
        backgroundEnvironmentSetup: false,
      }),
    );
  });

  it('refreshes the shell tool config guard before setup runs', async () => {
    findToolConfigSourceRunMock.mockResolvedValue({
      taskRunType: TaskPayloadKind.StandardTask,
      payload: { repo: 'owner/repo', environmentId: 'env-1' },
      guardedRepositoryNames: ['owner/repo'],
    });
    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn: vi.fn().mockResolvedValue({
        taskRun: {
          id: 42,
          taskId: 'task-42',
          payloadKind: TaskPayloadKind.SnapshotResume,
          harness: 'opencode-server',
          sourceRunId: 41,
          payload: {
            repo: 'owner/repo',
            environmentId: 'env-1',
            sourceRunId: 41,
            sourceSnapshotId: 'snap-1',
          },
        },
        envVars: {
          MISE_AUTO_INSTALL: 'true',
          MISE_IGNORED_CONFIG_PATHS: '/opt/deployment-ignored',
        },
      }),
      workspaceConfigFn: vi.fn().mockResolvedValue({
        type: 'environment',
        environmentId: 'env-1',
        environmentConfig: {
          name: 'Test Environment',
          repositories: [{ repository: 'owner/repo' }],
        },
      }),
      runFn: vi.fn().mockResolvedValue({ status: RunStatus.Idle }),
    });

    expect(writeToolConfigShellGuardMock).toHaveBeenCalledWith({
      MISE_IGNORED_CONFIG_PATHS: expect.stringMatching(
        /^\/opt\/deployment-ignored:.+\/owner\/repo$/,
      ),
      MISE_AUTO_INSTALL: 'false',
    });
    expect(
      writeToolConfigShellGuardMock.mock.invocationCallOrder[0],
    ).toBeLessThan(setupMock.mock.invocationCallOrder[0]!);
  });

  it('keeps resumed setup onboarding jobs on the blocking environment setup path', async () => {
    findToolConfigSourceRunMock.mockResolvedValue({
      taskRunType: TaskPayloadKind.StandardTask,
      payload: { repo: 'owner/repo', environmentId: 'env-1' },
      guardedRepositoryNames: [],
    });
    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn: vi.fn().mockResolvedValue({
        taskRun: {
          id: 42,
          taskId: 'task-42',
          payloadKind: TaskPayloadKind.SnapshotResume,
          harness: 'opencode-server',
          sourceRunId: 41,
          payload: {
            repo: 'owner/repo',
            environmentId: 'env-1',
            sourceRunId: 41,
            sourceSnapshotId: 'snap-1',
          },
        },
        envVars: {},
        gitAuthor: {
          name: 'Chris',
          email: 'chris@example.com',
        },
        setupOnboardingTask: true,
      }),
      workspaceConfigFn: vi.fn().mockResolvedValue({
        type: 'environment',
        environmentId: 'env-1',
        environmentConfig: {
          name: 'Test Environment',
          repositories: [{ repository: 'owner/repo' }],
        },
      }),
      runFn: vi.fn().mockResolvedValue({
        status: RunStatus.Idle,
      }),
    });

    expect(setupMock).toHaveBeenCalledWith(
      expect.objectContaining({
        backgroundEnvironmentSetup: false,
      }),
    );
  });

  it('reads WorkerEnv after fetchFn returns so bootstrap failures keep launcher env tags intact', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      taskRun: {
        id: 42,
        taskId: 'task-42',
        payloadKind: TaskPayloadKind.StandardTask,
        harness: 'opencode-server',
        payload: {
          repo: 'owner/repo',
        },
      },
      envVars: {},
      gitAuthor: {
        name: 'Chris',
        email: 'chris@example.com',
      },
    });

    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn,
      workspaceConfigFn: vi.fn().mockResolvedValue({ env: {} }),
      runFn: vi.fn().mockResolvedValue({
        status: RunStatus.Idle,
      }),
    });

    const fetchInvocationOrder = fetchFn.mock.invocationCallOrder[0];
    const workerEnvInvocationOrder =
      workerEnvFromProcessEnvMock.mock.invocationCallOrder[0];

    expect(fetchInvocationOrder).toBeDefined();
    expect(workerEnvInvocationOrder).toBeDefined();
    expect(fetchInvocationOrder!).toBeLessThan(workerEnvInvocationOrder!);
  });

  it('emits a phase task_run_event with duration when setup invokes recordPhase', async () => {
    setupMock.mockImplementationOnce(
      async ({
        recordPhase,
      }: {
        recordPhase?: (input: {
          label: string;
          startedAtMs: number;
          endedAtMs: number;
          durationMs: number;
          outcome: 'ok' | 'error';
        }) => Promise<void>;
      }) => {
        await recordPhase?.({
          label: 'installMise',
          startedAtMs: 1000,
          endedAtMs: 1500,
          durationMs: 500,
          outcome: 'ok',
        });
        return { preparedWorkspace: { workspacePath: '/ws' } };
      },
    );

    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn: vi.fn().mockResolvedValue({
        taskRun: {
          id: 42,
          taskId: 'task-42',
          payloadKind: TaskPayloadKind.StandardTask,
          harness: 'opencode-server',
          payload: { repo: 'owner/repo' },
        },
        envVars: {},
        gitAuthor: { name: 'Chris', email: 'chris@example.com' },
      }),
      workspaceConfigFn: vi.fn().mockResolvedValue({ env: {} }),
      runFn: vi.fn().mockResolvedValue({ status: RunStatus.Idle }),
    });

    expect(sdkTaskRunsRecordEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 42,
        source: 'worker_runtime',
        eventType: 'phase',
        message: 'installMise',
        details: expect.objectContaining({
          phase: 'installMise',
          durationMs: 500,
          outcome: 'ok',
          setupMode: 'full',
        }),
      }),
    );
  });

  it('records a worker runtime event when all-repositories setup continues after skipping repositories', async () => {
    setupMock.mockResolvedValueOnce({
      preparedWorkspace: {
        workspacePath: '/tmp/workspace',
        usesSharedWorkspaceRoot: true,
        repositoryPreparationOutcome: {
          mode: 'continued',
          workspaceType: 'all_repositories',
          totalRepositories: 3,
          preparedRepositoryCount: 2,
          repositories: [
            {
              repository: 'acme/docs',
              reason: 'Repository not found: acme/docs',
              diagnostics: 'git clone https://github.com/acme/docs.git',
            },
          ],
        },
      },
    });

    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn: vi.fn().mockResolvedValue({
        taskRun: {
          id: 42,
          taskId: 'task-42',
          payloadKind: TaskPayloadKind.StandardTask,
          harness: 'opencode-server',
          payload: { repo: 'owner/repo' },
        },
        envVars: {},
        gitAuthor: { name: 'Chris', email: 'chris@example.com' },
      }),
      workspaceConfigFn: vi.fn().mockResolvedValue({ env: {} }),
      runFn: vi.fn().mockResolvedValue({ status: RunStatus.Idle }),
    });

    expect(sdkTaskRunsRecordEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 42,
        source: 'worker_runtime',
        eventType: 'failed',
        message: expect.stringContaining(
          'Skipped 1 repository during all_repositories workspace setup and continued with 2 prepared repositories',
        ),
        details: expect.objectContaining({
          reason: 'workspace_repository_prepare_failed',
          failureMode: 'continued',
          workspaceType: 'all_repositories',
          payloadKind: TaskPayloadKind.StandardTask,
          totalRepositories: 3,
          preparedRepositoryCount: 2,
          failedRepositoryCount: 1,
          failedRepositories: [
            {
              repository: 'acme/docs',
              reason: 'Repository not found: acme/docs',
              diagnostics: 'git clone https://github.com/acme/docs.git',
            },
          ],
        }),
      }),
    );
  });

  it('records a worker runtime event when repository_set setup continues after skipping repositories', async () => {
    setupMock.mockResolvedValueOnce({
      preparedWorkspace: {
        workspacePath: '/tmp/workspace',
        usesSharedWorkspaceRoot: true,
        repositoryPreparationOutcome: {
          mode: 'continued',
          workspaceType: 'repository_set',
          totalRepositories: 2,
          preparedRepositoryCount: 1,
          repositories: [
            {
              repository: 'acme/docs',
              reason: 'Repository not found: acme/docs',
              diagnostics: 'git clone https://github.com/acme/docs.git',
            },
          ],
        },
      },
    });

    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn: vi.fn().mockResolvedValue({
        taskRun: {
          id: 42,
          taskId: 'task-42',
          payloadKind: TaskPayloadKind.StandardTask,
          harness: 'opencode-server',
          payload: { repo: 'owner/repo' },
        },
        envVars: {},
        gitAuthor: { name: 'Chris', email: 'chris@example.com' },
      }),
      workspaceConfigFn: vi.fn().mockResolvedValue({ env: {} }),
      runFn: vi.fn().mockResolvedValue({ status: RunStatus.Idle }),
    });

    expect(sdkTaskRunsRecordEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 42,
        source: 'worker_runtime',
        eventType: 'failed',
        message: expect.stringContaining(
          'Skipped 1 repository during repository_set workspace setup and continued with 1 prepared repository',
        ),
        details: expect.objectContaining({
          reason: 'workspace_repository_prepare_failed',
          failureMode: 'continued',
          workspaceType: 'repository_set',
          payloadKind: TaskPayloadKind.StandardTask,
          totalRepositories: 2,
          preparedRepositoryCount: 1,
          failedRepositoryCount: 1,
          failedRepositories: [
            {
              repository: 'acme/docs',
              reason: 'Repository not found: acme/docs',
              diagnostics: 'git clone https://github.com/acme/docs.git',
            },
          ],
        }),
      }),
    );
  });

  it('passes resolved worker runtime metadata into the fetch step', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      taskRun: {
        id: 42,
        taskId: 'task-42',
        payloadKind: TaskPayloadKind.StandardTask,
        harness: 'opencode-server',
        payload: {
          repo: 'owner/repo',
        },
      },
      envVars: {},
      gitAuthor: {
        name: 'Chris',
        email: 'chris@example.com',
      },
    });

    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn,
      workspaceConfigFn: vi.fn().mockResolvedValue({ env: {} }),
      runFn: vi.fn().mockResolvedValue({ status: RunStatus.Idle }),
    });

    expect(fetchFn).toHaveBeenCalledWith(42, {
      workerReleaseTag: 'worker-v1.2.3',
      workerVersion: '1.2.3',
      workerCommit: 'abc123',
    });
  });

  it('preserves operator-provided model provider env vars', async () => {
    const runFn = vi.fn().mockResolvedValue({
      status: RunStatus.Idle,
    });

    const fetchFn = vi.fn().mockResolvedValue({
      taskRun: {
        id: 42,
        taskId: 'task-42',
        payloadKind: TaskPayloadKind.StandardTask,
        harness: 'opencode-server',
        payload: {
          repo: 'owner/repo',
        },
      },
      envVars: {
        FOO: 'bar',
        OPENAI_API_KEY: 'sk-original-user-key',
        OPENAI_BASE_URL: 'https://api.openai.com/v1',
      },
      gitAuthor: {
        name: 'Chris',
        email: 'chris@example.com',
      },
    });

    const workspaceConfigFn = vi.fn().mockResolvedValue({
      env: {},
    });

    const result = await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn,
      workspaceConfigFn,
      runFn,
    });

    expect(result).toBe(true);

    const setupArgs = setupMock.mock.calls[0]?.[0];
    expect(setupArgs.workspace.userEnvVars).toEqual({
      FOO: 'bar',
      OPENAI_API_KEY: 'sk-original-user-key',
      OPENAI_BASE_URL: 'https://api.openai.com/v1',
    });
    expect(setupArgs.workspace.envVars).toMatchObject({
      FOO: 'bar',
      OPENAI_API_KEY: 'sk-original-user-key',
      OPENAI_BASE_URL: 'https://api.openai.com/v1',
    });
  });

  it('starts the worker heartbeat before setup begins', async () => {
    const sequence: string[] = [];
    createWorkerHeartbeatIntervalMock.mockImplementationOnce(() => {
      sequence.push('heartbeat');
      return { __interval: true } as never;
    });
    createComputeProviderUsageIntervalMock.mockImplementationOnce(() => {
      sequence.push('compute-usage');
      return {
        stop: vi.fn(),
        flush: vi.fn().mockResolvedValue(undefined),
      } as never;
    });
    setupMock.mockImplementationOnce(async () => {
      sequence.push('setup');
      return {
        preparedWorkspace: {
          workspacePath: '/tmp/workspace',
          usesSharedWorkspaceRoot: false,
        },
      };
    });

    const runFn = vi.fn().mockResolvedValue({
      status: RunStatus.Idle,
    });

    const fetchFn = vi.fn().mockResolvedValue({
      taskRun: {
        id: 42,
        taskId: 'task-42',
        payloadKind: TaskPayloadKind.StandardTask,
        harness: 'opencode-server',
        payload: {
          repo: 'owner/repo',
        },
      },
      envVars: {
        FOO: 'bar',
      },
      gitAuthor: {
        name: 'Chris',
        email: 'chris@example.com',
      },
    });

    const workspaceConfigFn = vi.fn().mockResolvedValue({
      env: {},
    });

    await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn,
      workspaceConfigFn,
      runFn,
    });

    expect(sequence).toEqual(['heartbeat', 'compute-usage', 'setup']);
  });

  it('suppresses non-fatal finalization errors after external snapshot handoff has been claimed', async () => {
    const runFn = vi.fn().mockResolvedValue({
      status: RunStatus.Completed,
    });
    finalizeJobMock.mockRejectedValueOnce(new Error('fetch failed'));
    findFirstByIdMock.mockResolvedValue({
      id: 42,
      status: RunStatus.Idle,
      sleepRequestedAt: new Date('2026-04-10T10:53:57.130Z'),
      snapshotRequestedAt: new Date('2026-04-10T10:53:57.130Z'),
      snapshotCreatedAt: null,
      snapshotFailedAt: null,
    });

    const fetchFn = vi.fn().mockResolvedValue({
      taskRun: {
        id: 42,
        taskId: 'task-42',
        payloadKind: TaskPayloadKind.SlackAppMention,
        harness: 'opencode-server',
        payload: {
          repo: 'owner/repo',
        },
      },
      envVars: {
        FOO: 'bar',
      },
      gitAuthor: {
        name: 'Chris',
        email: 'chris@example.com',
      },
    });

    const workspaceConfigFn = vi.fn().mockResolvedValue({
      env: {},
    });

    const result = await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn,
      workspaceConfigFn,
      runFn,
    });

    expect(result).toBe(true);
    expect(findFirstByIdMock).toHaveBeenCalledWith(42);
    expect(handleTaskRunErrorMock).not.toHaveBeenCalled();
    expect(captureWorkerExceptionMock).toHaveBeenCalledWith(expect.any(Error), {
      runId: 42,
      stage: 'executeTaskRun.suppressedFinalizeError',
      latestStatus: RunStatus.Idle,
      snapshotRequestedAt: '2026-04-10T10:53:57.130Z',
      snapshotCreatedAt: null,
      snapshotFailedAt: null,
    });
  });

  it('still reports finalization errors when no durable post-run state exists yet', async () => {
    const runFn = vi.fn().mockResolvedValue({
      status: RunStatus.Completed,
    });
    finalizeJobMock.mockRejectedValueOnce(new Error('fetch failed'));
    findFirstByIdMock.mockResolvedValue({
      id: 42,
      status: RunStatus.Idle,
      sleepRequestedAt: null,
      snapshotRequestedAt: null,
      snapshotCreatedAt: null,
      snapshotFailedAt: null,
    });

    const fetchFn = vi.fn().mockResolvedValue({
      taskRun: {
        id: 42,
        taskId: 'task-42',
        payloadKind: TaskPayloadKind.StandardTask,
        harness: 'opencode-server',
        payload: {
          repo: 'owner/repo',
        },
      },
      envVars: {
        FOO: 'bar',
      },
      gitAuthor: {
        name: 'Chris',
        email: 'chris@example.com',
      },
    });

    const workspaceConfigFn = vi.fn().mockResolvedValue({
      env: {},
    });

    const result = await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn,
      workspaceConfigFn,
      runFn,
    });

    expect(result).toBe(false);
    expect(handleTaskRunErrorMock).toHaveBeenCalledWith({
      error: expect.any(Error),
      taskRun: expect.objectContaining({ id: 42 }),
      logger: expect.any(Object),
      callbacks: {},
      context: {},
    });
  });

  it('records a structured worker runtime event before failing on fatal repository preparation errors', async () => {
    setupMock.mockRejectedValueOnce(
      new WorkspaceRepositoryPreparationError({
        mode: 'fatal',
        workspaceType: 'repository_set',
        totalRepositories: 2,
        preparedRepositoryCount: 1,
        repositories: [
          {
            repository: 'acme/docs',
            reason: 'Repository not found: acme/docs',
            diagnostics: 'stderr -> fatal: repository not found',
          },
        ],
      }),
    );

    const result = await executeTaskRun({
      runId: 42,
      setupMode: 'full',
      fetchFn: vi.fn().mockResolvedValue({
        taskRun: {
          id: 42,
          taskId: 'task-42',
          payloadKind: TaskPayloadKind.StandardTask,
          harness: 'opencode-server',
          payload: { repo: 'owner/repo' },
        },
        envVars: {},
        gitAuthor: { name: 'Chris', email: 'chris@example.com' },
      }),
      workspaceConfigFn: vi.fn().mockResolvedValue({ env: {} }),
      runFn: vi.fn().mockResolvedValue({ status: RunStatus.Idle }),
    });

    expect(result).toBe(false);
    expect(sdkTaskRunsRecordEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 42,
        source: 'worker_runtime',
        eventType: 'failed',
        message: expect.stringContaining(
          'Workspace setup failed while preparing repositories for the repository_set workspace after 1 successful repository',
        ),
        details: expect.objectContaining({
          reason: 'workspace_repository_prepare_failed',
          failureMode: 'fatal',
          workspaceType: 'repository_set',
          payloadKind: TaskPayloadKind.StandardTask,
          totalRepositories: 2,
          preparedRepositoryCount: 1,
          failedRepositoryCount: 1,
          failedRepositories: [
            {
              repository: 'acme/docs',
              reason: 'Repository not found: acme/docs',
              diagnostics: 'stderr -> fatal: repository not found',
            },
          ],
        }),
      }),
    );
    expect(handleTaskRunErrorMock).toHaveBeenCalledWith({
      error: expect.any(WorkspaceRepositoryPreparationError),
      taskRun: expect.objectContaining({ id: 42 }),
      logger: undefined,
      callbacks: {},
      context: {},
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });
});
