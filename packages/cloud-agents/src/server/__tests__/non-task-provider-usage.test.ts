import * as fs from 'node:fs';
import { EventEmitter } from 'node:events';

import { z } from 'zod';
import { AGENT_SAFETY } from '@roomote/types';

const {
  createOpencodeClientMock,
  configProvidersMock,
  createServerMock,
  eventSubscribeMock,
  execFileMock,
  execFileSyncMock,
  mockResolveEffectiveModelRuntimeEnv,
  mockTaskRunFindFirst,
  recordLlmUsageMock,
  sessionAbortMock,
  spawnMock,
  sessionChildrenMock,
  sessionCreateMock,
  sessionMessagesMock,
  sessionPromptAsyncMock,
  sessionPromptMock,
} = vi.hoisted(() => ({
  createOpencodeClientMock: vi.fn(),
  configProvidersMock: vi.fn(),
  createServerMock: vi.fn(),
  eventSubscribeMock: vi.fn(),
  execFileMock: vi.fn(),
  execFileSyncMock: vi.fn(),
  mockResolveEffectiveModelRuntimeEnv: vi.fn(),
  mockTaskRunFindFirst: vi.fn(),
  recordLlmUsageMock: vi.fn(),
  sessionAbortMock: vi.fn(),
  spawnMock: vi.fn(),
  sessionChildrenMock: vi.fn(),
  sessionCreateMock: vi.fn(),
  sessionMessagesMock: vi.fn(),
  sessionPromptAsyncMock: vi.fn(),
  sessionPromptMock: vi.fn(),
}));

vi.mock('@opencode-ai/sdk/v2/client', () => ({
  createOpencodeClient: createOpencodeClientMock,
}));

vi.mock('@roomote/auth', () => ({
  createRunToken: vi.fn().mockResolvedValue('test-run-token'),
}));

vi.mock('node:child_process', () => ({
  execFile: execFileMock,
  execFileSync: execFileSyncMock,
  spawn: spawnMock,
}));

vi.mock('node:net', () => ({
  createServer: createServerMock,
}));

vi.mock('@roomote/db/server', () => ({
  and: (...args: unknown[]) => ({ type: 'and', args }),
  db: {
    query: {
      taskRuns: {
        findFirst: (...args: unknown[]) => mockTaskRunFindFirst(...args),
      },
    },
  },
  desc: (column: unknown) => ({ type: 'desc', column }),
  eq: (column: unknown, value: unknown) => ({ type: 'eq', column, value }),
  recordLlmUsage: recordLlmUsageMock,
  resolveEffectiveModelRuntimeEnv: mockResolveEffectiveModelRuntimeEnv,
  resolveSandboxModelRuntimeEnv: vi.fn().mockResolvedValue({}),
  stopTaskForAgentSafety: vi.fn().mockResolvedValue(undefined),
  taskRuns: { id: 'taskRuns.id', taskId: 'taskRuns.taskId' },
}));

import {
  createOpenCodeSdkFetch,
  resolveNonTaskHelperModel,
  resolveOpenCodeSmallModel,
} from '../non-task-provider-usage';

const DEFAULT_OPENCODE_CLI_VERSION = '1.18.30';

type SpawnedServer = EventEmitter & {
  stdout: EventEmitter;
  stderr: EventEmitter;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  kill: ReturnType<typeof vi.fn>;
};

const spawnedServers: SpawnedServer[] = [];

function createReservedPortServer(port: number) {
  const server = new EventEmitter() as EventEmitter & {
    address: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    listen: ReturnType<typeof vi.fn>;
  };
  server.address = vi.fn(() => ({
    address: '127.0.0.1',
    family: 'IPv4',
    port,
  }));
  server.close = vi.fn((callback?: (error?: Error) => void) => {
    callback?.();
    return server;
  });
  server.listen = vi.fn(
    (_port: number, _hostname: string, callback: () => void) => {
      queueMicrotask(callback);
      return server;
    },
  );

  return server;
}

function createSpawnedServer(): SpawnedServer {
  const proc = new EventEmitter() as SpawnedServer;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.exitCode = null;
  proc.signalCode = null;
  proc.kill = vi.fn((signal: NodeJS.Signals = 'SIGTERM') => {
    proc.signalCode = signal;
    proc.emit('exit', null, signal);
    return true;
  });
  spawnedServers.push(proc);
  queueMicrotask(() => {
    proc.stdout.emit('data', Buffer.from('opencode server booting\n'));
  });
  return proc;
}

function getOpenCodeCliVersionArg(dockerfile: string): string | undefined {
  return /^ARG OPENCODE_CLI_VERSION=(\S+)$/mu.exec(dockerfile)?.[1];
}

