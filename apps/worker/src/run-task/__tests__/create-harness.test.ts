import { PassThrough } from 'node:stream';
import EventEmitter from 'node:events';

const {
  taskRunsStampMilestoneMock,
  getHarnessModelOverrideMock,
  resolveBuiltInMcpServersMock,
  subscribeHarnessCallbacksMock,
  startOpenCodeServerHarnessMock,
} = vi.hoisted(() => ({
  taskRunsStampMilestoneMock: vi.fn().mockResolvedValue(undefined),
  getHarnessModelOverrideMock: vi.fn(),
  resolveBuiltInMcpServersMock: vi.fn(() => []),
  subscribeHarnessCallbacksMock: vi.fn(() =>
    Object.assign(
      vi.fn(async () => {}),
      {
        flushPendingCompletionEvents: vi.fn(async () => {}),
      },
    ),
  ),
  startOpenCodeServerHarnessMock: vi.fn(),
}));

vi.mock('@roomote/types', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@roomote/types')>();

  getHarnessModelOverrideMock.mockImplementation(
    actual.getHarnessModelOverride,
  );

  return {
    ...actual,
    getHarnessModelOverride: getHarnessModelOverrideMock,
  };
});

vi.mock('@roomote/sdk/client', () => ({
  sdk: {
    taskRuns: {
      stampMilestone: taskRunsStampMilestoneMock,
    },
  },
}));

vi.mock('../../sandbox-server', () => ({
  startOpenCodeServerHarness: startOpenCodeServerHarnessMock,
}));

vi.mock('../../commands/setup/setup-mcps', () => ({
  resolveBuiltInMcpServers: resolveBuiltInMcpServersMock,
}));

vi.mock('../subscribe-harness-callbacks', () => ({
  subscribeHarnessCallbacks: subscribeHarnessCallbacksMock,
}));

import { createHarness } from '../create-harness';

function createPendingSubprocess(stdout = new PassThrough()) {
  return Object.assign(new Promise<never>(() => undefined), {
    stdout,
    kill: vi.fn(),
  });
}

function createLogger() {
  return {
    runId: 1,
    filePath: '/tmp/test.log',
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    log: vi.fn(),
  };
}

function createConnectedHarness() {
  return new (class extends EventEmitter {
    subscribe() {
      return () => {};
    }
    subscribeRuntimeOutput() {
      return () => {};
    }
    subscribeRuntimePersistedEnvelope() {
      return () => {};
    }
    subscribeRuntimeTurnCompleted() {
      return () => {};
    }
    subscribeTaskMessageEnvelope() {
      return () => {};
    }
    subscribeTurnCompleted() {
      return () => {};
    }
    get supportsNativeTurnSteering() {
      return false;
    }
    getPendingUserInputRequests() {
      return [];
    }
    getQueuedMessages() {
      return [];
    }
    getQueuedMessageSnapshots() {
      return [];
    }
    get isConnected() {
      return true;
    }
    sendCommand() {
      return true;
    }
    dispose() {}
  })();
}

