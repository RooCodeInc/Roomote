import { createServer, type Server } from 'node:http';
import {
  db,
  eq,
  fastAgentConversations,
  fastAgentParentEvents,
  sessionFactory,
  sessions,
  userFactory,
} from '@roomote/db/server';
import {
  acquireFastAgentTurnLock,
  FastAgentSessionStoppedError,
  generateTrackedNonTaskTextInOpenCodeSession,
} from '@roomote/cloud-agents/server';
import type { UserAuthSuccess } from '@/types';
import { deleteSessionCommand, stopSessionTasksCommand } from './index';

const mocks = vi.hoisted(() => ({
  acquireRedisLock: vi.fn(),
  redisGet: vi.fn(),
  redisEval: vi.fn(),
  serverUrl: '',
  releaseServer: vi.fn(),
  deleteArtifacts: vi.fn(),
}));

vi.mock('@roomote/redis', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@roomote/redis')>()),
  acquireRedisLock: mocks.acquireRedisLock,
  getRedis: () => ({ get: mocks.redisGet, eval: mocks.redisEval }),
}));
vi.mock('@roomote/db/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@roomote/db/server')>()),
  resolveEffectiveModelRuntimeEnv: vi.fn(async () => ({
    R_MODEL: 'openai/test-model',
  })),
}));
// Keep the real SDK, prompt/abort wrapper, turn-stop polling, and database
// commands. Point the server lease at a deterministic local HTTP fixture.
vi.mock(
  '../../../../../../packages/cloud-agents/src/server/opencode-runtime',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../../../../../packages/cloud-agents/src/server/opencode-runtime')
    >()),
    leaseOpenCodeSdkServer: vi.fn(async () => ({
      url: mocks.serverUrl,
      release: mocks.releaseServer,
    })),
  }),
);
vi.mock('@roomote/telemetry/server', () => ({ captureEvent: vi.fn() }));
vi.mock('@/lib/server/s3-client', () => ({
  deleteArtifactsBatch: mocks.deleteArtifacts,
}));