describe('resolveOpenCodeSmallModel', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = originalEnv;
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({});
    mockTaskRunFindFirst.mockResolvedValue({ id: 42, actingUserId: null });
    recordLlmUsageMock.mockResolvedValue({ recorded: true });
    spawnedServers.length = 0;
    let nextServerPort = 4100;
    createServerMock.mockImplementation(() =>
      createReservedPortServer(nextServerPort++),
    );
    spawnMock.mockImplementation(() => createSpawnedServer());
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
    createOpencodeClientMock.mockReturnValue({
      config: {
        providers: configProvidersMock,
      },
      event: {
        subscribe: eventSubscribeMock,
      },
      session: {
        abort: sessionAbortMock,
        children: sessionChildrenMock,
        create: sessionCreateMock,
        messages: sessionMessagesMock,
        promptAsync: sessionPromptAsyncMock,
        prompt: sessionPromptMock,
      },
    });
    sessionAbortMock.mockResolvedValue({ data: true, error: undefined });
    // Every prompt watches the event stream; by default it carries nothing.
    eventSubscribeMock.mockImplementation(async () => ({
      stream: (async function* () {})(),
    }));
    sessionCreateMock.mockResolvedValue({
      data: { id: 'session-1' },
      error: undefined,
    });
    sessionChildrenMock.mockResolvedValue({ data: [], error: undefined });
    sessionMessagesMock.mockResolvedValue({ data: [], error: undefined });
    sessionPromptAsyncMock.mockResolvedValue({
      data: undefined,
      error: undefined,
    });
    configProvidersMock.mockResolvedValue({
      data: { providers: [], default: {} },
      error: undefined,
    });
  });

  afterEach(() => {
    for (const server of spawnedServers) {
      if (server.exitCode === null && server.signalCode === null) {
        server.exitCode = 0;
        server.emit('exit', 0, null);
      }
    }
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  it('uses the deployment small model when configured', () => {
    process.env = {
      ...originalEnv,
      R_MODEL: 'openrouter/anthropic/claude-sonnet-4',
      R_SMALL_MODEL: 'openrouter/openai/gpt-4.1-mini',
    };

    expect(resolveOpenCodeSmallModel()).toBe('openrouter/openai/gpt-4.1-mini');
  });

  it('stops identical empty child searches, cancels the tree, persists the task stop, and does not retry', async () => {
    const { stopTaskForAgentSafety } = await import('@roomote/db/server');
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
      OPENCODE_CONFIG_CONTENT: '',
    });
    sessionPromptMock.mockImplementation(() => new Promise(() => {}));
    eventSubscribeMock.mockImplementation(async () => ({
      stream: (async function* () {
        yield {
          type: 'session.created',
          properties: {
            sessionID: 'child',
            info: { id: 'child', parentID: 'session-1' },
          },
        };
        yield {
          type: 'session.created',
          properties: {
            sessionID: 'grandchild',
            info: { id: 'grandchild', parentID: 'child' },
          },
        };
        for (let index = 0; index < 1_000; index++) {
          yield {
            type: 'message.part.updated',
            properties: {
              part: {
                type: 'tool',
                id: `part-${index}`,
                callID: `call-${index}`,
                sessionID: 'child',
                messageID: 'message',
                tool: 'grep',
                state: {
                  status: 'completed',
                  input: { pattern: 'missing' },
                  output: '',
                },
              },
            },
          };
        }
      })(),
    }));
    const { generateTrackedNonTaskText } =
      await import('../non-task-provider-usage');
    await expect(
      generateTrackedNonTaskText({
        surface: 'test',
        taskId: 'task-1',
        prompt: 'Do work',
      }),
    ).rejects.toThrow('Roomote stopped this task at a safety limit');
    expect(stopTaskForAgentSafety).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        taskId: 'task-1',
        reason: 'identical_tool_loop',
        details: expect.objectContaining({
          sessionId: 'child',
          completedTools: 5,
        }),
      }),
    );
    expect(
      new Set(sessionAbortMock.mock.calls.map(([input]) => input.sessionID)),
    ).toEqual(new Set(['session-1', 'child', 'grandchild']));
    expect(sessionPromptMock).toHaveBeenCalledTimes(1);
    const config = JSON.parse(
      spawnMock.mock.calls.at(-1)?.[2]?.env.OPENCODE_CONFIG_CONTENT,
    );
    expect(config.provider.openrouter.options.apiKey).toBe('test-run-token');
    expect(config.provider.openrouter.options.baseURL).toContain(
      '/api/inference/openrouter',
    );
  });

  it('falls back to the deployment task model', () => {
    process.env = {
      ...originalEnv,
      R_MODEL: 'openrouter/anthropic/claude-sonnet-4',
    };
    delete process.env.R_SMALL_MODEL;

    expect(resolveOpenCodeSmallModel()).toBe(
      'openrouter/anthropic/claude-sonnet-4',
    );
  });

  it('resolves the configured helper model before the coding fallback', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/anthropic/claude-sonnet-4',
      R_SMALL_MODEL: 'openrouter/openai/gpt-5.6-luna',
    });

    await expect(resolveNonTaskHelperModel()).resolves.toEqual({
      model: 'openrouter/openai/gpt-5.6-luna',
      catalogModelId: 'openrouter/openai/gpt-5.6-luna',
    });
  });

  it('reuses a managed OpenCode SDK server for matching structured object calls', async () => {
    process.env = {
      ...originalEnv,
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
      R_SMALL_MODEL: 'openrouter/openai/gpt-5.4',
      OPENROUTER_API_KEY: 'test-key',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {
          structured: {
            workspaceValue: 'Full Stack',
            reasoning: 'Best fit',
            confidence: 0.92,
            needsExternalLookup: false,
            externalReference: null,
          },
        },
        parts: [],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskObject, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');
    const schema = z.object({
      workspaceValue: z.string(),
      reasoning: z.string(),
      confidence: z.number(),
      needsExternalLookup: z.boolean(),
      externalReference: z.string().nullable(),
    });

    const result = await generateTrackedNonTaskObject({
      surface: NON_TASK_INFERENCE_SURFACES.routerTaskRouting,
      schema,
      system: 'You route tasks.',
      prompt: 'Choose a workspace.',
    });
    const secondResult = await generateTrackedNonTaskObject({
      surface: NON_TASK_INFERENCE_SURFACES.routerTaskRouting,
      schema,
      system: 'You route tasks.',
      prompt: 'Choose a workspace.',
    });

    expect(result.object.workspaceValue).toBe('Full Stack');
    expect(secondResult.object.workspaceValue).toBe('Full Stack');
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock).toHaveBeenCalledWith(
      'opencode',
      ['serve', '--hostname=127.0.0.1', '--port=4100'],
      expect.any(Object),
    );
    expect(spawnedServers[0]?.kill).not.toHaveBeenCalled();
    expect(createOpencodeClientMock).toHaveBeenCalledTimes(2);
    expect(createOpencodeClientMock).toHaveBeenNthCalledWith(1, {
      baseUrl: 'http://127.0.0.1:4100',
      fetch: expect.any(Function),
    });
    expect(createOpencodeClientMock).toHaveBeenNthCalledWith(2, {
      baseUrl: 'http://127.0.0.1:4100',
      fetch: expect.any(Function),
    });
    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          providerID: 'openrouter',
          modelID: 'openai/gpt-5.4',
        },
      }),
      expect.any(Object),
    );
  });

  it('runs a held session with native tools and a session-ready binding', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4999',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    let markSubagentReady!: () => void;
    const subagentReady = new Promise<void>((resolve) => {
      markSubagentReady = resolve;
    });
    eventSubscribeMock.mockResolvedValue({
      stream: (async function* () {
        yield {
          type: 'message.updated' as const,
          properties: {
            info: {
              id: 'assistant-message-1',
              sessionID: 'session-1',
              parentID: 'user-message-1',
              role: 'assistant' as const,
              time: { created: 150 },
            },
          },
        };
        yield {
          type: 'message.updated' as const,
          properties: {
            info: {
              id: 'assistant-message-1',
              sessionID: 'session-1',
              parentID: 'user-message-1',
              role: 'assistant' as const,
              time: { created: 150, completed: 175 },
            },
          },
        };
        yield {
          type: 'message.part.updated' as const,
          properties: {
            part: {
              id: 'task-part-1',
              messageID: 'assistant-message-1',
              sessionID: 'session-1',
              type: 'tool' as const,
              callID: 'task-call-1',
              tool: 'task',
              state: {
                status: 'running' as const,
                title: 'Check the implementation',
                input: {
                  description: 'Review the implementation',
                  prompt: 'Inspect the relevant code.',
                  subagent_type: 'general',
                },
                metadata: { sessionId: 'subagent-session-1' },
              },
            },
          },
        };
        yield {
          type: 'message.part.updated' as const,
          properties: {
            part: {
              id: 'ignored-child-task',
              messageID: 'child-message-1',
              sessionID: 'subagent-session-1',
              type: 'tool' as const,
              callID: 'child-task-call',
              tool: 'task',
              state: { status: 'running' as const, input: {} },
            },
          },
        };
        yield {
          type: 'message.part.updated' as const,
          properties: {
            part: {
              id: 'ignored-parent-tool',
              messageID: 'assistant-message-1',
              sessionID: 'session-1',
              type: 'tool' as const,
              callID: 'bash-call-1',
              tool: 'bash',
              state: { status: 'completed' as const, input: {} },
            },
          },
        };
        yield {
          type: 'message.part.updated' as const,
          properties: {
            part: {
              id: 'task-part-1',
              messageID: 'assistant-message-1',
              sessionID: 'session-1',
              type: 'tool' as const,
              callID: 'task-call-1',
              tool: 'task',
              state: {
                status: 'completed' as const,
                title: 'Check the implementation',
                input: {
                  description: 'Review the implementation',
                  prompt: 'Inspect the relevant code.',
                  subagent_type: 'general',
                },
                output: 'Implementation looks correct.',
                metadata: { sessionId: 'subagent-session-1' },
              },
            },
          },
        };
        yield {
          type: 'message.part.updated' as const,
          properties: {
            part: {
              id: 'text-part-1',
              messageID: 'assistant-message-1',
              sessionID: 'session-1',
              type: 'text' as const,
              text: 'Look ',
              time: { start: 160 },
            },
            delta: 'Look ',
          },
        };
        yield {
          type: 'message.part.delta',
          properties: {
            sessionID: 'session-1',
            messageID: 'assistant-message-1',
            partID: 'text-part-1',
            field: 'text',
            delta: 'here ',
          },
        };
        // A reasoning part streams deltas under the same field name; it was
        // never announced as a text part, so it is not reply text.
        yield {
          type: 'message.part.delta',
          properties: {
            sessionID: 'session-1',
            messageID: 'assistant-message-1',
            partID: 'reasoning-part-1',
            field: 'text',
            delta: '**Thinking about the request**',
          },
        };
        // The user prompt's own text part is not assistant reply text.
        yield {
          type: 'message.part.updated' as const,
          properties: {
            part: {
              id: 'user-text-part-1',
              messageID: 'user-message-1',
              sessionID: 'session-1',
              type: 'text' as const,
              text: '[USER] Use the native tools.',
              time: { start: 100, end: 100 },
            },
          },
        };
        // Other sessions and non-text fields are not assistant reply text.
        yield {
          type: 'message.part.delta',
          properties: {
            sessionID: 'subagent-session-1',
            messageID: 'other',
            partID: 'other',
            field: 'text',
            delta: 'ignored',
          },
        };
        yield {
          type: 'message.part.updated' as const,
          properties: {
            part: {
              id: 'text-part-1',
              messageID: 'assistant-message-1',
              sessionID: 'session-1',
              type: 'text' as const,
              text: 'Look here ',
              time: { start: 160, end: 170 },
            },
          },
        };
        yield {
          type: 'session.created',
          properties: {
            sessionID: 'subagent-session-1',
            info: {
              id: 'subagent-session-1',
              parentID: 'session-1',
            },
          },
        };
      })(),
    });
    sessionPromptMock.mockImplementation(async () => {
      await subagentReady;
      return {
        data: {
          info: {
            id: 'message-1',
            sessionID: 'session-1',
            time: { created: 100, completed: 200 },
          },
          parts: [{ type: 'text', text: 'native tool turn complete' }],
        },
        error: undefined,
      };
    });
    const {
      FAST_AGENT_SESSION_PERMISSIONS,
      generateTrackedNonTaskTextInOpenCodeSession,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');
    const onSessionReady = vi.fn();
    const onModelResolved = vi.fn();
    const onPromptStarted = vi.fn();
    const onMessageCompleted = vi.fn();
    const onAssistantMessageStarted = vi.fn();
    const onAssistantMessageCompleted = vi.fn();
    const onSubagentSessionReady = vi.fn(() => markSubagentReady());
    const onParentTaskPartUpdated = vi.fn();
    const onAssistantTextUpdated = vi.fn();
    const session: { id?: string } = {};

    expect(FAST_AGENT_SESSION_PERMISSIONS).toEqual(
      expect.arrayContaining([
        { permission: 'task', pattern: '*', action: 'allow' },
        { permission: 'webfetch', pattern: '*', action: 'deny' },
      ]),
    );

    await expect(
      generateTrackedNonTaskTextInOpenCodeSession(
        {
          surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
          prompt: 'Use the native tools.',
          modelRole: 'primary',
        },
        session,
        {
          directory: '/tmp/roomote-fast-native-test',
          env: {
            ROOMOTE_FAST_TOOL_BRIDGE_URL: 'http://127.0.0.1:4321/tool',
            ROOMOTE_FAST_TOOL_BRIDGE_TOKEN: 'bridge-token',
          },
          tools: {
            '*': false,
            send_chat_reply: true,
          },
          onModelResolved,
          onAssistantMessageStarted,
          onAssistantMessageCompleted,
          onMessageCompleted,
          onPromptStarted,
          onSessionReady,
          onSubagentSessionReady,
          onParentTaskPartUpdated,
          onAssistantTextUpdated,
          permission: FAST_AGENT_SESSION_PERMISSIONS,
          promptOnlySubagents: true,
        },
      ),
    ).resolves.toBe('native tool turn complete');

    // Boundary whitespace is preserved verbatim: deltas are appended to
    // the previous text without any trimming.
    expect(onAssistantTextUpdated.mock.calls.map(([text]) => text)).toEqual([
      {
        messageId: 'assistant-message-1',
        partId: 'text-part-1',
        text: 'Look ',
        delta: 'Look ',
        completed: false,
      },
      {
        messageId: 'assistant-message-1',
        partId: 'text-part-1',
        delta: 'here ',
        completed: false,
      },
      {
        messageId: 'assistant-message-1',
        partId: 'text-part-1',
        text: 'Look here ',
        completed: true,
      },
    ]);

    expect(session.id).toBe('session-1');
    expect(onModelResolved).toHaveBeenCalledWith('openrouter/openai/gpt-5.4');
    expect(onMessageCompleted).toHaveBeenCalledWith({
      id: 'message-1',
      sessionId: 'session-1',
      createdAtMs: 100,
      completedAtMs: 200,
    });
    expect(onAssistantMessageStarted).toHaveBeenCalledWith({
      id: 'assistant-message-1',
      sessionId: 'session-1',
      parentId: 'user-message-1',
      createdAtMs: 150,
    });
    expect(onAssistantMessageCompleted).toHaveBeenCalledWith({
      id: 'assistant-message-1',
      sessionId: 'session-1',
      createdAtMs: 150,
      completedAtMs: 175,
    });
    expect(onPromptStarted).toHaveBeenCalledOnce();
    expect(onSessionReady).toHaveBeenCalledWith('session-1');
    expect(onSubagentSessionReady).toHaveBeenCalledWith('subagent-session-1');
    expect(onParentTaskPartUpdated).toHaveBeenCalledTimes(2);
    expect(onParentTaskPartUpdated).toHaveBeenNthCalledWith(1, {
      partId: 'task-part-1',
      messageId: 'assistant-message-1',
      sessionId: 'session-1',
      toolCallId: 'task-call-1',
      title: 'Check the implementation',
      status: 'in_progress',
      input: {
        description: 'Review the implementation',
        prompt: 'Inspect the relevant code.',
        subagent_type: 'general',
      },
      childSessionId: 'subagent-session-1',
      agentType: 'general',
    });
    expect(onParentTaskPartUpdated).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        partId: 'task-part-1',
        status: 'completed',
        output: 'Implementation looks correct.',
      }),
    );
    expect(onModelResolved.mock.invocationCallOrder[0]!).toBeLessThan(
      onPromptStarted.mock.invocationCallOrder[0]!,
    );
    expect(onSessionReady.mock.invocationCallOrder[0]!).toBeLessThan(
      onPromptStarted.mock.invocationCallOrder[0]!,
    );
    expect(onPromptStarted.mock.invocationCallOrder[0]!).toBeLessThan(
      sessionPromptMock.mock.invocationCallOrder[0]!,
    );
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock.mock.calls[0]?.[2]?.env).toMatchObject({
      ROOMOTE_FAST_TOOL_BRIDGE_URL: 'http://127.0.0.1:4321/tool',
      ROOMOTE_FAST_TOOL_BRIDGE_TOKEN: 'bridge-token',
    });
    expect(sessionCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        permission: FAST_AGENT_SESSION_PERMISSIONS,
      }),
      expect.any(Object),
    );
    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        directory: '/tmp/roomote-fast-native-test',
        sessionID: 'session-1',
        tools: {
          '*': false,
          send_chat_reply: true,
        },
      }),
      expect.any(Object),
    );
  });

  it('keeps relaying permission asks after the instance is disposed under the prompt', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4999',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    const ask = (id: string) => ({
      id,
      sessionID: 'session-1',
      permission: 'workspace_pay_invoice',
      tool: { messageID: `message-${id}`, callID: `call-${id}` },
    });
    // An ask raised while no stream was open is only in the pending list.
    const permissionListMock = vi.fn(async () => ({
      data: [ask('ask-in-gap')],
      error: undefined,
    }));
    createOpencodeClientMock.mockReturnValue({
      config: { providers: configProvidersMock },
      event: { subscribe: eventSubscribeMock },
      permission: { list: permissionListMock, reply: vi.fn() },
      session: {
        abort: sessionAbortMock,
        children: sessionChildrenMock,
        create: sessionCreateMock,
        messages: sessionMessagesMock,
        promptAsync: sessionPromptAsyncMock,
        prompt: sessionPromptMock,
      },
    });
    // A tool-configuration refresh disposes the instance just before the
    // prompt, and that disposal closes the stream the prompt just opened.
    eventSubscribeMock
      .mockResolvedValueOnce({
        stream: (async function* () {
          yield {
            type: 'server.instance.disposed' as const,
            properties: { directory: '/tmp/roomote-fast-native-test' },
          };
        })(),
      })
      .mockImplementationOnce(async (_query, { signal }) => ({
        stream: (async function* () {
          // The reopened stream repeats the listed ask and adds a new one.
          yield {
            type: 'permission.asked' as const,
            properties: ask('ask-in-gap'),
          };
          yield {
            type: 'permission.asked' as const,
            properties: ask('ask-live'),
          };
          await new Promise((resolve) =>
            signal.addEventListener('abort', resolve, { once: true }),
          );
        })(),
      }));
    let markAsksRelayed!: () => void;
    const asksRelayed = new Promise<void>((resolve) => {
      markAsksRelayed = resolve;
    });
    const relayedAskIds: string[] = [];
    const onPermissionAsked = vi.fn((request: { requestId: string }) => {
      relayedAskIds.push(request.requestId);
      if (relayedAskIds.length === 2) markAsksRelayed();
    });
    sessionPromptMock.mockImplementation(async () => {
      await asksRelayed;
      return {
        data: {
          info: {
            id: 'message-1',
            sessionID: 'session-1',
            time: { created: 100, completed: 200 },
          },
          parts: [{ type: 'text', text: 'paid after approval' }],
        },
        error: undefined,
      };
    });
    const {
      generateTrackedNonTaskTextInOpenCodeSession,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');
    const disposeInstanceBeforeSession = { completed: false };

    await expect(
      generateTrackedNonTaskTextInOpenCodeSession(
        {
          surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
          prompt: 'Pay the invoice.',
          modelRole: 'primary',
        },
        {},
        {
          directory: '/tmp/roomote-fast-native-test',
          tools: { '*': false, send_chat_reply: true },
          disposeInstanceBeforeSession,
          onPermissionAsked,
        },
      ),
    ).resolves.toBe('paid after approval');

    expect(disposeInstanceBeforeSession.completed).toBe(true);
    expect(eventSubscribeMock).toHaveBeenCalledTimes(2);
    expect(permissionListMock).toHaveBeenCalledWith(
      { directory: '/tmp/roomote-fast-native-test' },
      { signal: expect.any(AbortSignal) },
    );
    // Each ask reaches the approval bridge exactly once.
    expect(relayedAskIds).toEqual(['ask-in-gap', 'ask-live']);
    expect(onPermissionAsked).toHaveBeenCalledWith(
      {
        requestId: 'ask-live',
        sessionId: 'session-1',
        permission: 'workspace_pay_invoice',
        messageId: 'message-ask-live',
        callId: 'call-ask-live',
      },
      expect.anything(),
    );
  });

  it('reconnects MCP servers the instance reports as failed before prompting', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4999',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    const calls: string[] = [];
    let reconnectAttempted = false;
    const mcpStatusMock = vi.fn(async () => {
      calls.push('status');
      return {
        data: {
          gbrain: reconnectAttempted
            ? { status: 'connected' }
            : { status: 'failed', error: 'Request timed out' },
          github: { status: 'connected' },
          sentry: { status: 'failed', error: 'SSE error: Non-200 (409)' },
        },
        error: undefined,
      };
    });
    // OpenCode answers every connect with success, even when the attempt
    // leaves the server failed; only the status read tells them apart.
    const mcpConnectMock = vi.fn(async ({ name }: { name: string }) => {
      calls.push(`connect:${name}`);
      reconnectAttempted = true;
      return { data: true, error: undefined };
    });
    createOpencodeClientMock.mockReturnValue({
      config: { providers: configProvidersMock },
      event: { subscribe: eventSubscribeMock },
      mcp: { status: mcpStatusMock, connect: mcpConnectMock },
      session: {
        abort: sessionAbortMock,
        children: sessionChildrenMock,
        create: sessionCreateMock,
        messages: sessionMessagesMock,
        promptAsync: sessionPromptAsyncMock,
        prompt: sessionPromptMock,
      },
    });
    sessionPromptMock.mockImplementation(async () => {
      calls.push('prompt');
      return {
        data: {
          info: {
            id: 'message-1',
            sessionID: 'session-1',
            time: { created: 100, completed: 200 },
          },
          parts: [{ type: 'text', text: 'answered with tools' }],
        },
        error: undefined,
      };
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const {
      generateTrackedNonTaskTextInOpenCodeSession,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskTextInOpenCodeSession(
        {
          surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
          prompt: 'Who is on call?',
          modelRole: 'primary',
        },
        {},
        {
          directory: '/tmp/roomote-fast-native-test',
          tools: { '*': false, send_chat_reply: true },
          reconnectFailedMcpServers: true,
        },
      ),
    ).resolves.toBe('answered with tools');

    expect(mcpStatusMock).toHaveBeenCalledWith(
      { directory: '/tmp/roomote-fast-native-test' },
      { signal: expect.any(AbortSignal) },
    );
    // Only failed servers are retried, and the prompt waits for the retries.
    expect(calls).toHaveLength(5);
    expect(calls[0]).toBe('status');
    expect(calls.slice(1, 3)).toEqual(
      expect.arrayContaining(['connect:gbrain', 'connect:sentry']),
    );
    expect(calls[3]).toBe('status');
    expect(calls.at(-1)).toBe('prompt');
    expect(mcpConnectMock).toHaveBeenCalledWith(
      { name: 'gbrain', directory: '/tmp/roomote-fast-native-test' },
      { signal: expect.any(AbortSignal) },
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('reconnected=gbrain stillFailed=sentry'),
    );
  });

  it('still prompts when the MCP status check fails', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4999',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    const mcpConnectMock = vi.fn();
    createOpencodeClientMock.mockReturnValue({
      config: { providers: configProvidersMock },
      event: { subscribe: eventSubscribeMock },
      mcp: {
        status: vi.fn(async () => {
          throw new Error('socket hang up');
        }),
        connect: mcpConnectMock,
      },
      session: {
        abort: sessionAbortMock,
        children: sessionChildrenMock,
        create: sessionCreateMock,
        messages: sessionMessagesMock,
        promptAsync: sessionPromptAsyncMock,
        prompt: sessionPromptMock,
      },
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {
          id: 'message-1',
          sessionID: 'session-1',
          time: { created: 100, completed: 200 },
        },
        parts: [{ type: 'text', text: 'answered without tools' }],
      },
      error: undefined,
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const {
      generateTrackedNonTaskTextInOpenCodeSession,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskTextInOpenCodeSession(
        {
          surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
          prompt: 'Who is on call?',
          modelRole: 'primary',
        },
        {},
        {
          directory: '/tmp/roomote-fast-native-test',
          tools: { '*': false, send_chat_reply: true },
          reconnectFailedMcpServers: true,
        },
      ),
    ).resolves.toBe('answered without tools');
    expect(mcpConnectMock).not.toHaveBeenCalled();
  });

  it('retries the pending-ask lookup after a refresh and fails the prompt when it cannot be read', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4999',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    const ask = {
      id: 'ask-in-gap',
      sessionID: 'session-1',
      permission: 'workspace_pay_invoice',
    };
    const permissionListMock = vi.fn();
    createOpencodeClientMock.mockReturnValue({
      config: { providers: configProvidersMock },
      event: { subscribe: eventSubscribeMock },
      permission: { list: permissionListMock, reply: vi.fn() },
      session: {
        abort: sessionAbortMock,
        children: sessionChildrenMock,
        create: sessionCreateMock,
        messages: sessionMessagesMock,
        promptAsync: sessionPromptAsyncMock,
        prompt: sessionPromptMock,
      },
    });
    const disposedThenOpen = () => {
      eventSubscribeMock
        .mockResolvedValueOnce({
          stream: (async function* () {
            yield {
              type: 'server.instance.disposed' as const,
              properties: { directory: '/tmp/roomote-fast-native-test' },
            };
          })(),
        })
        .mockImplementationOnce(async (_query, { signal }) => ({
          // The reopened stream stays open and quiet until the prompt ends.
          stream: (async function* () {
            yield { type: 'server.connected' as const, properties: {} };
            await new Promise((resolve) =>
              signal.addEventListener('abort', resolve, { once: true }),
            );
          })(),
        }));
    };
    const {
      generateTrackedNonTaskTextInOpenCodeSession,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');
    const run = (onPermissionAsked: () => void) =>
      generateTrackedNonTaskTextInOpenCodeSession(
        {
          surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
          prompt: 'Pay the invoice.',
          modelRole: 'primary',
        },
        {},
        {
          directory: '/tmp/roomote-fast-native-test',
          tools: { '*': false, send_chat_reply: true },
          disposeInstanceBeforeSession: { completed: false },
          onPermissionAsked,
        },
      );

    // The new instance is still settling: one failed read, then the ask.
    disposedThenOpen();
    permissionListMock
      .mockResolvedValueOnce({ data: undefined, error: { name: 'Busy' } })
      .mockResolvedValueOnce({ data: [ask], error: undefined });
    let markRelayed!: () => void;
    const relayed = new Promise<void>((resolve) => {
      markRelayed = resolve;
    });
    const onPermissionAsked = vi.fn(() => markRelayed());
    sessionPromptMock.mockImplementation(async () => {
      await relayed;
      return {
        data: {
          info: {
            id: 'message-1',
            sessionID: 'session-1',
            time: { created: 100, completed: 200 },
          },
          parts: [{ type: 'text', text: 'paid after approval' }],
        },
        error: undefined,
      };
    });
    await expect(run(onPermissionAsked)).resolves.toBe('paid after approval');
    expect(permissionListMock).toHaveBeenCalledTimes(2);
    expect(onPermissionAsked).toHaveBeenCalledOnce();

    // The pending asks cannot be read at all: the prompt fails instead of
    // waiting on an ask nobody will answer.
    disposedThenOpen();
    permissionListMock.mockReset();
    permissionListMock.mockRejectedValue(new Error('instance unavailable'));
    sessionPromptMock.mockReturnValue(new Promise(() => undefined));
    const unanswered = vi.fn();
    await expect(run(unanswered)).rejects.toThrow('instance unavailable');
    expect(permissionListMock).toHaveBeenCalledTimes(4);
    expect(unanswered).not.toHaveBeenCalled();

    // The event stream itself cannot be reopened: the prompt fails too.
    eventSubscribeMock
      .mockResolvedValueOnce({
        stream: (async function* () {
          yield {
            type: 'server.instance.disposed' as const,
            properties: { directory: '/tmp/roomote-fast-native-test' },
          };
        })(),
      })
      .mockRejectedValueOnce(new Error('event stream unavailable'));
    await expect(run(unanswered)).rejects.toThrow('event stream unavailable');
    expect(unanswered).not.toHaveBeenCalled();
  });

  it('records completed Fast OpenCode usage with a stable event key', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {
          id: 'message-fast-1',
          sessionID: 'session-1',
          providerID: 'openrouter',
          modelID: 'openai/gpt-5.4',
          agent: 'build',
          tokens: {
            input: 120,
            output: 30,
            reasoning: 10,
            cache: { read: 40, write: 5 },
          },
          cost: 0.001234,
          time: {
            created: Date.parse('2026-08-21T10:00:00.000Z'),
            completed: Date.parse('2026-08-21T10:00:02.000Z'),
          },
        },
        parts: [{ type: 'text', text: 'tracked answer' }],
      },
      error: undefined,
    });
    const { generateTrackedNonTaskTextInOpenCodeSession } =
      await import('../non-task-provider-usage.js');

    await generateTrackedNonTaskTextInOpenCodeSession(
      {
        surface: 'fast_agent',
        userId: 'user-1',
        prompt: 'Answer this.',
      },
      {},
      {
        directory: '/tmp/roomote-fast-native-test',
        tools: { '*': false, send_chat_reply: true },
      },
    );

    expect(recordLlmUsageMock).toHaveBeenCalledWith({
      source: 'fast_agent',
      usageType: 'inference',
      eventKey: 'non-task:fast_agent:session-1:message-fast-1',
      taskId: null,
      userId: 'user-1',
      harnessSessionId: 'session-1',
      messageId: 'message-fast-1',
      providerId: 'openrouter',
      modelId: 'openai/gpt-5.4',
      agent: 'build',
      inputTokens: 120,
      outputTokens: 30,
      reasoningTokens: 10,
      cacheReadTokens: 40,
      cacheWriteTokens: 5,
      totalTokens: 205,
      contextTokens: 160,
      costMicroUsd: 1234,
      costSource: 'opencode_message',
      messageCreatedAt: new Date('2026-08-21T10:00:00.000Z'),
      messageCompletedAt: new Date('2026-08-21T10:00:02.000Z'),
      details: { surface: 'fast_agent' },
    });
  });

  it('records completed parent and advisor/judge messages once from a session tree', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    let markEventsComplete!: () => void;
    const eventsComplete = new Promise<void>((resolve) => {
      markEventsComplete = resolve;
    });
    const completedTime = Date.parse('2026-08-21T10:00:02.000Z');
    const usageInfo = (
      id: string,
      sessionID: string,
      agent: string,
      cost: number,
    ) => ({
      id,
      sessionID,
      parentID: 'message-user-current',
      role: 'assistant' as const,
      providerID: 'openrouter',
      modelID: 'openai/gpt-5.4',
      agent,
      tokens: {
        input: 100,
        output: 20,
        reasoning: 5,
        cache: { read: 10, write: 0 },
      },
      cost,
      time: { created: completedTime - 1_000, completed: completedTime },
    });
    const intermediateInfo = usageInfo(
      'message-parent-intermediate',
      'session-1',
      'build',
      0.001,
    );
    eventSubscribeMock.mockResolvedValue({
      stream: (async function* () {
        yield {
          type: 'message.updated',
          properties: { info: intermediateInfo },
        };
        yield {
          type: 'message.updated',
          properties: { info: intermediateInfo },
        };
        yield {
          type: 'session.created',
          properties: {
            sessionID: 'session-advisor',
            info: { id: 'session-advisor', parentID: 'session-1' },
          },
        };
        yield {
          type: 'message.updated',
          properties: {
            info: usageInfo(
              'message-advisor',
              'session-advisor',
              'advisor',
              0.002,
            ),
          },
        };
        yield {
          type: 'session.created',
          properties: {
            sessionID: 'session-judge',
            info: { id: 'session-judge', parentID: 'session-1' },
          },
        };
        yield {
          type: 'message.updated',
          properties: {
            info: usageInfo('message-judge', 'session-judge', 'judge', 0.003),
          },
        };
        yield {
          type: 'message.updated',
          properties: {
            info: usageInfo(
              'message-parent-final',
              'session-1',
              'build',
              0.004,
            ),
          },
        };
        markEventsComplete();
      })(),
    });
    sessionPromptMock.mockImplementation(async () => {
      await eventsComplete;
      return {
        data: {
          info: usageInfo('message-parent-final', 'session-1', 'build', 0.004),
          parts: [{ type: 'text', text: 'tracked answer' }],
        },
        error: undefined,
      };
    });
    const { generateTrackedNonTaskTextInOpenCodeSession } =
      await import('../non-task-provider-usage.js');

    await generateTrackedNonTaskTextInOpenCodeSession(
      {
        surface: 'fast_agent',
        taskId: 'task-1',
        userId: 'user-1',
        prompt: 'Use both review subagents.',
      },
      {},
      {
        directory: '/tmp/roomote-fast-native-test',
        trackSessionTreeUsage: true,
        tools: { '*': false, task: true },
      },
    );

    expect(recordLlmUsageMock).toHaveBeenCalledTimes(4);
    expect(sessionMessagesMock).not.toHaveBeenCalled();
    expect(
      recordLlmUsageMock.mock.calls.map(([usage]) => ({
        eventKey: usage.eventKey,
        taskId: usage.taskId,
        userId: usage.userId,
        source: usage.source,
        agent: usage.agent,
      })),
    ).toEqual([
      {
        eventKey: 'non-task:fast_agent:session-1:message-parent-intermediate',
        taskId: 'task-1',
        userId: 'user-1',
        source: 'fast_agent',
        agent: 'build',
      },
      {
        eventKey: 'non-task:fast_agent:session-advisor:message-advisor',
        taskId: 'task-1',
        userId: 'user-1',
        source: 'fast_agent',
        agent: 'advisor',
      },
      {
        eventKey: 'non-task:fast_agent:session-judge:message-judge',
        taskId: 'task-1',
        userId: 'user-1',
        source: 'fast_agent',
        agent: 'judge',
      },
      {
        eventKey: 'non-task:fast_agent:session-1:message-parent-final',
        taskId: 'task-1',
        userId: 'user-1',
        source: 'fast_agent',
        agent: 'build',
      },
    ]);
  });

  it('bounds fallback reconciliation to the current Fast turn', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    const completedTime = Date.parse('2026-08-21T10:00:02.000Z');
    const usageInfo = (
      id: string,
      sessionID: string,
      parentID: string,
      agent: string,
    ) => ({
      id,
      sessionID,
      parentID,
      role: 'assistant' as const,
      providerID: 'openrouter',
      modelID: 'openai/gpt-5.4',
      agent,
      tokens: {
        input: 100,
        output: 20,
        reasoning: 5,
        cache: { read: 10, write: 0 },
      },
      cost: 0.001,
      time: { created: completedTime - 1_000, completed: completedTime },
    });
    eventSubscribeMock.mockResolvedValue({
      stream: (async function* () {
        yield {
          type: 'session.created',
          properties: {
            sessionID: 'session-advisor-current',
            info: { id: 'session-advisor-current', parentID: 'session-1' },
          },
        };
        await new Promise<void>(() => undefined);
      })(),
    });
    const finalInfo = usageInfo(
      'message-parent-final-current',
      'session-1',
      'message-user-current',
      'build',
    );
    sessionPromptMock.mockResolvedValue({
      data: {
        info: finalInfo,
        parts: [{ type: 'text', text: 'tracked answer' }],
      },
      error: undefined,
    });
    sessionMessagesMock.mockImplementation(
      async ({ sessionID, limit }: { sessionID: string; limit?: number }) => ({
        data:
          sessionID === 'session-1'
            ? [
                {
                  info: usageInfo(
                    'message-parent-historical',
                    'session-1',
                    'message-user-historical',
                    'build',
                  ),
                  parts: [],
                },
                {
                  info: usageInfo(
                    'message-parent-intermediate-current',
                    'session-1',
                    'message-user-current',
                    'build',
                  ),
                  parts: [],
                },
                { info: finalInfo, parts: [] },
              ]
            : sessionID === 'session-judge-current'
              ? [
                  {
                    info: usageInfo(
                      'message-judge-current',
                      'session-judge-current',
                      'message-judge-user',
                      'judge',
                    ),
                    parts: [],
                  },
                ]
              : [
                  {
                    info: usageInfo(
                      'message-advisor-current',
                      'session-advisor-current',
                      'message-advisor-user',
                      'advisor',
                    ),
                    parts: [],
                  },
                ],
        error: undefined,
        limit,
      }),
    );
    const currentTurnCreatedAt = Date.now() + 60_000;
    sessionChildrenMock.mockResolvedValue({
      data: [
        {
          id: 'session-advisor-current',
          parentID: 'session-1',
          time: {
            created: currentTurnCreatedAt,
            updated: currentTurnCreatedAt,
          },
        },
        {
          id: 'session-judge-current',
          parentID: 'session-1',
          time: {
            created: currentTurnCreatedAt,
            updated: currentTurnCreatedAt,
          },
        },
        {
          id: 'session-advisor-historical',
          parentID: 'session-1',
          time: { created: completedTime, updated: completedTime },
        },
      ],
      error: undefined,
    });
    const { generateTrackedNonTaskTextInOpenCodeSession } =
      await import('../non-task-provider-usage.js');

    await generateTrackedNonTaskTextInOpenCodeSession(
      {
        surface: 'fast_agent',
        userId: 'user-current',
        prompt: 'Use an advisor.',
      },
      {},
      {
        directory: '/tmp/roomote-fast-native-test',
        onSubagentSessionReady: vi.fn(),
        trackSessionTreeUsage: true,
        tools: { '*': false, task: true },
      },
    );

    expect(sessionChildrenMock).toHaveBeenCalledWith(
      { sessionID: 'session-1', directory: '/tmp/roomote-fast-native-test' },
      { signal: expect.any(AbortSignal) },
    );
    expect(sessionMessagesMock).toHaveBeenCalledTimes(3);
    expect(sessionMessagesMock).toHaveBeenCalledWith(
      {
        sessionID: 'session-1',
        directory: '/tmp/roomote-fast-native-test',
        limit: 100,
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(sessionMessagesMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ sessionID: 'session-advisor-historical' }),
      expect.anything(),
    );
    expect(recordLlmUsageMock).toHaveBeenCalledTimes(4);
    expect(
      recordLlmUsageMock.mock.calls.map(([usage]) => ({
        eventKey: usage.eventKey,
        userId: usage.userId,
      })),
    ).toEqual([
      {
        eventKey: 'non-task:fast_agent:session-1:message-parent-final-current',
        userId: 'user-current',
      },
      {
        eventKey:
          'non-task:fast_agent:session-1:message-parent-intermediate-current',
        userId: 'user-current',
      },
      {
        eventKey:
          'non-task:fast_agent:session-advisor-current:message-advisor-current',
        userId: 'user-current',
      },
      {
        eventKey:
          'non-task:fast_agent:session-judge-current:message-judge-current',
        userId: 'user-current',
      },
    ]);
  });

  it('allows Fast prompts beyond the ordinary deadline within the finite platform maximum', async () => {
    vi.useFakeTimers();
    try {
      mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
        R_MODEL: 'openrouter/openai/gpt-5.4',
      });
      sessionPromptMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(
              () =>
                resolve({
                  data: {
                    info: {},
                    parts: [{ type: 'text', text: 'completed' }],
                  },
                  error: undefined,
                }),
              180_000,
            );
          }),
      );
      const { generateTrackedNonTaskTextInOpenCodeSession } =
        await import('../non-task-provider-usage.js');

      const result = generateTrackedNonTaskTextInOpenCodeSession(
        {
          surface: 'fast_agent',
          prompt: 'Keep working.',
          timeoutMs: null,
        },
        {},
        {
          directory: '/tmp/roomote-fast-native-test',
          tools: { '*': false, send_chat_reply: true },
        },
      );
      await vi.advanceTimersByTimeAsync(180_000);

      await expect(result).resolves.toBe('completed');
      expect(sessionAbortMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cannot disable the finite pass deadline with timeoutMs null, even when prompt cancellation does not settle', async () => {
    vi.useFakeTimers();
    try {
      mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
        R_MODEL: 'openrouter/openai/gpt-5.4',
      });
      sessionPromptMock.mockReturnValue(new Promise(() => {}));
      const { generateTrackedNonTaskTextInOpenCodeSession } =
        await import('../non-task-provider-usage');
      const result = generateTrackedNonTaskTextInOpenCodeSession(
        { surface: 'test', prompt: 'Keep working', timeoutMs: null },
        {},
        { directory: '/tmp/roomote-fast-native-test', tools: { task: true } },
      );
      const rejected = expect(result).rejects.toThrow(
        'Roomote stopped this task at a safety limit',
      );
      await vi.advanceTimersByTimeAsync(AGENT_SAFETY.passTimeoutMs + 10_000);
      await rejected;
      expect(sessionAbortMock).toHaveBeenCalled();
      expect(sessionPromptMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes files into a held Fast OpenCode session prompt', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {},
        parts: [{ type: 'text', text: 'image inspected' }],
      },
      error: undefined,
    });
    const { generateTrackedNonTaskTextInOpenCodeSession } =
      await import('../non-task-provider-usage.js');

    await generateTrackedNonTaskTextInOpenCodeSession(
      {
        surface: 'fast_agent',
        prompt: 'Inspect this image.',
        files: [
          {
            mime: 'image/png',
            filename: 'screenshot.png',
            url: 'data:image/png;base64,aGVsbG8=',
          },
        ],
      },
      {},
      {
        directory: '/tmp/roomote-fast-native-test',
        tools: { '*': false, send_chat_reply: true },
      },
    );

    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        parts: [
          expect.objectContaining({ type: 'text' }),
          {
            type: 'file',
            mime: 'image/png',
            filename: 'screenshot.png',
            url: 'data:image/png;base64,aGVsbG8=',
          },
        ],
      }),
      expect.any(Object),
    );
  });

  it('leaves native steering unavailable while the Fast prompt is active', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    let finishPrompt: ((value: unknown) => void) | undefined;
    sessionPromptMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishPrompt = resolve;
        }),
    );
    const onNativeSteerClosed = vi.fn();
    const onNativeSteerReady = vi.fn();
    const { generateTrackedNonTaskTextInOpenCodeSession } =
      await import('../non-task-provider-usage.js');

    const result = generateTrackedNonTaskTextInOpenCodeSession(
      { surface: 'fast_agent', prompt: 'Initial request.' },
      {},
      {
        directory: '/tmp/roomote-fast-native-test',
        tools: { '*': false, send_chat_reply: true },
        onNativeSteerReady,
        onNativeSteerClosed,
      },
    );
    await vi.waitFor(() => expect(finishPrompt).toBeTypeOf('function'));
    expect(onNativeSteerReady).not.toHaveBeenCalled();
    expect(onNativeSteerClosed).not.toHaveBeenCalled();
    expect(sessionPromptAsyncMock).not.toHaveBeenCalled();

    finishPrompt?.({
      data: {
        info: {},
        parts: [{ type: 'text', text: 'updated answer' }],
      },
      error: undefined,
    });
    await expect(result).resolves.toBe('updated answer');
    expect(onNativeSteerClosed).toHaveBeenCalledOnce();
    expect(onNativeSteerReady).not.toHaveBeenCalled();
    expect(sessionPromptAsyncMock).not.toHaveBeenCalled();
  });

  it('does not advertise or dispatch native steering at assistant completion', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((finish) => {
        resolve = finish;
      });
      return { promise, resolve };
    }
    const initialPrompt = deferred<unknown>();
    const initialCompletion = deferred<void>();
    sessionPromptMock.mockReturnValue(initialPrompt.promise);
    let eventSignal: AbortSignal | undefined;
    const initialInfo = {
      id: 'msg_initial_answer',
      sessionID: 'session-1',
      parentID: 'msg_initial_request',
      role: 'assistant',
      time: { created: 1, completed: 2 },
    };
    eventSubscribeMock.mockImplementation(async (_query, { signal }) => {
      eventSignal = signal;
      return {
        stream: (async function* () {
          await initialCompletion.promise;
          yield {
            type: 'message.updated',
            properties: { info: initialInfo },
          };
        })(),
      };
    });
    const onNativeSteerClosed = vi.fn();
    const onNativeSteerReady = vi.fn();
    const onMessageCompleted = vi.fn();
    const onAssistantMessageCompleted = vi.fn();
    const { generateTrackedNonTaskTextInOpenCodeSession } =
      await import('../non-task-provider-usage.js');
    const result = generateTrackedNonTaskTextInOpenCodeSession(
      { surface: 'fast_agent', prompt: 'Initial request.' },
      {},
      {
        directory: '/tmp/roomote-fast-native-test',
        tools: { '*': false, send_chat_reply: true },
        onNativeSteerReady,
        onNativeSteerClosed,
        onMessageCompleted,
        onAssistantMessageCompleted,
      },
    );
    await vi.waitFor(() => expect(sessionPromptMock).toHaveBeenCalledOnce());
    expect(onNativeSteerReady).not.toHaveBeenCalled();
    initialCompletion.resolve();
    await vi.waitFor(() =>
      expect(onAssistantMessageCompleted).toHaveBeenCalledOnce(),
    );
    expect(onNativeSteerReady).not.toHaveBeenCalled();
    expect(sessionPromptAsyncMock).not.toHaveBeenCalled();
    expect(eventSignal?.aborted).toBe(false);
    initialPrompt.resolve({
      data: {
        info: initialInfo,
        parts: [{ type: 'text', text: 'Original answer only.' }],
      },
      error: undefined,
    });
    await expect(result).resolves.toBe('Original answer only.');
    expect(onMessageCompleted).toHaveBeenCalledWith(
      expect.objectContaining({ id: initialInfo.id }),
    );
    expect(onNativeSteerClosed).toHaveBeenCalledOnce();
    expect(eventSignal?.aborted).toBe(true);
    expect(onNativeSteerReady).not.toHaveBeenCalled();
    expect(sessionPromptAsyncMock).not.toHaveBeenCalled();
  });

  it('classifies a missing held OpenCode session for cold bootstrap recovery', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    sessionPromptMock.mockResolvedValue({
      data: undefined,
      error: { name: 'NotFoundError', data: { message: 'Session not found' } },
    });
    const {
      generateTrackedNonTaskTextInOpenCodeSession,
      NonTaskOpenCodeSessionNotFoundError,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskTextInOpenCodeSession(
        {
          surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
          prompt: 'turn delta',
        },
        { id: 'missing-session' },
        {
          directory: '/tmp/roomote-fast-native-test',
          tools: { '*': false, send_chat_reply: true },
        },
      ),
    ).rejects.toBeInstanceOf(NonTaskOpenCodeSessionNotFoundError);
    expect(sessionCreateMock).not.toHaveBeenCalled();
  });

  it('validates a durable session before sending its delta prompt', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {},
        parts: [{ type: 'text', text: 'resumed answer' }],
      },
      error: undefined,
    });
    sessionMessagesMock.mockResolvedValue({
      data: [{ info: { id: 'message-1' }, parts: [] }],
      error: undefined,
    });
    const { generateTrackedNonTaskTextInOpenCodeSession } =
      await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskTextInOpenCodeSession(
        { surface: 'fast_agent', prompt: 'New turn.' },
        { id: 'persisted-session' },
        {
          directory: '/var/lib/roomote/opencode/runtime/conversation',
          tools: { '*': false, send_chat_reply: true },
          validateSession: true,
        },
      ),
    ).resolves.toBe('resumed answer');

    expect(sessionMessagesMock).toHaveBeenCalledWith(
      {
        sessionID: 'persisted-session',
        directory: '/var/lib/roomote/opencode/runtime/conversation',
        limit: 1,
      },
      expect.any(Object),
    );
    expect(sessionMessagesMock.mock.invocationCallOrder[0]!).toBeLessThan(
      sessionPromptMock.mock.invocationCallOrder[0]!,
    );
    expect(sessionCreateMock).not.toHaveBeenCalled();
  });

  it('rejects an unavailable durable session before appending a prompt', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    sessionMessagesMock.mockResolvedValue({
      data: undefined,
      error: { name: 'NotFoundError' },
    });
    const {
      generateTrackedNonTaskTextInOpenCodeSession,
      NonTaskOpenCodeSessionNotFoundError,
    } = await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskTextInOpenCodeSession(
        { surface: 'fast_agent', prompt: 'New turn.' },
        { id: 'missing-session' },
        {
          directory: '/var/lib/roomote/opencode/runtime/conversation',
          tools: { '*': false, send_chat_reply: true },
          validateSession: true,
        },
      ),
    ).rejects.toBeInstanceOf(NonTaskOpenCodeSessionNotFoundError);
    expect(sessionPromptMock).not.toHaveBeenCalled();
  });

  it('treats an empty durable session as unavailable', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    sessionMessagesMock.mockResolvedValue({ data: [], error: undefined });
    const {
      generateTrackedNonTaskTextInOpenCodeSession,
      NonTaskOpenCodeSessionNotFoundError,
    } = await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskTextInOpenCodeSession(
        { surface: 'fast_agent', prompt: 'New turn.' },
        { id: 'empty-session' },
        {
          directory: '/tmp/roomote-fast-native-test',
          tools: { '*': false, send_chat_reply: true },
          validateSession: true,
        },
      ),
    ).rejects.toBeInstanceOf(NonTaskOpenCodeSessionNotFoundError);
    expect(sessionPromptMock).not.toHaveBeenCalled();
  });

  it('treats a corrupt durable session record as unavailable', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    sessionMessagesMock.mockResolvedValue({
      data: undefined,
      error: {
        name: 'BadRequestError',
        data: { statusCode: 400, message: 'Invalid session record' },
      },
    });
    const {
      generateTrackedNonTaskTextInOpenCodeSession,
      NonTaskOpenCodeSessionNotFoundError,
    } = await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskTextInOpenCodeSession(
        { surface: 'fast_agent', prompt: 'New turn.' },
        { id: 'corrupt-session' },
        {
          directory: '/tmp/roomote-fast-native-test',
          tools: { '*': false, send_chat_reply: true },
          validateSession: true,
        },
      ),
    ).rejects.toBeInstanceOf(NonTaskOpenCodeSessionNotFoundError);
    expect(sessionPromptMock).not.toHaveBeenCalled();
  });

  it('does not replace a durable session on transient validation failure', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    sessionMessagesMock.mockResolvedValue({
      data: undefined,
      error: {
        name: 'ServerError',
        status: 503,
        message: 'temporarily unavailable',
      },
    });
    const {
      generateTrackedNonTaskTextInOpenCodeSession,
      NonTaskOpenCodeSessionValidationError,
    } = await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskTextInOpenCodeSession(
        { surface: 'fast_agent', prompt: 'New turn.' },
        { id: 'persisted-session' },
        {
          directory: '/tmp/roomote-fast-native-test',
          tools: { '*': false, send_chat_reply: true },
          validateSession: true,
        },
      ),
    ).rejects.toBeInstanceOf(NonTaskOpenCodeSessionValidationError);
    expect(sessionPromptMock).not.toHaveBeenCalled();
    expect(sessionCreateMock).not.toHaveBeenCalled();
  });

  it('uses the deployment primary model when requested', async () => {
    process.env = {
      ...originalEnv,
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
      R_SMALL_MODEL: 'openrouter/openai/gpt-5.4',
      OPENROUTER_API_KEY: 'test-key',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {
          structured: { answer: 'ok' },
        },
        parts: [],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskObject, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');

    await generateTrackedNonTaskObject({
      surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
      modelRole: 'primary',
      schema: z.object({ answer: z.string() }),
      prompt: 'Answer.',
    });

    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          providerID: 'openrouter',
          modelID: 'z-ai/glm-5.2',
        },
      }),
      expect.any(Object),
    );
  });

  it('uses the deployment orchestration model when requested', async () => {
    process.env = {
      ...originalEnv,
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
      R_MODEL_REASONING_EFFORT: 'medium',
      R_ORCHESTRATION_MODEL: 'openrouter/z-ai/glm-5.2',
      R_ORCHESTRATION_MODEL_REASONING_EFFORT: 'high',
      OPENROUTER_API_KEY: 'test-key',
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        model: 'openai/gpt-5.6-sol',
        provider: {
          openrouter: {
            options: { apiKey: '{env:OPENROUTER_API_KEY}' },
          },
        },
      }),
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {},
        parts: [{ type: 'text', text: 'ok' }],
      },
      error: undefined,
    });

    const {
      generateTrackedNonTaskTextInOpenCodeSession,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');

    await generateTrackedNonTaskTextInOpenCodeSession(
      {
        surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
        modelRole: 'orchestration',
        prompt: 'Answer.',
      },
      { id: 'orchestration-session' },
      {
        directory: '/tmp/roomote-fast-orchestration-test',
        tools: { '*': false, send_chat_reply: true },
      },
    );

    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          providerID: 'openrouter',
          modelID: 'z-ai/glm-5.2',
        },
      }),
      expect.any(Object),
    );
    expect(spawnMock.mock.calls.at(-1)?.[2]?.env).toMatchObject({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
      R_MODEL_REASONING_EFFORT: 'high',
    });
    expect(
      JSON.parse(
        spawnMock.mock.calls.at(-1)?.[2]?.env?.OPENCODE_CONFIG_CONTENT ?? '{}',
      ),
    ).toMatchObject({
      provider: {
        openrouter: {
          models: {
            'z-ai/glm-5.2': {
              options: { reasoning: { effort: 'high' } },
            },
          },
        },
      },
    });
  });

  it.each(
    [
      {
        role: 'small' as const,
        roleEnv: {
          R_SMALL_MODEL: 'openrouter/openai/gpt-5.6-luna',
          R_SMALL_MODEL_REASONING_EFFORT: 'medium',
          R_SMALL_MODEL_FALLBACK: 'openrouter/z-ai/glm-5.2',
          R_SMALL_MODEL_FALLBACK_REASONING_EFFORT: 'low',
        },
      },
      {
        role: 'orchestration' as const,
        roleEnv: {
          R_ORCHESTRATION_MODEL: 'openrouter/openai/gpt-5.6-sol',
          R_ORCHESTRATION_MODEL_REASONING_EFFORT: 'high',
          R_ORCHESTRATION_MODEL_FALLBACK: 'openrouter/z-ai/glm-5.2',
          R_ORCHESTRATION_MODEL_FALLBACK_REASONING_EFFORT: 'low',
        },
      },
    ].flatMap((testCase) =>
      (['text', 'object'] as const).map((output) => ({ ...testCase, output })),
    ),
  )(
    'uses the configured $role fallback reasoning in $output provider config',
    async ({ role, roleEnv, output }) => {
      process.env = { ...originalEnv };
      mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
        R_MODEL: 'openrouter/openai/gpt-5.6-terra',
        R_MODEL_REASONING_EFFORT: 'xhigh',
        OPENROUTER_API_KEY: 'test-key',
        ...roleEnv,
      });
      sessionPromptMock
        .mockResolvedValueOnce({
          data: {
            info: {
              error: {
                name: 'APIError',
                data: { statusCode: 401, message: 'Invalid API key' },
              },
            },
            parts: [],
          },
          error: undefined,
        })
        .mockResolvedValueOnce({
          data: {
            info: { error: null, structured: { answer: 'fallback response' } },
            parts: [{ type: 'text', text: 'fallback response' }],
          },
          error: undefined,
        });

      const {
        generateTrackedNonTaskText,
        generateTrackedNonTaskObject,
        NON_TASK_INFERENCE_SURFACES,
      } = await import('../non-task-provider-usage.js');
      const params = {
        surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
        modelRole: role,
        prompt: 'Answer.',
      };

      if (output === 'text') {
        await expect(generateTrackedNonTaskText(params)).resolves.toBe(
          'fallback response',
        );
      } else {
        await expect(
          generateTrackedNonTaskObject({
            ...params,
            reasoningEffort: 'high',
            schema: z.object({ answer: z.string() }),
          }),
        ).resolves.toEqual({ object: { answer: 'fallback response' } });
      }
      expect(mockResolveEffectiveModelRuntimeEnv).toHaveBeenLastCalledWith({
        runtimeEnv: expect.objectContaining({
          R_MODEL: 'openrouter/z-ai/glm-5.2',
          R_MODEL_REASONING_EFFORT: 'low',
        }),
      });
      expect(spawnMock.mock.calls.at(-1)?.[2]?.env).toMatchObject({
        R_MODEL: 'openrouter/z-ai/glm-5.2',
        R_MODEL_REASONING_EFFORT: 'low',
      });
      expect(
        JSON.parse(
          spawnMock.mock.calls.at(-1)?.[2]?.env?.OPENCODE_CONFIG_CONTENT ??
            '{}',
        ),
      ).toMatchObject({
        provider: {
          openrouter: {
            models: {
              'z-ai/glm-5.2': {
                options: { reasoning: { effort: 'low' } },
              },
            },
          },
        },
      });
    },
  );

  it("keeps modality reroutes from inheriting another model's fallback reasoning", async () => {
    process.env = { ...originalEnv };
    const fallbackModel = 'openrouter/openai/gpt-5.4';
    const visionModel = 'openrouter/google/gemini-3.6-pro';
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
      R_SMALL_MODEL: 'openrouter/z-ai/glm-5.2',
      R_SMALL_MODEL_FALLBACK: fallbackModel,
      R_SMALL_MODEL_FALLBACK_REASONING_EFFORT: 'low',
      R_VISION_MODEL: visionModel,
      R_VISION_MODEL_REASONING_EFFORT: 'high',
      OPENROUTER_API_KEY: 'test-key',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'openrouter',
            models: {
              'google/gemini-3.6-pro': {
                capabilities: {
                  input: { image: true },
                  output: { text: true },
                },
              },
              'openai/gpt-5.4': {
                capabilities: {
                  input: { image: false },
                  output: { text: true },
                },
              },
              'z-ai/glm-5.2': {
                capabilities: {
                  input: { image: false },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });
    sessionPromptMock
      .mockResolvedValueOnce({
        data: {
          info: {
            error: {
              name: 'APIError',
              data: { statusCode: 401, message: 'Invalid API key' },
            },
          },
          parts: [],
        },
        error: undefined,
      })
      .mockResolvedValueOnce({
        data: {
          info: { error: null },
          parts: [{ type: 'text', text: 'Image described.' }],
        },
        error: undefined,
      });
    const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskText({
        surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
        modelRole: 'small',
        prompt: 'Describe the image.',
        requiredInputModality: 'image',
        reasoningEffort: 'high',
      }),
    ).resolves.toBe('Image described.');
    expect(sessionPromptMock).toHaveBeenCalledTimes(2);
    for (const [request] of sessionPromptMock.mock.calls) {
      expect(request.model).toEqual({
        providerID: 'openrouter',
        modelID: 'google/gemini-3.6-pro',
      });
    }
    const fallbackServer = spawnMock.mock.calls
      .filter((call) => call[2]?.env?.R_MODEL === fallbackModel)
      .at(-1);
    expect(fallbackServer).toBeDefined();
    expect(
      JSON.parse(fallbackServer?.[2]?.env?.OPENCODE_CONFIG_CONTENT ?? '{}'),
    ).toMatchObject({
      provider: {
        openrouter: {
          models: {
            'google/gemini-3.6-pro': {
              options: { reasoning: { effort: 'high' } },
            },
          },
        },
      },
    });
  });

  it('uses the deployment coding model for Fast inference when no orchestration override is configured', async () => {
    process.env = {
      ...originalEnv,
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
      OPENROUTER_API_KEY: 'test-key',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {},
        parts: [{ type: 'text', text: 'ok' }],
      },
      error: undefined,
    });

    const {
      generateTrackedNonTaskTextInOpenCodeSession,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');

    await generateTrackedNonTaskTextInOpenCodeSession(
      {
        surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
        modelRole: 'orchestration',
        prompt: 'Answer.',
      },
      { id: 'default-fast-session' },
      {
        directory: '/tmp/roomote-fast-default-test',
        tools: { '*': false, send_chat_reply: true },
      },
    );

    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          providerID: 'openrouter',
          modelID: 'z-ai/glm-5.2',
        },
      }),
      expect.any(Object),
    );
  });

  it('does not apply coding reasoning to a non-reasoning orchestration model', async () => {
    process.env = {
      ...originalEnv,
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
      R_MODEL_REASONING_EFFORT: 'medium',
      R_ORCHESTRATION_MODEL: 'openrouter/google/gemini-3.7-flash',
      OPENROUTER_API_KEY: 'test-key',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {
          structured: { answer: 'ok' },
        },
        parts: [],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskObject, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');

    await generateTrackedNonTaskObject({
      surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
      modelRole: 'orchestration',
      schema: z.object({ answer: z.string() }),
      prompt: 'Answer.',
    });

    expect(spawnMock.mock.calls.at(-1)?.[2]?.env).toMatchObject({
      R_MODEL: 'openrouter/google/gemini-3.7-flash',
    });
    expect(spawnMock.mock.calls.at(-1)?.[2]?.env).not.toHaveProperty(
      'R_MODEL_REASONING_EFFORT',
    );
  });

  it('starts a separate managed OpenCode SDK server when model env changes', async () => {
    process.env = {
      ...originalEnv,
    };
    mockResolveEffectiveModelRuntimeEnv
      .mockResolvedValueOnce({
        R_MODEL: 'openrouter/z-ai/glm-5.2',
        R_SMALL_MODEL: 'openrouter/openai/gpt-5.4',
        OPENROUTER_API_KEY: 'test-key',
      })
      .mockResolvedValueOnce({
        R_MODEL: 'openrouter/z-ai/glm-5.2',
        R_SMALL_MODEL: 'openrouter/z-ai/glm-5.2',
        OPENROUTER_API_KEY: 'test-key',
      });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {
          structured: {
            answer: 'ok',
          },
        },
        parts: [],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskObject, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');

    await generateTrackedNonTaskObject({
      surface: NON_TASK_INFERENCE_SURFACES.routerTaskRouting,
      schema: z.object({ answer: z.string() }),
      prompt: 'Answer.',
    });
    await generateTrackedNonTaskObject({
      surface: NON_TASK_INFERENCE_SURFACES.routerTaskRouting,
      schema: z.object({ answer: z.string() }),
      prompt: 'Answer.',
    });

    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(createOpencodeClientMock).toHaveBeenNthCalledWith(1, {
      baseUrl: 'http://127.0.0.1:4100',
      fetch: expect.any(Function),
    });
    expect(createOpencodeClientMock).toHaveBeenNthCalledWith(2, {
      baseUrl: 'http://127.0.0.1:4101',
      fetch: expect.any(Function),
    });
  });

  it('uses the configured OpenCode SDK server URL without spawning a managed server', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
      R_SMALL_MODEL: 'openrouter/openai/gpt-5.4',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {
          structured: {
            workspaceValue: 'Full Stack',
            reasoning: 'Best fit',
            confidence: 0.92,
            needsExternalLookup: false,
            externalReference: null,
          },
        },
        parts: [],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskObject, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');
    const schema = z.object({
      workspaceValue: z.string(),
      reasoning: z.string(),
      confidence: z.number(),
      needsExternalLookup: z.boolean(),
      externalReference: z.string().nullable(),
    });

    const result = await generateTrackedNonTaskObject({
      surface: NON_TASK_INFERENCE_SURFACES.routerTaskRouting,
      schema,
      system: 'You route tasks.',
      prompt: 'Choose a workspace.',
    });

    expect(result.object.workspaceValue).toBe('Full Stack');
    expect(spawnMock).not.toHaveBeenCalled();
    expect(createOpencodeClientMock).toHaveBeenCalledWith({
      baseUrl: 'http://127.0.0.1:4096',
      fetch: expect.any(Function),
    });
    // Sessions are locked down: an empty scratch directory (never the
    // service's own working directory) and a deny-all permission ruleset.
    expect(sessionCreateMock).toHaveBeenCalledWith(
      {
        directory: expect.stringContaining('roomote-non-task-'),
        title: `Roomote ${NON_TASK_INFERENCE_SURFACES.routerTaskRouting}`,
        // Enumerated denials, never a `*` wildcard: a wildcard also strips
        // the internal structured-output mechanism `format: json_schema`
        // relies on.
        permission: expect.arrayContaining([
          { permission: 'edit', pattern: '*', action: 'deny' },
          { permission: 'bash', pattern: '*', action: 'deny' },
          { permission: 'read', pattern: '*', action: 'deny' },
        ]),
      },
      expect.objectContaining({
        signal: expect.any(AbortSignal),
      }),
    );
    const sessionDirectory = sessionCreateMock.mock.calls[0]?.[0]
      ?.directory as string;
    expect(sessionDirectory).not.toBe(process.cwd());
    const sessionPermissions = sessionCreateMock.mock.calls[0]?.[0]
      ?.permission as Array<{ permission: string }>;
    expect(sessionPermissions.every((rule) => rule.permission !== '*')).toBe(
      true,
    );
    // The per-prompt tool filter is the fail-closed layer for tools the
    // enumerated denials cannot name (MCP/plugin tools on external servers):
    // everything off, with OpenCode's internal StructuredOutput tool as the
    // only exception so `format: json_schema` keeps working.
    const promptTools = sessionPromptMock.mock.calls[0]?.[0]?.tools as Record<
      string,
      boolean
    >;
    expect(promptTools).toEqual({ '*': false, StructuredOutput: true });
    expect(
      Object.entries(promptTools).filter(([, enabled]) => enabled),
    ).toEqual([['StructuredOutput', true]]);
    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionID: 'session-1',
        directory: sessionDirectory,
        model: {
          providerID: 'openrouter',
          modelID: 'openai/gpt-5.4',
        },
        system: 'You route tasks.',
        format: expect.objectContaining({
          type: 'json_schema',
          retryCount: 2,
          schema: expect.objectContaining({
            type: 'object',
            properties: expect.objectContaining({
              workspaceValue: expect.any(Object),
            }),
          }),
        }),
        parts: [
          {
            type: 'text',
            text: 'Choose a workspace.',
          },
        ],
      }),
      expect.objectContaining({
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it('rejects when the SDK response omits structured data', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {},
        parts: [
          {
            type: 'text',
            text: '```json\n{"answer":"ok"}\n```',
          },
        ],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskObject, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskObject({
        surface: NON_TASK_INFERENCE_SURFACES.routerTaskRouting,
        schema: z.object({ answer: z.string() }),
        prompt: 'Answer.',
      }),
    ).rejects.toThrow('OpenCode structured prompt returned no structured data');
  });

  it('rejects when the SDK structured call fails', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
    });
    sessionPromptMock.mockResolvedValue({
      data: undefined,
      error: {
        name: 'StructuredOutputError',
        data: {
          message: 'failed to satisfy schema',
          retries: 2,
        },
      },
    });

    const { generateTrackedNonTaskObject, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskObject({
        surface: NON_TASK_INFERENCE_SURFACES.routerTaskRouting,
        schema: z.object({ answer: z.string() }),
        prompt: 'Answer.',
      }),
    ).rejects.toThrow(
      // The resolved provider/model id rides in the message so a router
      // fallback log names the model without a database lookup.
      'OpenCode structured prompt failed (model openrouter/z-ai/glm-5.2): StructuredOutputError: failed to satisfy schema',
    );
  });

  it('reports OpenCode provider retries and rejects with the live session error', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openai/gpt-5.6-sol',
    });
    const providerError = {
      name: 'APIError',
      data: {
        message: 'Too Many Requests',
        statusCode: 429,
      },
    };
    eventSubscribeMock.mockResolvedValue({
      stream: (async function* () {
        yield {
          type: 'session.status' as const,
          properties: {
            sessionID: 'session-1',
            status: {
              type: 'retry' as const,
              attempt: 1,
              message: 'Too Many Requests',
              next: Date.now() + 5_000,
            },
          },
        };
        yield {
          type: 'session.error' as const,
          properties: {
            sessionID: 'session-1',
            error: providerError,
          },
        };
      })(),
    });
    sessionPromptMock.mockReturnValue(new Promise(() => undefined));
    const onProviderRetry = vi.fn();

    const {
      classifyNonTaskInferenceError,
      generateTrackedNonTaskObject,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');

    const result = generateTrackedNonTaskObject({
      surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
      modelRole: 'primary',
      schema: z.object({ answer: z.string() }),
      prompt: 'Answer.',
      onProviderRetry,
    });
    const error = await result.catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      name: 'NonTaskOpenCodePromptError',
      providerError,
    });
    expect(classifyNonTaskInferenceError(error)).toMatchObject({
      reason: 'rate_limited',
      retryable: true,
    });
    expect(onProviderRetry).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt: 1,
        message: 'Too Many Requests',
      }),
    );
    expect(sessionAbortMock).toHaveBeenCalledWith(
      {
        sessionID: 'session-1',
        directory: expect.stringContaining('roomote-non-task-'),
      },
      { signal: expect.any(AbortSignal) },
    );
  });

  it('cancels a waiting model request and the OpenCode session on an external session stop', async () => {
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
    });
    // A provider may be queued without emitting a token or completing the
    // prompt. Cancellation must not depend on either of those events.
    sessionPromptMock.mockReturnValue(new Promise(() => {}));
    const controller = new AbortController();
    const stopped = new Error('Fast session turn stopped by the user.');
    const { generateTrackedNonTaskTextInOpenCodeSession } =
      await import('../non-task-provider-usage.js');
    const result = generateTrackedNonTaskTextInOpenCodeSession(
      { surface: 'fast_agent', prompt: 'Wait for inference.', timeoutMs: null },
      {},
      {
        directory: '/tmp/roomote-fast-native-test',
        tools: { '*': false },
        signal: controller.signal,
      },
    );
    const rejected = expect(result).rejects.toThrow(stopped);
    await vi.waitFor(() => expect(sessionPromptMock).toHaveBeenCalledOnce());
    const promptSignal = sessionPromptMock.mock.calls[0]![1]
      .signal as AbortSignal;
    expect(promptSignal.aborted).toBe(false);
    controller.abort(stopped);
    await rejected;
    expect(promptSignal.aborted).toBe(true);
    expect(sessionAbortMock).toHaveBeenCalledWith(
      { sessionID: 'session-1', directory: '/tmp/roomote-fast-native-test' },
      { signal: expect.any(AbortSignal) },
    );
    expect(sessionPromptMock).toHaveBeenCalledOnce();
  });

  it('does not let stalled session-abort cleanup hide the original prompt failure', async () => {
    vi.useFakeTimers();
    try {
      process.env = {
        ...originalEnv,
        OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
      };
      mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
        R_MODEL: 'openai/gpt-5.6-sol',
      });
      const providerError = {
        name: 'APIError',
        data: { message: 'Upstream connection failed.' },
      };
      eventSubscribeMock.mockResolvedValue({
        stream: (async function* () {
          yield {
            type: 'session.error' as const,
            properties: { sessionID: 'session-1', error: providerError },
          };
        })(),
      });
      sessionPromptMock.mockReturnValue(new Promise(() => undefined));
      sessionAbortMock.mockImplementation(
        (_input, options: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            options.signal.addEventListener(
              'abort',
              () => reject(options.signal.reason),
              { once: true },
            );
          }),
      );

      const { generateTrackedNonTaskObject, NON_TASK_INFERENCE_SURFACES } =
        await import('../non-task-provider-usage.js');
      const result = generateTrackedNonTaskObject({
        surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
        modelRole: 'primary',
        schema: z.object({ answer: z.string() }),
        prompt: 'Answer.',
        onProviderRetry: vi.fn(),
      });
      const resultError = result.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(5_000);

      await expect(resultError).resolves.toMatchObject({
        name: 'NonTaskOpenCodePromptError',
        providerError,
      });
      expect(sessionAbortMock).toHaveBeenCalledWith(
        expect.objectContaining({ sessionID: 'session-1' }),
        { signal: expect.any(AbortSignal) },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases a user-stopped request even when the abort SDK promise ignores its deadline signal', async () => {
    vi.useFakeTimers();
    try {
      mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
        R_MODEL: 'openrouter/openai/gpt-5.4',
      });
      sessionPromptMock.mockReturnValue(new Promise(() => {}));
      sessionAbortMock.mockReturnValue(new Promise(() => {}));
      const controller = new AbortController();
      const stopped = new Error('Fast session turn stopped by the user.');
      const { generateTrackedNonTaskTextInOpenCodeSession } =
        await import('../non-task-provider-usage.js');
      const result = generateTrackedNonTaskTextInOpenCodeSession(
        {
          surface: 'fast_agent',
          prompt: 'Wait for inference.',
          timeoutMs: null,
        },
        {},
        {
          directory: '/tmp/roomote-fast-stalled-abort-test',
          tools: { '*': false },
          signal: controller.signal,
        },
      );
      const settled = vi.fn();
      void result.then(settled, settled);
      await vi.waitFor(() => expect(sessionPromptMock).toHaveBeenCalledOnce());
      controller.abort(stopped);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(sessionAbortMock).toHaveBeenCalledOnce();
      expect(sessionAbortMock.mock.calls[0]![1].signal.aborted).toBe(true);
      expect(settled).toHaveBeenCalledWith(stopped);
      expect(sessionPromptMock).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops OpenCode provider retries at the configured attempt limit', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openai/gpt-5.6-sol',
    });
    eventSubscribeMock.mockResolvedValue({
      stream: (async function* () {
        yield {
          type: 'session.status' as const,
          properties: {
            sessionID: 'session-1',
            status: {
              type: 'retry' as const,
              attempt: 3,
              message: 'Provider retry limit exceeded.',
              next: Date.now() + 4_000,
            },
          },
        };
      })(),
    });
    sessionPromptMock.mockReturnValue(new Promise(() => undefined));
    const onProviderRetry = vi.fn();

    const {
      classifyNonTaskInferenceError,
      generateTrackedNonTaskObject,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');
    const error = await generateTrackedNonTaskObject({
      surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
      modelRole: 'primary',
      schema: z.object({ answer: z.string() }),
      prompt: 'Answer.',
      onProviderRetry,
      maxProviderRetryAttempts: 3,
    }).catch((caught: unknown) => caught);

    expect(onProviderRetry).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: 3 }),
    );
    expect(classifyNonTaskInferenceError(error)).toMatchObject({
      retryable: false,
    });
    expect(sessionAbortMock).toHaveBeenCalledWith(
      {
        sessionID: 'session-1',
        directory: expect.stringContaining('roomote-non-task-'),
      },
      { signal: expect.any(AbortSignal) },
    );
  });

  it('ends an out-of-credits retry loop for a call with no callbacks', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openai/gpt-5.6-sol',
    });
    eventSubscribeMock.mockResolvedValue({
      stream: (async function* () {
        yield {
          type: 'session.status' as const,
          properties: {
            sessionID: 'session-1',
            status: {
              type: 'retry' as const,
              attempt: 1,
              message: 'The usage limit has been reached',
              next: Date.now() + 2_000,
            },
          },
        };
      })(),
    });
    sessionPromptMock.mockReturnValue(new Promise(() => undefined));

    const {
      classifyNonTaskInferenceError,
      generateTrackedNonTaskObject,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');
    // Helper calls such as routing and titles pass no retry or UI callbacks,
    // and must still fail fast instead of sitting through OpenCode's backoff.
    const error = await generateTrackedNonTaskObject({
      surface: NON_TASK_INFERENCE_SURFACES.routerTaskRouting,
      modelRole: 'primary',
      schema: z.object({ answer: z.string() }),
      prompt: 'Answer.',
      timeoutMs: 1_000,
    }).catch((caught: unknown) => caught);

    expect(classifyNonTaskInferenceError(error)).toMatchObject({
      reason: 'insufficient_credits',
      retryable: false,
    });
    expect(sessionAbortMock).toHaveBeenCalledWith(
      {
        sessionID: 'session-1',
        directory: expect.stringContaining('roomote-non-task-'),
      },
      { signal: expect.any(AbortSignal) },
    );
  });

  it.each([
    ['ChatGPT subscription', 'The usage limit has been reached'],
    [
      'OpenAI API',
      'You exceeded your current quota, please check your plan and billing details. For more information on this error, read the docs: https://platform.openai.com/docs/guides/error-codes/api-errors.',
    ],
    [
      'Anthropic',
      "You have reached your API usage limits: your organization has crossed its monthly API usage threshold, set based on your organization's API tier. You will regain access on 2026-10-01 at 00:00 UTC.",
    ],
  ])(
    'ends the prompt instead of retrying when the %s account is out of credits',
    async (_provider, retryMessage) => {
      process.env = {
        ...originalEnv,
        OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
      };
      mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
        R_MODEL: 'openai/gpt-5.6-sol',
      });
      // OpenCode retries these as rate limits; its status carries only the
      // provider message, with no status code or body.
      eventSubscribeMock.mockResolvedValue({
        stream: (async function* () {
          yield {
            type: 'session.status' as const,
            properties: {
              sessionID: 'session-1',
              status: {
                type: 'retry' as const,
                attempt: 1,
                message: retryMessage,
                next: Date.now() + 2_000,
              },
            },
          };
        })(),
      });
      sessionPromptMock.mockReturnValue(new Promise(() => undefined));
      const onProviderRetry = vi.fn();

      const {
        classifyNonTaskInferenceError,
        generateTrackedNonTaskObject,
        NON_TASK_INFERENCE_SURFACES,
      } = await import('../non-task-provider-usage.js');
      const error = await generateTrackedNonTaskObject({
        surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
        modelRole: 'primary',
        schema: z.object({ answer: z.string() }),
        prompt: 'Answer.',
        onProviderRetry,
        maxProviderRetryAttempts: 3,
      }).catch((caught: unknown) => caught);

      expect(onProviderRetry).not.toHaveBeenCalled();
      expect(classifyNonTaskInferenceError(error)).toEqual({
        message:
          'The inference provider account does not have enough credits or quota.',
        reason: 'insufficient_credits',
        retryable: false,
      });
      // OpenCode's own backoff loop is cancelled, not left running.
      expect(sessionAbortMock).toHaveBeenCalledWith(
        {
          sessionID: 'session-1',
          directory: expect.stringContaining('roomote-non-task-'),
        },
        { signal: expect.any(AbortSignal) },
      );
    },
  );

  it.each([
    [
      'a ChatGPT subscription usage limit sent as a retryable 429',
      {
        name: 'APIError',
        data: {
          message: 'The usage limit has been reached',
          statusCode: 429,
          isRetryable: true,
          responseBody: JSON.stringify({
            error: {
              type: 'usage_limit_reached',
              message: 'The usage limit has been reached',
              plan_type: 'plus',
              resets_in_seconds: 7_200,
            },
          }),
        },
      },
    ],
    [
      'an OpenAI insufficient_quota 429',
      {
        name: 'APIError',
        data: {
          message:
            'You exceeded your current quota, please check your plan and billing details.',
          statusCode: 429,
          isRetryable: true,
          responseBody: JSON.stringify({
            error: {
              message:
                'You exceeded your current quota, please check your plan and billing details.',
              type: 'insufficient_quota',
              param: null,
              code: 'insufficient_quota',
            },
          }),
        },
      },
    ],
    [
      'an Anthropic credit balance 400 marked non-retryable',
      {
        name: 'APIError',
        data: {
          message:
            'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
          statusCode: 400,
          isRetryable: false,
        },
      },
    ],
    [
      'an OpenRouter credits 402 marked non-retryable',
      {
        name: 'APIError',
        data: {
          message: 'This request requires more credits, or fewer max_tokens.',
          statusCode: 402,
          isRetryable: false,
          responseBody: JSON.stringify({
            error: {
              code: 402,
              message:
                'This request requires more credits, or fewer max_tokens.',
              metadata: { limit_source: 'openrouter_credits' },
            },
          }),
        },
      },
    ],
    [
      "OpenCode's retry cap for a usage-limit retry",
      {
        name: 'APIError',
        data: {
          message: 'The usage limit has been reached',
          isRetryable: false,
        },
      },
    ],
  ])('classifies %s as exhausted credits', async (_label, providerError) => {
    const { classifyNonTaskInferenceError } =
      await import('../non-task-provider-usage.js');

    // Exhausted credits must not earn the generic provider rejection's
    // fresh-session retry, nor the rate limit's backoff.
    expect(classifyNonTaskInferenceError(providerError)).toEqual({
      message:
        'The inference provider account does not have enough credits or quota.',
      reason: 'insufficient_credits',
      retryable: false,
    });
  });

  it.each([
    [
      'a plain 429 rate limit',
      {
        name: 'APIError',
        data: {
          message: 'Rate limit reached for gpt-5.5. Please try again in 11s.',
          statusCode: 429,
          isRetryable: true,
          responseBody: JSON.stringify({
            error: { type: 'tokens', code: 'rate_limit_exceeded' },
          }),
        },
      },
      { reason: 'rate_limited', retryable: true },
    ],
    [
      "a Gemini per-minute quota 429 that reuses OpenAI's wording",
      {
        name: 'APIError',
        data: {
          message:
            'You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.',
          statusCode: 429,
          isRetryable: true,
        },
      },
      { reason: 'rate_limited', retryable: true },
    ],
    [
      "OpenRouter's temporary in-flight budget 402",
      {
        name: 'APIError',
        data: {
          message:
            'This request would exceed your available credits given your current in-flight requests.',
          statusCode: 402,
          responseBody: JSON.stringify({
            error: {
              code: 402,
              metadata: {
                reason: 'in_flight_budget_exhausted',
                limit_source: 'openrouter_in_flight_budget',
              },
            },
          }),
        },
      },
      { reason: 'provider_error', retryable: false },
    ],
  ])(
    'keeps %s out of the exhausted-credits class',
    async (_label, providerError, expected) => {
      const { classifyNonTaskInferenceError } =
        await import('../non-task-provider-usage.js');

      expect(classifyNonTaskInferenceError(providerError)).toMatchObject(
        expected,
      );
    },
  );

  it.each(['prompt_result', 'session_event'] as const)(
    'preserves and classifies a gateway block when %s settles first',
    async (settlement) => {
      process.env = {
        ...originalEnv,
        OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
      };
      mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
        R_MODEL: 'openai/gpt-5.6-sol',
      });
      const providerError = {
        name: 'APIError',
        data: {
          message:
            'Forbidden: request was blocked by a gateway or proxy. You may not have permission to access this resource.',
          statusCode: 403,
          responseBody: '<html><title>Forbidden</title></html>',
        },
      };
      eventSubscribeMock.mockResolvedValue({
        stream:
          settlement === 'session_event'
            ? (async function* () {
                yield {
                  type: 'session.error' as const,
                  properties: { sessionID: 'session-1', error: providerError },
                };
              })()
            : [],
      });
      sessionPromptMock.mockImplementation(() =>
        settlement === 'prompt_result'
          ? Promise.resolve({
              data: { info: { error: providerError }, parts: [] },
              error: undefined,
            })
          : new Promise(() => undefined),
      );

      const {
        classifyNonTaskInferenceError,
        generateTrackedNonTaskObject,
        NON_TASK_INFERENCE_SURFACES,
      } = await import('../non-task-provider-usage.js');
      const result = generateTrackedNonTaskObject({
        surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
        modelRole: 'primary',
        schema: z.object({ answer: z.string() }),
        prompt: 'Answer.',
        onProviderRetry: vi.fn(),
      });

      const error = await result.catch((caught: unknown) => caught);
      expect(error).toMatchObject({
        name: 'NonTaskOpenCodePromptError',
        providerError,
      });
      expect(classifyNonTaskInferenceError(error)).toEqual({
        message: 'The inference provider gateway blocked the request.',
        reason: 'gateway_blocked',
        retryable: true,
      });
      expect(sessionAbortMock).toHaveBeenCalledWith(
        {
          sessionID: 'session-1',
          directory: expect.stringContaining('roomote-non-task-'),
        },
        { signal: expect.any(AbortSignal) },
      );
    },
  );

  it('keeps named terminal OpenCode errors out of outer retry loops', async () => {
    const { classifyNonTaskInferenceError } =
      await import('../non-task-provider-usage.js');

    for (const [providerError, expectedReason] of [
      [
        {
          name: 'ProviderAuthError',
          data: { providerID: 'openai', message: 'No API key found' },
        },
        'invalid_credentials',
      ],
      [
        {
          name: 'ContextOverflowError',
          data: { message: 'Input exceeds the context window' },
        },
        'provider_error',
      ],
      [
        {
          name: 'ContentFilterError',
          data: { message: 'The response was blocked' },
        },
        'content_filter',
      ],
      [
        {
          name: 'MessageOutputLengthError',
          data: {},
        },
        'provider_error',
      ],
    ] as const) {
      expect(classifyNonTaskInferenceError(providerError)).toMatchObject({
        reason: expectedReason,
        retryable: false,
      });
    }
  });

  it('recognizes content filter errors across provider SDK shapes', async () => {
    const { classifyNonTaskInferenceError } =
      await import('../non-task-provider-usage.js');

    for (const providerError of [
      {
        type: 'ContentFilterError',
        message: 'The response was blocked',
      },
      {
        name: 'APIError',
        data: {
          message: "The response was blocked by the provider's content filter",
        },
      },
      new Error(
        "ContentFilterError: The response was blocked by the provider's content filter",
      ),
    ]) {
      expect(classifyNonTaskInferenceError(providerError)).toEqual({
        message:
          'The inference provider blocked the response with its content filter.',
        reason: 'content_filter',
        retryable: false,
      });
    }
  });

  it('keeps explicitly non-retryable provider errors out of outer retries', async () => {
    const { classifyNonTaskInferenceError } =
      await import('../non-task-provider-usage.js');

    expect(
      classifyNonTaskInferenceError({
        name: 'APIError',
        data: {
          message: 'Too Many Requests',
          statusCode: 429,
          isRetryable: false,
        },
      }),
    ).toMatchObject({ retryable: false });
  });

  it.each(['fetch failed', 'request terminated'])(
    'classifies a wrapped fetch reset with root message %j',
    async (message) => {
      const { classifyNonTaskInferenceError } =
        await import('../non-task-provider-usage.js');
      const reset = Object.assign(new Error('read ECONNRESET'), {
        code: 'ECONNRESET',
      });
      const error = new TypeError(message, { cause: reset });

      expect(classifyNonTaskInferenceError(error)).toEqual({
        message: 'Roomote could not reach the inference provider endpoint.',
        reason: 'endpoint_unreachable',
        retryable: true,
      });
    },
  );

  it.each([
    [{ statusCode: ' 429 ', status: 401 }, 'rate_limited', true],
    [
      { statusCode: 'invalid', status: 402, code: 401 },
      'insufficient_credits',
      false,
    ],
    [{ statusCode: 399, status: 600, code: '404' }, 'model_unavailable', false],
    [{ statusCode: 401.5, status: '0401', code: 429 }, 'rate_limited', true],
    [{ extra: '[{"code":"401"}]' }, 'invalid_credentials', false],
    [
      { a: { nested: { status: 401 } }, b: { status: 429 } },
      'rate_limited',
      true,
    ],
    [{ status: 429, extra: { isRetryable: false } }, 'provider_error', false],
    [{ status: 429, isRetryable: 'false' }, 'rate_limited', true],
    [{ status: 429, isRetryable: 0 }, 'rate_limited', true],
    [
      { status: 401, isRetryable: false, extra: 'CONTENT_FILTER' },
      'content_filter',
      false,
    ],
    [
      new Error('{"statusCode":418,"isRetryable":false}'),
      'provider_error',
      true,
    ],
    [{ error: new Error('ContentFilterError') }, 'content_filter', false],
  ])(
    'preserves classification policy for %j',
    async (error, reason, retryable) => {
      const { classifyNonTaskInferenceError } =
        await import('../non-task-provider-usage.js');
      expect(classifyNonTaskInferenceError(error)).toMatchObject({
        reason,
        retryable,
      });
    },
  );

  it('continues observing provider errors when retry reporting fails', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openai/gpt-5.6-sol',
    });
    const providerError = {
      name: 'APIError',
      data: { message: 'Unauthorized', statusCode: 401 },
    };
    eventSubscribeMock.mockResolvedValue({
      stream: (async function* () {
        yield {
          type: 'session.status' as const,
          properties: {
            sessionID: 'session-1',
            status: {
              type: 'retry' as const,
              attempt: 1,
              message: 'Retrying',
              next: Date.now() + 1_000,
            },
          },
        };
        yield {
          type: 'session.error' as const,
          properties: { sessionID: 'session-1', error: providerError },
        };
      })(),
    });
    sessionPromptMock.mockReturnValue(new Promise(() => undefined));

    const { generateTrackedNonTaskObject, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskObject({
        surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
        modelRole: 'primary',
        schema: z.object({ answer: z.string() }),
        prompt: 'Answer.',
        onProviderRetry: vi.fn().mockRejectedValue(new Error('Slack failed')),
      }),
    ).rejects.toMatchObject({
      name: 'NonTaskOpenCodePromptError',
      providerError,
    });
  });

  it('returns the joined text parts from a plain SDK prompt', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
      R_SMALL_MODEL: 'openrouter/openai/gpt-5.4',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: { error: null },
        parts: [
          { type: 'text', text: 'clean answer' },
          { type: 'tool', tool: 'read', state: { status: 'completed' } },
        ],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');

    const result = await generateTrackedNonTaskText({
      surface: NON_TASK_INFERENCE_SURFACES.taskSummaryGeneration,
      system: 'You summarize.',
      prompt: 'Summarize the change.',
    });

    expect(result).toBe('clean answer');
    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionID: 'session-1',
        directory: expect.stringContaining('roomote-non-task-'),
        model: {
          providerID: 'openrouter',
          modelID: 'openai/gpt-5.4',
        },
        system: 'You summarize.',
        parts: [
          {
            type: 'text',
            text: 'Summarize the change.',
          },
        ],
      }),
      expect.objectContaining({
        signal: expect.any(AbortSignal),
      }),
    );
    // Plain-text calls never send a structured-output format.
    expect(sessionPromptMock.mock.calls[0]?.[0]).not.toHaveProperty('format');
  });

  it('uses the deployment primary model for text when requested', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
      R_SMALL_MODEL: 'openrouter/openai/gpt-5.4',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: { error: null },
        parts: [{ type: 'text', text: 'primary answer' }],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');

    const result = await generateTrackedNonTaskText({
      surface: NON_TASK_INFERENCE_SURFACES.fastAgentQuestionAnswering,
      modelRole: 'primary',
      prompt: 'Answer.',
    });

    expect(result).toBe('primary answer');
    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          providerID: 'openrouter',
          modelID: 'z-ai/glm-5.2',
        },
      }),
      expect.any(Object),
    );
  });

  it('addresses Mantle GPT helper models by their runtime provider id', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
      // The dashboard saves Mantle GPT helper models under `bedrock-mantle/`;
      // the runtime provider that actually serves them (and that the helper
      // server's config registers) is `bedrock-mantle-openai`.
      R_SMALL_MODEL: 'bedrock-mantle/openai.gpt-5.6-luna',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: { error: null },
        parts: [{ type: 'text', text: 'routed' }],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');

    await generateTrackedNonTaskText({
      surface: NON_TASK_INFERENCE_SURFACES.routerTaskRouting,
      prompt: 'Choose a workspace.',
    });

    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          providerID: 'bedrock-mantle-openai',
          modelID: 'openai.gpt-5.6-luna',
        },
      }),
      expect.any(Object),
    );
  });

  it('registers an explicit Bedrock model on the helper server it leases', async () => {
    process.env = {
      ...originalEnv,
    };
    // The deployment's role models do not include the explicit model — its
    // provider registration must come from the explicit model itself.
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
      AWS_REGION: 'us-east-1',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: { error: null },
        parts: [{ type: 'text', text: 'ok' }],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');

    await generateTrackedNonTaskText({
      surface: NON_TASK_INFERENCE_SURFACES.routerTaskRouting,
      model: 'bedrock-mantle/openai.gpt-5.6-luna',
      prompt: 'Choose a workspace.',
    });

    const spawnEnv = spawnMock.mock.calls[0]?.[2]?.env as
      | NodeJS.ProcessEnv
      | undefined;
    const spawnedConfig = JSON.parse(
      spawnEnv?.OPENCODE_CONFIG_CONTENT ?? '{}',
    ) as {
      provider?: Record<string, unknown>;
    };

    expect(spawnedConfig.provider).toMatchObject({
      'bedrock-mantle-openai': {
        models: {
          'openai.gpt-5.6-luna': { name: 'openai.gpt-5.6-luna' },
        },
      },
    });
    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          providerID: 'bedrock-mantle-openai',
          modelID: 'openai.gpt-5.6-luna',
        },
      }),
      expect.any(Object),
    );
  });

  it('uses an audio-capable configured model for native file prompts', async () => {
    process.env = { ...originalEnv };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.6-terra',
      R_SMALL_MODEL: 'openrouter/google/gemini-3.6-flash',
      R_VISION_MODEL: 'openrouter/google/gemini-3.6-flash',
      R_AUDIO_VIDEO_MODEL: 'openrouter/google/gemini-3.6-flash',
      R_AUDIO_VIDEO_MODEL_REASONING_EFFORT: 'low',
      OPENROUTER_API_KEY: 'test-key',
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        model: 'openrouter/openai/gpt-5.6-terra',
        small_model: 'openrouter/google/gemini-3.6-flash',
        provider: {
          openrouter: {
            options: { apiKey: '{env:OPENROUTER_API_KEY}' },
            models: {
              'google/gemini-3.6-flash': {
                name: 'Gemini audio',
                options: {
                  reasoning: { effort: 'high' },
                  temperature: 0.2,
                },
              },
            },
          },
        },
      }),
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'openrouter',
            models: {
              'openai/gpt-5.6-terra': {
                capabilities: {
                  input: { audio: false },
                  output: { text: true },
                },
              },
              'google/gemini-3.6-flash': {
                capabilities: {
                  input: { audio: true },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: { error: null },
        parts: [{ type: 'text', text: 'Deploy the fix.' }],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');
    const result = await generateTrackedNonTaskText({
      surface: NON_TASK_INFERENCE_SURFACES.chatAudioTranscription,
      prompt: 'Transcribe the audio.',
      requiredInputModality: 'audio',
      files: [
        {
          mime: 'audio/mp4',
          filename: 'clip.m4a',
          url: 'data:audio/mp4;base64,YXVkaW8=',
        },
      ],
    });

    expect(result).toBe('Deploy the fix.');
    expect(configProvidersMock).toHaveBeenCalledWith({
      directory: expect.stringContaining('roomote-non-task-'),
    });
    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          providerID: 'openrouter',
          modelID: 'google/gemini-3.6-flash',
        },
        parts: [
          { type: 'text', text: 'Transcribe the audio.' },
          {
            type: 'file',
            mime: 'audio/mp4',
            filename: 'clip.m4a',
            url: 'data:audio/mp4;base64,YXVkaW8=',
          },
        ],
      }),
      expect.anything(),
    );
    expect(
      JSON.parse(
        spawnMock.mock.calls.at(-1)?.[2]?.env?.OPENCODE_CONFIG_CONTENT ?? '{}',
      ),
    ).toMatchObject({
      provider: {
        openrouter: {
          models: {
            'google/gemini-3.6-flash': {
              name: 'Gemini audio',
              options: {
                reasoning: { effort: 'low' },
                temperature: 0.2,
              },
            },
          },
        },
      },
    });
  });

  it('applies the task audio/video model and reasoning overrides to audio attachments', async () => {
    process.env = { ...originalEnv };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/text-primary',
      R_AUDIO_VIDEO_MODEL: 'openrouter/google/gemini-deployment',
      OPENROUTER_API_KEY: 'test-key',
      OPENCODE_CONFIG_CONTENT: '',
    });
    mockTaskRunFindFirst.mockResolvedValueOnce({
      payload: {
        modelRoleOverrides: {
          audioVideo: {
            model: 'openrouter/google/gemini-task',
            reasoningEffort: 'high',
          },
        },
      },
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'openrouter',
            models: {
              'openai/text-primary': {
                capabilities: {
                  input: { audio: false },
                  output: { text: true },
                },
              },
              'google/gemini-deployment': {
                capabilities: {
                  input: { audio: false },
                  output: { text: true },
                },
              },
              'google/gemini-task': {
                capabilities: {
                  input: { audio: true },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: { error: null },
        parts: [{ type: 'text', text: 'Transcribed using the task model.' }],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');
    const result = await generateTrackedNonTaskText({
      surface: NON_TASK_INFERENCE_SURFACES.chatAudioTranscription,
      taskId: 'task-with-audio-override',
      prompt: 'Transcribe the audio.',
      requiredInputModality: 'audio',
    });

    expect(result).toBe('Transcribed using the task model.');
    expect(mockTaskRunFindFirst).toHaveBeenCalledWith({
      where: {
        type: 'eq',
        column: 'taskRuns.taskId',
        value: 'task-with-audio-override',
      },
      orderBy: { type: 'desc', column: 'taskRuns.id' },
      columns: { payload: true },
    });
    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: { providerID: 'openrouter', modelID: 'google/gemini-task' },
      }),
      expect.anything(),
    );
    expect(
      JSON.parse(
        spawnMock.mock.calls.at(-1)?.[2]?.env?.OPENCODE_CONFIG_CONTENT ?? '{}',
      ),
    ).toMatchObject({
      provider: {
        openrouter: {
          models: {
            'google/gemini-task': {
              options: { reasoning: { effort: 'high' } },
            },
          },
        },
      },
    });
  });

  it('uses the configured audio/video fallback after a deployment media provider failure', async () => {
    process.env = { ...originalEnv };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/text-primary',
      R_SMALL_MODEL: 'openrouter/openai/text-helper',
      R_SMALL_MODEL_FALLBACK: 'openrouter/openai/wrong-fallback',
      R_AUDIO_VIDEO_MODEL: 'openrouter/google/gemini-media-primary',
      R_AUDIO_VIDEO_MODEL_FALLBACK: 'openrouter/google/gemini-media-backup',
      R_AUDIO_VIDEO_MODEL_FALLBACK_REASONING_EFFORT: 'low',
      OPENROUTER_API_KEY: 'test-key',
      OPENCODE_CONFIG_CONTENT: '',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'openrouter',
            models: {
              'google/gemini-media-primary': {
                capabilities: {
                  input: { audio: true },
                  output: { text: true },
                },
              },
              'google/gemini-media-backup': {
                capabilities: {
                  input: { audio: true },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });
    sessionPromptMock
      .mockResolvedValueOnce({
        data: {
          info: {
            error: {
              name: 'APIError',
              data: { statusCode: 401, message: 'Invalid API key' },
            },
          },
          parts: [],
        },
        error: undefined,
      })
      .mockResolvedValueOnce({
        data: {
          info: { error: null },
          parts: [{ type: 'text', text: 'Fallback transcription.' }],
        },
        error: undefined,
      });

    const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');
    await expect(
      generateTrackedNonTaskText({
        surface: NON_TASK_INFERENCE_SURFACES.chatAudioTranscription,
        prompt: 'Transcribe the audio.',
        requiredInputModality: 'audio',
      }),
    ).resolves.toBe('Fallback transcription.');
    expect(
      sessionPromptMock.mock.calls.map(([request]) => request.model),
    ).toEqual([
      {
        providerID: 'openrouter',
        modelID: 'google/gemini-media-primary',
      },
      {
        providerID: 'openrouter',
        modelID: 'google/gemini-media-backup',
      },
    ]);
    expect(mockResolveEffectiveModelRuntimeEnv).toHaveBeenLastCalledWith({
      runtimeEnv: expect.objectContaining({
        R_MODEL: 'openrouter/google/gemini-media-backup',
        R_MODEL_REASONING_EFFORT: 'low',
      }),
    });
  });

  it.each([
    {
      modality: 'audio' as const,
      initialModel: 'openai/text-primary',
    },
    {
      modality: 'video' as const,
      initialModel: 'openai/text-primary',
    },
  ])(
    'uses the audio/video fallback for inherited $modality processing',
    async ({ modality, initialModel }) => {
      process.env = { ...originalEnv };
      mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
        R_MODEL: 'openrouter/openai/text-primary',
        R_SMALL_MODEL: 'openrouter/google/gemini-helper',
        R_SMALL_MODEL_FALLBACK: 'openrouter/google/gemini-helper-backup',
        R_SMALL_MODEL_FALLBACK_REASONING_EFFORT: 'low',
        R_AUDIO_VIDEO_MODEL_FALLBACK: 'openrouter/google/gemini-media-backup',
        R_AUDIO_VIDEO_MODEL_FALLBACK_REASONING_EFFORT: 'low',
        R_VISION_MODEL: 'openrouter/google/gemini-vision',
        OPENROUTER_API_KEY: 'test-key',
        OPENCODE_CONFIG_CONTENT: '',
      });
      configProvidersMock.mockResolvedValue({
        data: {
          providers: [
            {
              id: 'openrouter',
              models: {
                'openai/text-primary': {
                  capabilities: {
                    input: { [modality]: true },
                    output: { text: true },
                  },
                },
                'google/gemini-media-backup': {
                  capabilities: {
                    input: { [modality]: true },
                    output: { text: true },
                  },
                },
                'google/gemini-helper': {
                  capabilities: {
                    input: { [modality]: true },
                    output: { text: true },
                  },
                },
                'google/gemini-vision': {
                  capabilities: {
                    input: { [modality]: true },
                    output: { text: true },
                  },
                },
                'google/gemini-helper-backup': {
                  capabilities: {
                    input: { [modality]: true },
                    output: { text: true },
                  },
                },
              },
            },
          ],
          default: {},
        },
        error: undefined,
      });
      sessionPromptMock
        .mockResolvedValueOnce({
          data: {
            info: {
              error: {
                name: 'APIError',
                data: { statusCode: 401, message: 'Invalid API key' },
              },
            },
            parts: [],
          },
          error: undefined,
        })
        .mockResolvedValueOnce({
          data: {
            info: { error: null },
            parts: [{ type: 'text', text: 'Fallback media response.' }],
          },
          error: undefined,
        });

      const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
        await import('../non-task-provider-usage.js');
      await expect(
        generateTrackedNonTaskText({
          surface:
            modality === 'audio'
              ? NON_TASK_INFERENCE_SURFACES.chatAudioTranscription
              : NON_TASK_INFERENCE_SURFACES.chatVideoDescription,
          prompt: 'Read the attachment.',
          requiredInputModality: modality,
        }),
      ).resolves.toBe('Fallback media response.');
      expect(
        sessionPromptMock.mock.calls.map(([request]) => request.model),
      ).toEqual([
        { providerID: 'openrouter', modelID: initialModel },
        {
          providerID: 'openrouter',
          modelID: 'google/gemini-media-backup',
        },
      ]);
      expect(mockResolveEffectiveModelRuntimeEnv).toHaveBeenLastCalledWith({
        runtimeEnv: expect.objectContaining({
          R_MODEL: 'openrouter/google/gemini-media-backup',
          R_MODEL_REASONING_EFFORT: 'low',
        }),
      });
    },
  );

  it.each([
    {
      role: 'Audio and video model',
      runtimeEnv: {
        R_MODEL: 'openrouter/openai/text-primary',
        R_SMALL_MODEL: 'openrouter/openai/text-small',
        R_AUDIO_VIDEO_MODEL: 'openrouter/google/gemini-primary',
        R_AUDIO_VIDEO_MODEL_REASONING_EFFORT: 'low',
      },
      selectedModel: 'google/gemini-primary',
    },
    {
      role: 'audioVideo',
      runtimeEnv: {
        R_MODEL: 'openrouter/openai/text-primary',
        R_SMALL_MODEL: 'openrouter/openai/text-small',
        R_AUDIO_VIDEO_MODEL: 'openrouter/google/gemini-vision',
        R_AUDIO_VIDEO_MODEL_REASONING_EFFORT: 'low',
      },
      selectedModel: 'google/gemini-vision',
    },
  ])(
    'applies audio reasoning only to the selected $role model',
    async ({ runtimeEnv, selectedModel }) => {
      process.env = { ...originalEnv };
      mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
        ...runtimeEnv,
        OPENROUTER_API_KEY: 'test-key',
        OPENCODE_CONFIG_CONTENT: '',
      });
      configProvidersMock.mockResolvedValue({
        data: {
          providers: [
            {
              id: 'openrouter',
              models: Object.fromEntries(
                Object.values(runtimeEnv).map((model) => [
                  model.slice('openrouter/'.length),
                  {
                    capabilities: {
                      input: { audio: model.endsWith(selectedModel) },
                      output: { text: true },
                    },
                  },
                ]),
              ),
            },
          ],
          default: {},
        },
        error: undefined,
      });
      sessionPromptMock.mockResolvedValue({
        data: {
          info: { error: null },
          parts: [{ type: 'text', text: 'Deploy the fix.' }],
        },
        error: undefined,
      });

      const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
        await import('../non-task-provider-usage.js');
      await generateTrackedNonTaskText({
        surface: NON_TASK_INFERENCE_SURFACES.chatAudioTranscription,
        prompt: 'Transcribe the audio.',
        requiredInputModality: 'audio',
      });

      expect(sessionPromptMock).toHaveBeenCalledWith(
        expect.objectContaining({
          model: { providerID: 'openrouter', modelID: selectedModel },
        }),
        expect.anything(),
      );
      expect(
        JSON.parse(
          spawnMock.mock.calls.at(-1)?.[2]?.env?.OPENCODE_CONFIG_CONTENT ??
            '{}',
        ),
      ).toMatchObject({
        provider: {
          openrouter: {
            models: {
              [selectedModel]: {
                options: { reasoning: { effort: 'low' } },
              },
            },
          },
        },
      });
    },
  );

  it('uses only the configured Audio and video model for video prompts', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.6-terra',
      R_SMALL_MODEL: 'openrouter/google/gemini-3.6-flash',
      R_VISION_MODEL: 'openrouter/google/gemini-3.6-flash',
      R_AUDIO_VIDEO_MODEL: 'openrouter/google/gemini-3.6-pro',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'openrouter',
            models: {
              'openai/gpt-5.6-terra': {
                capabilities: {
                  input: { video: false },
                  output: { text: true },
                },
              },
              'google/gemini-3.6-flash': {
                capabilities: {
                  input: { video: true },
                  output: { text: true },
                },
              },
              'google/gemini-3.6-pro': {
                capabilities: {
                  input: { video: true },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: { error: null },
        parts: [{ type: 'text', text: 'The save request fails.' }],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');
    await generateTrackedNonTaskText({
      surface: NON_TASK_INFERENCE_SURFACES.chatVideoDescription,
      prompt: 'Describe the video.',
      requiredInputModality: 'video',
      files: [
        {
          mime: 'video/mp4',
          url: 'data:video/mp4;base64,dmlkZW8=',
        },
      ],
    });

    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          providerID: 'openrouter',
          modelID: 'google/gemini-3.6-pro',
        },
      }),
      expect.anything(),
    );
  });

  it.each([
    {
      modality: 'audio' as const,
      preferredModel: 'openai/text-coding',
    },
    {
      modality: 'video' as const,
      preferredModel: 'openai/text-coding',
    },
  ])(
    'inherits the coding model for $modality when the Audio and video model is unset',
    async ({ modality, preferredModel }) => {
      process.env = { ...originalEnv };
      mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
        R_MODEL: 'openrouter/openai/text-coding',
        R_SMALL_MODEL: 'openrouter/google/gemini-helper',
        R_VISION_MODEL: 'openrouter/google/gemini-vision',
      });
      configProvidersMock.mockResolvedValue({
        data: {
          providers: [
            {
              id: 'openrouter',
              models: {
                'openai/text-coding': {
                  capabilities: {
                    input: { [modality]: true },
                    output: { text: true },
                  },
                },
                'google/gemini-helper': {
                  capabilities: {
                    input: { [modality]: true },
                    output: { text: true },
                  },
                },
                'google/gemini-vision': {
                  capabilities: {
                    input: { [modality]: true },
                    output: { text: true },
                  },
                },
              },
            },
          ],
          default: {},
        },
        error: undefined,
      });
      sessionPromptMock.mockResolvedValue({
        data: {
          info: { error: null },
          parts: [{ type: 'text', text: 'Attachment understood.' }],
        },
        error: undefined,
      });

      const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
        await import('../non-task-provider-usage.js');
      await expect(
        generateTrackedNonTaskText({
          surface:
            modality === 'audio'
              ? NON_TASK_INFERENCE_SURFACES.chatAudioTranscription
              : NON_TASK_INFERENCE_SURFACES.chatVideoDescription,
          prompt: 'Read the attachment.',
          requiredInputModality: modality,
        }),
      ).resolves.toBe('Attachment understood.');
      expect(sessionPromptMock).toHaveBeenCalledWith(
        expect.objectContaining({
          model: { providerID: 'openrouter', modelID: preferredModel },
        }),
        expect.anything(),
      );
    },
  );

  it.each(['audio', 'video'] as const)(
    'reports unsupported inherited %s instead of selecting a capable helper or vision model',
    async (modality) => {
      process.env = { ...originalEnv };
      mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
        R_MODEL: 'openrouter/openai/text-coding',
        R_SMALL_MODEL: 'openrouter/google/gemini-helper',
        R_VISION_MODEL: 'openrouter/google/gemini-vision',
      });
      configProvidersMock.mockResolvedValue({
        data: {
          providers: [
            {
              id: 'openrouter',
              models: Object.fromEntries(
                [
                  'openai/text-coding',
                  'google/gemini-helper',
                  'google/gemini-vision',
                ].map((model) => [
                  model,
                  {
                    capabilities: {
                      input: { [modality]: model !== 'openai/text-coding' },
                      output: { text: true },
                    },
                  },
                ]),
              ),
            },
          ],
          default: {},
        },
        error: undefined,
      });
      const {
        generateTrackedNonTaskText,
        resolveNonTaskInputModalityDelivery,
        NON_TASK_INFERENCE_SURFACES,
      } = await import('../non-task-provider-usage.js');
      await expect(
        generateTrackedNonTaskText({
          surface:
            modality === 'audio'
              ? NON_TASK_INFERENCE_SURFACES.chatAudioTranscription
              : NON_TASK_INFERENCE_SURFACES.chatVideoDescription,
          prompt: 'Read the attachment.',
          requiredInputModality: modality,
        }),
      ).rejects.toMatchObject({
        modality,
        modelName: 'openrouter/openai/text-coding',
      });
      await expect(
        resolveNonTaskInputModalityDelivery({ modality }),
      ).rejects.toMatchObject({
        modality,
        modelName: 'openrouter/openai/text-coding',
      });
      expect(sessionPromptMock).not.toHaveBeenCalled();
    },
  );

  it('uses inherited coding audio processing for Fast sessions instead of the orchestration or helper model', async () => {
    process.env = { ...originalEnv };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/text-coding',
      R_ORCHESTRATION_MODEL: 'openrouter/google/gemini-session',
      R_SMALL_MODEL: 'openrouter/google/gemini-helper',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'openrouter',
            models: {
              'openai/text-coding': {
                capabilities: {
                  input: { audio: true },
                  output: { text: true },
                },
              },
              'google/gemini-session': {
                capabilities: {
                  input: { audio: true },
                  output: { text: true },
                },
              },
              'google/gemini-helper': {
                capabilities: {
                  input: { audio: true },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });

    const { resolveNonTaskInputModalityDelivery } =
      await import('../non-task-provider-usage.js');
    await expect(
      resolveNonTaskInputModalityDelivery({
        modality: 'audio',
        modelRole: 'orchestration',
      }),
    ).resolves.toEqual({
      delivery: 'helper',
      model: 'openrouter/google/gemini-session',
      helperModel: 'openrouter/openai/text-coding',
    });
  });

  it('does not fall back to Vision or helper when the selected media model lacks audio', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.6-terra',
      R_SMALL_MODEL: 'openrouter/google/gemini-audio-helper',
      R_VISION_MODEL: 'openrouter/google/gemini-audio-helper',
      R_AUDIO_VIDEO_MODEL: 'openrouter/openai/gpt-5.6-terra',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'openrouter',
            models: {
              'openai/gpt-5.6-terra': {
                capabilities: {
                  input: { audio: false },
                  output: { text: true },
                },
              },
              'google/gemini-audio-helper': {
                capabilities: {
                  input: { audio: true },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });

    const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskText({
        surface: NON_TASK_INFERENCE_SURFACES.chatAudioTranscription,
        prompt: 'Transcribe the audio.',
        requiredInputModality: 'audio',
      }),
    ).rejects.toMatchObject({
      name: 'NonTaskInputModalityUnsupportedError',
      message: expect.stringMatching(
        /Audio and video model.*(?:GPT 5\.6 Terra|gpt-5\.6-terra).*Settings > Models > Audio and video model/u,
      ),
    });
    expect(configProvidersMock).toHaveBeenCalled();
    expect(sessionPromptMock).not.toHaveBeenCalled();
  });

  it('does not use the helper or Vision model as a video fallback when the media model lacks video input', async () => {
    process.env = { ...originalEnv };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-6-luna',
      R_SMALL_MODEL: 'openrouter/google/gemini-video-helper',
      R_VISION_MODEL: 'openrouter/openai/gpt-6-luna',
      R_AUDIO_VIDEO_MODEL: 'openrouter/openai/gpt-6-luna',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'openrouter',
            models: {
              'openai/gpt-6-luna': {
                capabilities: {
                  input: { video: false },
                  output: { text: true },
                },
              },
              'google/gemini-video-helper': {
                capabilities: {
                  input: { video: true },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });

    const {
      generateTrackedNonTaskText,
      NonTaskInputModalityUnsupportedError,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskText({
        surface: NON_TASK_INFERENCE_SURFACES.chatVideoDescription,
        prompt: 'Describe the video.',
        requiredInputModality: 'video',
      }),
    ).rejects.toBeInstanceOf(NonTaskInputModalityUnsupportedError);
    expect(sessionPromptMock).not.toHaveBeenCalled();
  });

  it('tries the Audio and video model when the provider catalog does not list it yet', async () => {
    // A newly released media model has no models.dev entry, so the provider
    // catalog carries no modality metadata for it at all. Missing metadata is
    // not proof the model rejects audio: the transcription call should try it
    // instead of telling the user no configured model supports audio input.
    process.env = { ...originalEnv };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.6-terra',
      R_SMALL_MODEL: 'openrouter/google/gemini-3.9-flash',
      R_VISION_MODEL: 'openrouter/google/gemini-3.9-flash',
      R_AUDIO_VIDEO_MODEL: 'openrouter/google/gemini-3.9-flash',
      OPENROUTER_API_KEY: 'test-key',
      OPENCODE_CONFIG_CONTENT: '',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'openrouter',
            models: {
              'openai/gpt-5.6-terra': {
                capabilities: {
                  input: { audio: false },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: { error: null },
        parts: [{ type: 'text', text: 'Deploy the fix.' }],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');
    const result = await generateTrackedNonTaskText({
      surface: NON_TASK_INFERENCE_SURFACES.chatAudioTranscription,
      prompt: 'Transcribe the audio.',
      requiredInputModality: 'audio',
    });

    expect(result).toBe('Deploy the fix.');
    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          providerID: 'openrouter',
          modelID: 'google/gemini-3.9-flash',
        },
      }),
      expect.anything(),
    );
  });

  it('tries a custom OpenAI-compatible media model with defaulted modality metadata', async () => {
    // Models served through an OpenAI-compatible provider (the Roomote
    // inference gateway, LiteLLM, Ollama, named custom providers) are
    // registered in OpenCode with defaulted text-only capabilities, so the
    // catalog reports audio:false even when the underlying model accepts
    // audio. That defaulted metadata must not block transcription.
    process.env = { ...originalEnv };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'roomote/openai/gpt-5.6-terra',
      R_SMALL_MODEL: 'roomote/google/gemini-3.6-flash',
      R_VISION_MODEL: 'roomote/google/gemini-3.6-flash',
      R_AUDIO_VIDEO_MODEL: 'roomote/google/gemini-3.6-flash',
      ROOMOTE_INFERENCE_API_KEY: 'test-key',
      OPENCODE_CONFIG_CONTENT: '',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'roomote',
            models: {
              'openai/gpt-5.6-terra': {
                capabilities: {
                  input: { audio: false },
                  output: { text: true },
                },
              },
              'google/gemini-3.6-flash': {
                capabilities: {
                  input: { audio: false },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: { error: null },
        parts: [{ type: 'text', text: 'Deploy the fix.' }],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');
    const result = await generateTrackedNonTaskText({
      surface: NON_TASK_INFERENCE_SURFACES.chatAudioTranscription,
      prompt: 'Transcribe the audio.',
      requiredInputModality: 'audio',
    });

    expect(result).toBe('Deploy the fix.');
    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          providerID: 'roomote',
          modelID: 'google/gemini-3.6-flash',
        },
      }),
      expect.anything(),
    );
  });

  it('rejects fallback candidates the catalog marks as not producing text', async () => {
    // A model whose catalog entry reports audio input but no text output
    // breaks the helper's modality-in/text-out contract; unknown-metadata
    // fallback must not select it and must keep the unsupported-model result.
    process.env = { ...originalEnv };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/acme/audio-only-1',
      R_VISION_MODEL: 'openrouter/acme/audio-only-1',
      R_AUDIO_VIDEO_MODEL: 'openrouter/acme/audio-only-1',
      OPENROUTER_API_KEY: 'test-key',
      OPENCODE_CONFIG_CONTENT: '',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'openrouter',
            models: {
              'acme/audio-only-1': {
                capabilities: {
                  input: { audio: true },
                  output: { text: false },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });

    const {
      generateTrackedNonTaskText,
      NonTaskInputModalityUnsupportedError,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskText({
        surface: NON_TASK_INFERENCE_SURFACES.chatAudioTranscription,
        prompt: 'Transcribe the audio.',
        requiredInputModality: 'audio',
      }),
    ).rejects.toBeInstanceOf(NonTaskInputModalityUnsupportedError);
    expect(sessionPromptMock).not.toHaveBeenCalled();
  });

  it('rejects a custom-provider model explicitly marked as not producing text', async () => {
    // The custom-provider exception covers defaulted input metadata only. An
    // explicit `output.text: false` declaration on an OpenAI-compatible
    // provider is user config and must exclude the candidate as well.
    process.env = { ...originalEnv };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'roomote/acme/audio-speaker-1',
      R_VISION_MODEL: 'roomote/acme/audio-speaker-1',
      R_AUDIO_VIDEO_MODEL: 'roomote/acme/audio-speaker-1',
      ROOMOTE_INFERENCE_API_KEY: 'test-key',
      OPENCODE_CONFIG_CONTENT: '',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'roomote',
            models: {
              'acme/audio-speaker-1': {
                capabilities: {
                  input: { audio: true },
                  output: { text: false },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });

    const {
      generateTrackedNonTaskText,
      NonTaskInputModalityUnsupportedError,
      NON_TASK_INFERENCE_SURFACES,
    } = await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskText({
        surface: NON_TASK_INFERENCE_SURFACES.chatAudioTranscription,
        prompt: 'Transcribe the audio.',
        requiredInputModality: 'audio',
      }),
    ).rejects.toBeInstanceOf(NonTaskInputModalityUnsupportedError);
    expect(sessionPromptMock).not.toHaveBeenCalled();
  });

  it('keeps a native session on its own model when it can view attached images', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.6-terra',
      R_ORCHESTRATION_MODEL: 'openrouter/openai/gpt-5.6-sol',
      R_SMALL_MODEL: 'openrouter/google/gemini-3.8-flash',
      R_VISION_MODEL: 'openrouter/google/gemini-3.8-flash',
      R_VISION_MODEL_REASONING_EFFORT: 'low',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'openrouter',
            models: {
              'openai/gpt-5.6-sol': {
                capabilities: {
                  input: { image: true },
                  output: { text: true },
                },
              },
              'google/gemini-3.8-flash': {
                capabilities: {
                  input: { image: true },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });

    const { resolveNonTaskInputModalityDelivery } =
      await import('../non-task-provider-usage.js');

    await expect(
      resolveNonTaskInputModalityDelivery({
        modality: 'image',
        modelRole: 'orchestration',
      }),
    ).resolves.toEqual({
      delivery: 'direct',
      model: 'openrouter/openai/gpt-5.6-sol',
    });
  });

  it('defaults unknown custom session-model image capability to direct delivery', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'vllm/custom-model',
      R_VISION_MODEL: 'openrouter/google/gemini-3.8-flash',
      VLLM_BASE_URL: 'https://vllm.example.com/v1',
      VLLM_API_KEY: 'secret',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'vllm',
            models: {
              'custom-model': {
                capabilities: {
                  // OpenCode normalizes omitted custom-provider modalities to
                  // false, so this is unknown rather than an explicit denial.
                  input: { text: true, image: false },
                  output: { text: true },
                },
              },
            },
          },
          {
            id: 'openrouter',
            models: {
              'google/gemini-3.8-flash': {
                capabilities: {
                  input: { image: true },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });

    const { resolveNonTaskInputModalityDelivery } =
      await import('../non-task-provider-usage.js');

    await expect(
      resolveNonTaskInputModalityDelivery({
        modality: 'image',
        modelRole: 'primary',
      }),
    ).resolves.toEqual({
      delivery: 'direct',
      model: 'vllm/custom-model',
    });
  });

  it('hands images to the vision model as a helper when the session model cannot view them', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.6-terra',
      R_ORCHESTRATION_MODEL: 'openrouter/z-ai/glm-5.2',
      R_SMALL_MODEL: 'openrouter/google/gemini-3.8-flash',
      R_VISION_MODEL: 'openrouter/google/gemini-3.6-pro',
      R_VISION_MODEL_REASONING_EFFORT: 'low',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'openrouter',
            models: {
              'z-ai/glm-5.2': {
                capabilities: {
                  input: { image: false },
                  output: { text: true },
                },
              },
              'google/gemini-3.6-pro': {
                capabilities: {
                  input: { image: true },
                  output: { text: true },
                },
              },
              'google/gemini-3.8-flash': {
                capabilities: {
                  input: { image: true },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });

    const { resolveNonTaskInputModalityDelivery } =
      await import('../non-task-provider-usage.js');

    await expect(
      resolveNonTaskInputModalityDelivery({
        modality: 'image',
        modelRole: 'orchestration',
      }),
    ).resolves.toEqual({
      delivery: 'helper',
      model: 'openrouter/z-ai/glm-5.2',
      helperModel: 'openrouter/google/gemini-3.6-pro',
      helperReasoningEffort: 'low',
    });
  });

  it('rejects image delivery when no configured model accepts images', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
      R_VISION_MODEL: 'openrouter/z-ai/glm-5.2',
    });
    configProvidersMock.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'openrouter',
            models: {
              'z-ai/glm-5.2': {
                capabilities: {
                  input: { image: false },
                  output: { text: true },
                },
              },
            },
          },
        ],
        default: {},
      },
      error: undefined,
    });

    const {
      resolveNonTaskInputModalityDelivery,
      NonTaskInputModalityUnsupportedError,
    } = await import('../non-task-provider-usage.js');

    await expect(
      resolveNonTaskInputModalityDelivery({
        modality: 'image',
        modelRole: 'primary',
      }),
    ).rejects.toBeInstanceOf(NonTaskInputModalityUnsupportedError);
  });

  it.each([
    'This model does not support image input.',
    'Unsupported image_url content for the selected model.',
    'Vision inputs are not supported by this endpoint.',
  ])('recognizes an image-input provider rejection: %s', async (message) => {
    const { isNonTaskImageInputUnsupportedError } =
      await import('../non-task-provider-usage.js');

    expect(
      isNonTaskImageInputUnsupportedError({
        name: 'ProviderError',
        data: { statusCode: 400, message },
      }),
    ).toBe(true);
  });

  it.each([
    'Invalid API key.',
    'Rate limit exceeded.',
    'Network error while uploading image bytes.',
  ])(
    'does not mistake an unrelated provider failure for image rejection: %s',
    async (message) => {
      const { isNonTaskImageInputUnsupportedError } =
        await import('../non-task-provider-usage.js');

      expect(
        isNonTaskImageInputUnsupportedError({
          name: 'ProviderError',
          data: { statusCode: 400, message },
        }),
      ).toBe(false);
    },
  );

  it('rejects when the plain SDK prompt reports a message error', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/z-ai/glm-5.2',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {
          error: {
            name: 'ProviderError',
            data: { message: 'model unavailable' },
          },
        },
        parts: [],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskText, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');

    await expect(
      generateTrackedNonTaskText({
        surface: NON_TASK_INFERENCE_SURFACES.taskSummaryGeneration,
        prompt: 'Summarize the change.',
      }),
    ).rejects.toThrow(
      'OpenCode text prompt failed: ProviderError: model unavailable',
    );
  });

  it('uses explicit models while still carrying resolved provider env when available', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4096',
    };
    mockResolveEffectiveModelRuntimeEnv.mockResolvedValue({
      R_MODEL: 'openrouter/openai/gpt-5.4',
      OPENROUTER_API_KEY: 'test-key',
    });
    sessionPromptMock.mockResolvedValue({
      data: {
        info: {
          structured: {
            answer: 'ok',
          },
        },
        parts: [],
      },
      error: undefined,
    });

    const { generateTrackedNonTaskObject, NON_TASK_INFERENCE_SURFACES } =
      await import('../non-task-provider-usage.js');
    const result = await generateTrackedNonTaskObject({
      surface: NON_TASK_INFERENCE_SURFACES.routerTaskRouting,
      model: 'openrouter/z-ai/glm-5.2',
      schema: z.object({ answer: z.string() }),
      prompt: 'Answer.',
    });

    expect(result.object.answer).toBe('ok');
    // The explicit model is resolved as the primary role so its provider's
    // Settings-stored credential is included even when no role model uses it.
    expect(mockResolveEffectiveModelRuntimeEnv).toHaveBeenCalledWith({
      runtimeEnv: expect.objectContaining({
        R_MODEL: 'openrouter/z-ai/glm-5.2',
      }),
    });
    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          providerID: 'openrouter',
          modelID: 'z-ai/glm-5.2',
        },
      }),
      expect.any(Object),
    );
  });
  it('validates candidate credentials with a managed non-task OpenCode server', async () => {
    process.env = {
      ...originalEnv,
      OPENCODE_SDK_SERVER_URL: 'http://127.0.0.1:4999',
    };
    sessionPromptMock.mockResolvedValue({
      data: {
        info: { structured: { ok: true } },
        parts: [],
      },
      error: undefined,
    });

    const { validateNonTaskInference } =
      await import('../non-task-provider-usage.js');
    const result = await validateNonTaskInference({
      model: 'anthropic/claude-sonnet-5',
      runtimeEnv: { ANTHROPIC_API_KEY: 'candidate-key' },
    });

    expect(result).toMatchObject({
      success: true,
      model: 'anthropic/claude-sonnet-5',
    });
    // Validation must not use the configured server, whose process may have
    // entirely different credentials from the candidate being checked.
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock.mock.calls[0]?.[2]?.env).toMatchObject({
      ANTHROPIC_API_KEY: 'candidate-key',
      R_MODEL: 'anthropic/claude-sonnet-5',
    });
    expect(sessionPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        format: expect.objectContaining({ retryCount: 0 }),
        model: {
          providerID: 'anthropic',
          modelID: 'claude-sonnet-5',
        },
        tools: { '*': false, StructuredOutput: true },
      }),
      expect.any(Object),
    );
  });

  it('reports exhausted credits from validation without waiting out OpenCode retries', async () => {
    process.env = { ...originalEnv };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // OpenCode retries the provider's usage-limit 429 itself; its status is
    // the only signal before the prompt would settle or the deadline fire.
    eventSubscribeMock.mockResolvedValue({
      stream: (async function* () {
        yield {
          type: 'session.status' as const,
          properties: {
            sessionID: 'session-1',
            status: {
              type: 'retry' as const,
              attempt: 1,
              message: 'The usage limit has been reached',
              next: Date.now() + 2_000,
            },
          },
        };
      })(),
    });
    sessionPromptMock.mockReturnValue(new Promise(() => undefined));

    try {
      const { validateNonTaskInference } =
        await import('../non-task-provider-usage.js');
      const result = await validateNonTaskInference({
        model: 'openai/gpt-5.6-sol',
        runtimeEnv: { OPENAI_API_KEY: 'candidate-key' },
        // Without the retry-status check this would end as a timeout.
        timeoutMs: 2_000,
      });

      expect(result).toMatchObject({
        success: false,
        reason: 'insufficient_credits',
        retryable: false,
      });
      expect(sessionAbortMock).toHaveBeenCalledWith(
        expect.objectContaining({ sessionID: 'session-1' }),
        { signal: expect.any(AbortSignal) },
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it.each([
    {
      providerError: '401 invalid API key sk-secret-that-must-not-leak',
      reason: 'invalid_credentials',
      retryable: false,
    },
    {
      providerError: '402 payment required: insufficient credits',
      reason: 'insufficient_credits',
      retryable: false,
    },
    {
      providerError: '429 too many requests',
      reason: 'rate_limited',
      retryable: true,
    },
  ])(
    'sanitizes a $reason provider validation failure',
    async ({ providerError, reason, retryable }) => {
      process.env = { ...originalEnv };
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      sessionPromptMock.mockResolvedValue({
        data: undefined,
        error: { data: { message: providerError } },
      });

      try {
        const { validateNonTaskInference } =
          await import('../non-task-provider-usage.js');
        const result = await validateNonTaskInference({
          model: 'openrouter/openai/gpt-5.6-terra',
          // The provider error above echoes this submitted key back, the
          // way real 401 responses can.
          runtimeEnv: { OPENROUTER_API_KEY: 'sk-secret-that-must-not-leak' },
        });

        expect(result).toMatchObject({ success: false, reason, retryable });
        expect(result.success || result.message).not.toContain('sk-secret');
        expect(result.success || result.message).not.toContain(providerError);
        // The server-side log keeps provider detail but must redact the
        // candidate credential the provider echoed.
        expect(warnSpy.mock.calls.flat().join(' ')).not.toContain('sk-secret');
      } finally {
        warnSpy.mockRestore();
      }
    },
  );

  // Real provider rejections arrive as structured `{name, data: {message,
  // statusCode, responseBody}}` assistant errors whose wording varies too
  // much for keyword matching — Anthropic says "API key is invalid.",
  // Bedrock Mantle says "Invalid bearer token". The status code decides.
  it.each([
    {
      providerMessage: 'API key is invalid.',
      statusCode: 401,
      reason: 'invalid_credentials',
      retryable: false,
    },
    {
      providerMessage: 'Invalid bearer token',
      statusCode: 403,
      reason: 'invalid_credentials',
      retryable: false,
    },
    {
      providerMessage: 'upgrade your plan',
      statusCode: 402,
      reason: 'insufficient_credits',
      retryable: false,
    },
    {
      providerMessage: 'slow down',
      statusCode: 429,
      reason: 'rate_limited',
      retryable: true,
    },
    {
      providerMessage: 'request expired',
      statusCode: 408,
      reason: 'timeout',
      retryable: true,
    },
    // Other structured 4xx responses are client errors that resending the
    // same request cannot recover, so retry loops must not absorb them.
    {
      providerMessage: 'prompt is too long',
      statusCode: 400,
      reason: 'provider_error',
      retryable: false,
    },
    {
      providerMessage: 'unprocessable entity',
      statusCode: 422,
      reason: 'provider_error',
      retryable: false,
    },
    // Server-side failures stay retryable.
    {
      providerMessage: 'overloaded',
      statusCode: 529,
      reason: 'provider_error',
      retryable: true,
    },
  ])(
    'classifies a structured status-$statusCode provider error as $reason',
    async ({ providerMessage, statusCode, reason, retryable }) => {
      process.env = { ...originalEnv };
      sessionPromptMock.mockResolvedValue({
        data: {
          info: {
            error: {
              name: 'APIError',
              data: {
                message: providerMessage,
                statusCode,
                responseBody: `{"type":"error","error":{"message":"${providerMessage}"}}`,
              },
            },
          },
          parts: [],
        },
        error: undefined,
      });

      const { validateNonTaskInference } =
        await import('../non-task-provider-usage.js');
      const result = await validateNonTaskInference({
        model: 'anthropic/claude-sonnet-5',
        runtimeEnv: { ANTHROPIC_API_KEY: 'candidate-key' },
      });

      expect(result).toMatchObject({ success: false, reason, retryable });
      expect(result.success || result.message).not.toContain(providerMessage);
    },
  );
});

describe('createOpenCodeSdkFetch', () => {
  it('normalizes Request objects before calling the underlying fetch', async () => {
    const response = new Response('{}', { status: 200 });
    const fetchImpl = vi.fn().mockResolvedValue(response);
    const sdkFetch = createOpenCodeSdkFetch(
      fetchImpl as unknown as typeof fetch,
    );
    const request = new Request(
      'http://127.0.0.1:4096/session/session-1/message',
      {
        body: '{"ok":true}',
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      },
    );

    await expect(sdkFetch(request)).resolves.toBe(response);
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:4096/session/session-1/message',
      expect.objectContaining({
        body: request.body,
        duplex: 'half',
        headers: request.headers,
        method: 'POST',
      }),
    );
  });
});

describe('non-task OpenCode image packaging', () => {
  it('pins the same OpenCode version in the worker and control-plane inference images', () => {
    const appDockerfile = fs.readFileSync(
      new URL('../../../../../.docker/app/Dockerfile', import.meta.url),
      'utf8',
    );
    const workerDockerfile = fs.readFileSync(
      new URL('../../../../../apps/worker/Dockerfile', import.meta.url),
      'utf8',
    );

    expect(getOpenCodeCliVersionArg(workerDockerfile)).toBe(
      DEFAULT_OPENCODE_CLI_VERSION,
    );
    expect(workerDockerfile).toContain('"opencode-ai@${OPENCODE_CLI_VERSION}"');

    // Non-task inference (routing, summaries, automation planning) starts a
    // managed OpenCode SDK server in-process, so control-plane services that
    // execute those workflows carry the CLI too — at the same pinned version
    // the SDK expects — but only via the shared inference base stage.
    expect(getOpenCodeCliVersionArg(appDockerfile)).toBe(
      DEFAULT_OPENCODE_CLI_VERSION,
    );

    const inferenceBaseStage = appDockerfile
      .split(/^FROM /mu)
      .find((stage) =>
        stage.startsWith('runtime-base AS runtime-inference-base'),
      );

    expect(inferenceBaseStage).toContain(
      '"opencode-ai@${OPENCODE_CLI_VERSION}"',
    );
    expect(appDockerfile.match(/opencode-ai@/gu)).toHaveLength(1);
  });
});