describe('createHarness', () => {
  beforeEach(() => {
    taskRunsStampMilestoneMock.mockReset();
    taskRunsStampMilestoneMock.mockResolvedValue(undefined);
    getHarnessModelOverrideMock.mockClear();
    resolveBuiltInMcpServersMock.mockReset();
    resolveBuiltInMcpServersMock.mockReturnValue([]);
    subscribeHarnessCallbacksMock.mockClear();
    startOpenCodeServerHarnessMock.mockReset();
  });

  it('strips source-control tokens from the long-lived harness env while keeping BASH_ENV', async () => {
    const subprocess = createPendingSubprocess();

    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess,
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        GH_TOKEN: 'ghs_stale',
        GITLAB_TOKEN: 'glpat_stale',
        GITEA_TOKEN: 'gitea_stale',
        ADO_TOKEN: 'ado_stale',
        BASH_ENV: '/home/testuser/.roomote/env.sh',
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: 'session-1',
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: { id: 1, taskId: 'task-1' } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeEnv: {
          BASH_ENV: '/home/testuser/.roomote/env.sh',
          OPENAI_API_KEY: 'sk-test-openai',
        },
      }),
    );
  });

  it('projects current WorkerEnv guards and deployment ignore paths on every restart', async () => {
    const { WorkerEnv } = await import('../../env');
    const workerEnv = new WorkerEnv({
      systemBase: {},
      workerConfig: {
        authToken: 'test-token',
        trpcUrl: 'http://localhost',
        roomoteAppUrl: 'http://localhost',
      },
    });
    workerEnv.setRuntimeEnv({ MISE_IGNORED_CONFIG_PATHS: '/deployment/old' });
    workerEnv.toolConfigGuard.addRepositories('/workspace', ['acme/api']);
    startOpenCodeServerHarnessMock.mockImplementation(async () => ({
      harness: createConnectedHarness(),
      subprocess: createPendingSubprocess(),
    }));
    const runtimeEnv = workerEnv.buildUserFacingEnv();
    const result = await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/workspace',
      runtimeEnv,
      workerEnv,
      harnessSessionId: undefined,
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: { id: 1, taskId: 'task-1' } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });
    expect(
      startOpenCodeServerHarnessMock.mock.calls[0]?.[0].runtimeEnv,
    ).toMatchObject({
      MISE_IGNORED_CONFIG_PATHS: '/deployment/old:/workspace/acme/api',
      MISE_AUTO_INSTALL: 'false',
    });
    workerEnv.toolConfigGuard.addRepositories('/workspace', ['acme/web']);
    workerEnv.setRuntimeEnv({});
    await result.harness.requestReconnect?.({
      reason: 'configuration updated',
    });
    expect(
      startOpenCodeServerHarnessMock.mock.calls[1]?.[0].runtimeEnv,
    ).toMatchObject({
      MISE_IGNORED_CONFIG_PATHS: '/workspace/acme/api:/workspace/acme/web',
      MISE_AUTO_INSTALL: 'false',
    });
    expect(runtimeEnv.MISE_IGNORED_CONFIG_PATHS).toBe(
      '/deployment/old:/workspace/acme/api',
    );
  });

  it('passes the reconnectable session id through to the OpenCode harness', async () => {
    const subprocess = createPendingSubprocess();

    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess,
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: 'thread-resume-123',
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: { id: 1, taskId: 'task-1' } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        initialSessionId: 'thread-resume-123',
      }),
    );
  });

  it('passes an OpenCode model override to the OpenCode harness', async () => {
    const subprocess = createPendingSubprocess();

    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess,
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: undefined,
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: {
        id: 4,
        taskId: 'task-4',
        payload: {
          harnessModelOverrides: {
            'opencode-server': 'provider-id/model-id',
          },
          reasoningEffort: 'high',
        },
      } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        modelOverride: 'provider-id/model-id',
        reasoningEffortOverride: 'high',
      }),
    );
    expect(getHarnessModelOverrideMock).toHaveBeenCalledTimes(1);
  });

  it('builds subagent fallbacks against the effective coding model when roles inherit it', async () => {
    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess: createPendingSubprocess(),
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        R_MODEL: 'openai/gpt-coding',
        R_VISION_MODEL_FALLBACK: 'anthropic/vision-fallback',
        R_VISION_MODEL_FALLBACK_REASONING_EFFORT: 'low',
        R_EXPLORE_MODEL: 'openai/explore',
        R_EXPLORE_MODEL_FALLBACK: 'anthropic/explore-fallback',
        R_PLANNING_MODEL_FALLBACK: 'openai/gpt-coding',
      },
      harnessSessionId: undefined,
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: { id: 6, taskId: 'task-6', payload: {} } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    const startOptions = startOpenCodeServerHarnessMock.mock.calls[0]?.[0] as {
      agentFallbacks?: Record<string, unknown>;
    };
    expect(startOptions.agentFallbacks).toEqual({
      visual: {
        role: 'vision',
        activeModelId: 'openai/gpt-coding',
        fallbackModel: 'anthropic/vision-fallback',
        fallbackReasoningEffort: 'low',
      },
      judge: {
        role: 'vision',
        activeModelId: 'openai/gpt-coding',
        fallbackModel: 'anthropic/vision-fallback',
        fallbackReasoningEffort: 'low',
      },
      explore: {
        role: 'explore',
        activeModelId: 'openai/explore',
        fallbackModel: 'anthropic/explore-fallback',
      },
    });
  });

  it('uses the per-task model override as the inherited subagent model', async () => {
    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess: createPendingSubprocess(),
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        R_MODEL: 'openai/gpt-coding',
        R_PLANNING_MODEL_FALLBACK: 'anthropic/advisor-fallback',
      },
      harnessSessionId: undefined,
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: {
        id: 7,
        taskId: 'task-7',
        payload: {
          harnessModelOverrides: {
            'opencode-server': 'provider-id/model-id',
          },
        },
      } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    const startOptions = startOpenCodeServerHarnessMock.mock.calls[0]?.[0] as {
      agentFallbacks?: Record<string, unknown>;
    };
    expect(startOptions.agentFallbacks).toEqual({
      advisor: {
        role: 'planning',
        activeModelId: 'provider-id/model-id',
        fallbackModel: 'anthropic/advisor-fallback',
      },
    });
  });

  it('overlays per-task model role overrides onto the spawn env and re-reads them on respawn', async () => {
    const firstHarness = createConnectedHarness();
    const secondHarness = createConnectedHarness();

    startOpenCodeServerHarnessMock
      .mockResolvedValueOnce({
        harness: firstHarness,
        subprocess: createPendingSubprocess(),
      })
      .mockResolvedValueOnce({
        harness: secondHarness,
        subprocess: createPendingSubprocess(),
      });

    const taskRun = {
      id: 7,
      taskId: 'task-7',
      payload: {
        modelRoleOverrides: {
          planning: {
            model: 'openrouter/test/planner',
            reasoningEffort: 'max',
          },
          explore: { reasoningEffort: 'low' },
        },
      },
    };

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: undefined,
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: taskRun as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeEnv: {
          OPENAI_API_KEY: 'sk-test-openai',
          R_PLANNING_MODEL: 'openrouter/test/planner',
          R_PLANNING_MODEL_REASONING_EFFORT: 'max',
          R_EXPLORE_MODEL_REASONING_EFFORT: 'low',
        },
      }),
    );

    // A live model-settings update mutates the shared payload and restarts
    // the harness; the respawn must pick up the current overrides.
    taskRun.payload.modelRoleOverrides = {
      planning: { model: 'openrouter/test/other-planner' },
    } as never;
    firstHarness.emit('disconnected');

    await vi.waitFor(() =>
      expect(startOpenCodeServerHarnessMock).toHaveBeenCalledTimes(2),
    );
    expect(startOpenCodeServerHarnessMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        runtimeEnv: {
          OPENAI_API_KEY: 'sk-test-openai',
          R_PLANNING_MODEL: 'openrouter/test/other-planner',
        },
      }),
    );
  });

  it('starts opencode-server with its model override and generated prompt inputs', async () => {
    const subprocess = createPendingSubprocess();

    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess,
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        GH_TOKEN: 'ghs_stale',
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: 'ses_resume',
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: {
        id: 6,
        taskId: 'task-6',
        payload: {
          harnessModelOverrides: {
            'opencode-server': 'provider-id/model-id',
          },
        },
      } as never,
      developerInstructionsContent: 'developer instructions',
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: '/tmp/workspace',
        runtimeEnv: {
          OPENAI_API_KEY: 'sk-test-openai',
        },
        initialSessionId: 'ses_resume',
        modelOverride: 'provider-id/model-id',
        developerInstructionsContent: 'developer instructions',
      }),
    );
    expect(getHarnessModelOverrideMock).toHaveBeenCalledWith(
      {
        'opencode-server': 'provider-id/model-id',
      },
      'opencode-server',
    );
  });

  it('passes the queued actor-scope hook through to the OpenCode harness', async () => {
    const subprocess = createPendingSubprocess();
    const beforeQueuedPrompt = vi.fn();

    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess,
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: undefined,
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: { id: 5, taskId: 'task-5' } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
      prepareQueuedPromptActorScope: beforeQueuedPrompt,
    });

    const startOptions = startOpenCodeServerHarnessMock.mock.calls[0]?.[0] as
      | {
          beforeQueuedPrompt?: (input: {
            userId?: string;
            clientMessageId?: string;
            kind: 'queuedPrompt' | 'userInputAnswer';
          }) => Promise<unknown>;
        }
      | undefined;

    expect(startOptions?.beforeQueuedPrompt).toBeTypeOf('function');
    await expect(
      startOptions?.beforeQueuedPrompt?.({
        userId: 'user-2',
        clientMessageId: 'slack:1710000000.456',
        kind: 'queuedPrompt',
      }),
    ).resolves.toBeUndefined();
    expect(beforeQueuedPrompt).toHaveBeenCalledWith('user-2', {
      kind: 'queuedPrompt',
      clientMessageId: 'slack:1710000000.456',
    });
  });

  it('stamps harnessStartedAt once the harness subprocess is alive', async () => {
    const subprocess = createPendingSubprocess();

    startOpenCodeServerHarnessMock.mockResolvedValue({
      harness: createConnectedHarness(),
      subprocess,
    });

    await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: 'session-1',
      cancelSignal: new AbortController().signal,
      integrations: {} as never,
      mcpTaskEnv: {},
      taskRun: { id: 77, taskId: 'task-77' } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(taskRunsStampMilestoneMock).toHaveBeenCalledWith({
      runId: 77,
      field: 'harnessStartedAt',
    });
  });

  it('starts OpenCode with the resolved MCP map and remounts with refreshed MCPs on reconnect', async () => {
    const initialHarness = createConnectedHarness();
    const reconnectedHarness = createConnectedHarness();
    const initialSubprocess = createPendingSubprocess(new PassThrough());
    const reconnectedSubprocess = createPendingSubprocess(new PassThrough());
    const integrations = {
      userMcpServers: {
        roomote: {
          url: 'https://actor-a.example/mcp',
        },
      },
    };

    startOpenCodeServerHarnessMock
      .mockResolvedValueOnce({
        harness: initialHarness,
        subprocess: initialSubprocess,
      })
      .mockResolvedValueOnce({
        harness: reconnectedHarness,
        subprocess: reconnectedSubprocess,
      });
    resolveBuiltInMcpServersMock.mockImplementation(((...args: unknown[]) => {
      const currentIntegrations = args[1] as typeof integrations;
      return currentIntegrations.userMcpServers ?? ({} as never);
    }) as never);

    const result = await createHarness({
      harnessType: 'opencode-server',
      workspacePath: '/tmp/workspace',
      runtimeEnv: {
        GH_TOKEN: 'ghs_stale',
        BASH_ENV: '/home/testuser/.roomote/env.sh',
        OPENAI_API_KEY: 'sk-test-openai',
      },
      harnessSessionId: undefined,
      cancelSignal: new AbortController().signal,
      integrations: integrations as never,
      mcpTaskEnv: {},
      taskRun: { id: 1, taskId: 'task-1' } as never,
      callbacks: {} as never,
      context: {} as never,
      logger: createLogger(),
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        workspacePath: '/tmp/workspace',
        runtimeEnv: {
          BASH_ENV: '/home/testuser/.roomote/env.sh',
          OPENAI_API_KEY: 'sk-test-openai',
        },
        cancelSignal: expect.any(AbortSignal),
        logger: expect.any(Object),
        mcpServers: {
          roomote: {
            url: 'https://actor-a.example/mcp',
          },
        },
        initialSessionId: undefined,
      }),
    );
    expect(getHarnessModelOverrideMock).not.toHaveBeenCalled();
    expect(result.harness.requestReconnect).toBeTypeOf('function');
    expect(taskRunsStampMilestoneMock).toHaveBeenCalledWith({
      runId: 1,
      field: 'harnessStartedAt',
    });
    expect(subscribeHarnessCallbacksMock).toHaveBeenCalledWith(
      expect.objectContaining({
        harness: result.harness,
        taskRun: { id: 1, taskId: 'task-1' },
      }),
    );
    expect(result.getSubprocess()).toBe(initialSubprocess);
    expect(result.flushPendingCompletionEvents).toBeTypeOf('function');

    integrations.userMcpServers = {
      roomote: {
        url: 'https://actor-b.example/mcp',
      },
    };

    await result.harness.requestReconnect?.({
      reason: 'actor-scoped MCP refresh for actor-b',
    });

    expect(startOpenCodeServerHarnessMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        workspacePath: '/tmp/workspace',
        runtimeEnv: {
          BASH_ENV: '/home/testuser/.roomote/env.sh',
          OPENAI_API_KEY: 'sk-test-openai',
        },
        cancelSignal: expect.any(AbortSignal),
        logger: expect.any(Object),
        mcpServers: {
          roomote: {
            url: 'https://actor-b.example/mcp',
          },
        },
        initialSessionId: undefined,
      }),
    );
    expect(result.getSubprocess()).toBe(reconnectedSubprocess);
  });
});