describe('Stop all tasks followed by session deletion', () => {
  const redis = new Map<string, string>();
  let server: Server | undefined;
  beforeEach(() => {
    vi.clearAllMocks();
    redis.clear();
    mocks.deleteArtifacts.mockResolvedValue({ deleted: 0, errors: 0 });
    mocks.acquireRedisLock.mockImplementation(async (key: string) => {
      if (redis.has(key)) return null;
      const ownerId = crypto.randomUUID();
      redis.set(key, ownerId);
      return Object.assign(
        async () => {
          if (redis.get(key) === ownerId) redis.delete(key);
        },
        { ownerId, renewDetailed: async () => 'renewed' },
      );
    });
    mocks.redisGet.mockImplementation(
      async (key: string) => redis.get(key) ?? null,
    );
    mocks.redisEval.mockImplementation(
      async (_script: string, keys: number, key: string, next: string) => {
        if (keys === 2) {
          const owner = redis.get(key);
          if (!owner) return null;
          redis.set(next, owner);
          return owner;
        }
        if (redis.get(key) === next) redis.delete(key);
        return 0;
      },
    );
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
    expect(redis.size).toBe(0);
  });

  it.each(['waiting', 'provider_retry', 'stalled_abort'] as const)(
    'cancels %s without a model response, releases ownership, and permits deletion',
    async (state) => {
      const requests: string[] = [];
      let promptConnectionClosed = false;
      server = createServer((req, res) => {
        const path = new URL(req.url!, 'http://localhost').pathname;
        requests.push(`${req.method} ${path}`);
        req.resume();
        if (path === '/session' && req.method === 'POST') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'waiting-session' }));
        } else if (path === '/event') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(': connected\n\n');
          if (state === 'provider_retry') {
            res.write(
              `data: ${JSON.stringify({
                type: 'session.status',
                properties: {
                  sessionID: 'waiting-session',
                  status: {
                    type: 'retry',
                    attempt: 1,
                    message: '503 Provider overloaded',
                    next: Date.now() + 60_000,
                  },
                },
              })}\n\n`,
            );
          }
        } else if (path === '/session/waiting-session/message') {
          // Simulate an inference request that never produces a response.
          res.on('close', () => {
            promptConnectionClosed = true;
          });
        } else if (path === '/session/waiting-session/abort') {
          // A stalled abort endpoint exercises the local cleanup deadline.
          if (state !== 'stalled_abort') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('true');
          }
        } else {
          res.writeHead(404);
          res.end(`Unexpected test request: ${req.method} ${path}`);
        }
      });
      await new Promise<void>((resolve) =>
        server!.listen(0, '127.0.0.1', resolve),
      );
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing test server port.');
      mocks.serverUrl = `http://127.0.0.1:${address.port}`;
      const owner = await userFactory.create();
      const conversation = {
        surface: 'web' as const,
        workspaceId: owner.id,
        conversationId: crypto.randomUUID(),
      };
      const [record] = await db
        .insert(fastAgentConversations)
        .values({
          ...conversation,
          userId: owner.id,
        })
        .returning();
      const session = await sessionFactory.create({
        ownerKind: 'user',
        ownerUserId: owner.id,
        fastConversationId: record!.id,
        respondingUntil: new Date(Date.now() + 15 * 60_000),
      });
      await db.insert(fastAgentParentEvents).values({
        conversationId: record!.id,
        parent: { sessionId: record!.id, conversation },
        eventKey: crypto.randomUUID(),
        event: { type: 'human_follow_up', question: 'Retry this request.' },
        admission: 'inline',
        retryAt: new Date(Date.now() + 60_000),
      });
      const auth = { userId: owner.id, isAdmin: false } as UserAuthSuccess;
      const lock = (await acquireFastAgentTurnLock({ conversation }))!;
      const providerRetry = vi.fn();
      let inferenceError: unknown;
      const inference = generateTrackedNonTaskTextInOpenCodeSession(
        {
          surface: 'fast_agent',
          prompt: 'Wait for inference.',
          timeoutMs: null,
          onProviderRetry: providerRetry,
        },
        {},
        {
          directory: '/tmp/roomote-stop-delete-test',
          signal: lock.signal,
          tools: { '*': false },
        },
      )
        .catch((error: unknown) => {
          inferenceError = error;
          return error;
        })
        .finally(() => lock());
      try {
        await vi.waitFor(() => {
          if (inferenceError) throw inferenceError;
          expect(requests).toContain('POST /session/waiting-session/message');
        });
        if (state === 'provider_retry')
          await vi.waitFor(() => expect(providerRetry).toHaveBeenCalledOnce());
        if (state === 'waiting') {
          await expect(deleteSessionCommand(auth, session.id)).resolves.toEqual(
            {
              deleted: false,
              reason: 'session_busy',
            },
          );
        }
        await expect(
          stopSessionTasksCommand(auth, session.id),
        ).resolves.toMatchObject({
          success: true,
          responseOutcome: 'stopped',
          cancelledResponseCount: 1,
        });
        expect(await inference).toBeInstanceOf(FastAgentSessionStoppedError);
        await vi.waitFor(() => expect(promptConnectionClosed).toBe(true));
        expect(
          requests.filter(
            (request) => request === 'POST /session/waiting-session/abort',
          ),
        ).toHaveLength(1);
        expect(mocks.releaseServer).toHaveBeenCalledOnce();
        expect(
          requests.filter(
            (request) => request === 'POST /session/waiting-session/message',
          ),
        ).toHaveLength(1);
        const canceled = await db.query.fastAgentParentEvents.findFirst({
          where: eq(fastAgentParentEvents.conversationId, record!.id),
        });
        expect(canceled?.discardedAt).toBeInstanceOf(Date);
        await expect(deleteSessionCommand(auth, session.id)).resolves.toEqual({
          deleted: true,
        });
        expect(
          await db.query.sessions.findFirst({
            where: eq(sessions.id, session.id),
          }),
        ).toBeUndefined();
        expect(
          await db.query.fastAgentConversations.findFirst({
            where: eq(fastAgentConversations.id, record!.id),
          }),
        ).toBeUndefined();
        expect(
          await db.query.fastAgentParentEvents.findFirst({
            where: eq(fastAgentParentEvents.conversationId, record!.id),
          }),
        ).toBeUndefined();
      } finally {
        await lock();
      }
    },
    15_000,
  );
});
