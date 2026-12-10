import {
  db,
  eq,
  fastAgentConversations,
  fastAgentMessages,
  fastAgentParentEvents,
  runFactory,
  sessionFactory,
  sessions,
  sessionTasks,
  taskFactory,
  userFactory,
} from '@roomote/db/server';
import { RunStatus } from '@roomote/types';
import * as cloudAgents from '@roomote/cloud-agents/server';

import type { UserAuthSuccess } from '@/types';

const mocks = vi.hoisted(() => ({ stopTaskRun: vi.fn() }));

vi.mock('@roomote/sdk/server', () => ({
  settleLiveTaskMessageOnExit: vi.fn(),
  stopTaskRun: mocks.stopTaskRun,
}));
vi.mock('@roomote/telemetry/server', () => ({ captureEvent: vi.fn() }));

import { stopSessionTasksCommand } from './index';

describe('stopSessionTasksCommand', () => {
  beforeEach(() => {
    mocks.stopTaskRun.mockReset();
    vi.spyOn(cloudAgents, 'requestFastAgentTurnStop').mockResolvedValue(
      'stopped',
    );
    vi.spyOn(cloudAgents, 'acquireFastAgentTurnLock').mockResolvedValue(
      Object.assign(
        vi.fn(async () => {}),
        {
          signal: new AbortController().signal,
          abort: vi.fn(),
          abortForShutdown: vi.fn(),
          shutdownCloseoutSettled: Promise.resolve(),
        },
      ),
    );
  });
  afterEach(() => vi.restoreAllMocks());

  async function responseFixture() {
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
    });
    const auth = { userId: owner.id, isAdmin: false } as UserAuthSuccess;
    return { auth, session, conversation, record: record! };
  }

  async function parkedFixture() {
    const fixture = await responseFixture();
    const respondingUntil = new Date(Date.now() + 15 * 60_000);
    await db
      .update(sessions)
      .set({ respondingUntil, cachedStatus: 'active' })
      .where(eq(sessions.id, fixture.session.id));
    await cloudAgents.fastAgentConversationRepository.upsertMessage({
      conversationId: fixture.record.id,
      message: {
        eventId: 'parked-turn:retry-notice:0',
        turnId: 'parked-turn',
        turnSeq: 1,
        ts: Math.floor(Date.now() / 1000),
        eventType: 'roomote_runtime.assistant_message',
        role: 'assistant',
        contentBlocks: [{ type: 'text', text: 'Retrying in 60 seconds.' }],
        metadata: {
          visibleInTranscript: true,
          purpose: 'progress',
          inferenceRetryNotice: true,
          inferenceRetryActive: true,
        },
        payload: { purpose: 'progress' },
        source: 'web',
      },
    });
    await db.insert(fastAgentParentEvents).values({
      conversationId: fixture.record.id,
      parent: {
        sessionId: fixture.record.id,
        conversation: fixture.conversation,
      },
      eventKey: crypto.randomUUID(),
      event: { type: 'human_follow_up', question: 'retry' },
      admission: 'inline',
      attempts: 1,
      retryAt: new Date(Date.now() + 60_000),
    });
    vi.mocked(cloudAgents.requestFastAgentTurnStop).mockResolvedValueOnce(
      'not_running',
    );
    return fixture;
  }

  async function responseState(sessionId: string, conversationId: string) {
    return {
      session: await db.query.sessions.findFirst({
        where: eq(sessions.id, sessionId),
      }),
      notice: await db.query.fastAgentMessages.findFirst({
        where: eq(fastAgentMessages.conversationId, conversationId),
      }),
    };
  }

  it('stops an active/waiting session response with zero linked tasks', async () => {
    const { auth, session, conversation } = await responseFixture();

    await expect(stopSessionTasksCommand(auth, session.id)).resolves.toEqual({
      success: true,
      stoppedCount: 0,
      responseOutcome: 'stopped',
      cancelledResponseCount: 0,
    });
    expect(cloudAgents.requestFastAgentTurnStop).toHaveBeenCalledWith(
      conversation,
    );
    expect(mocks.stopTaskRun).not.toHaveBeenCalled();
  });

  it('cancels queued, reserved and parked responses before releasing the active owner', async () => {
    const { auth, session, conversation, record } = await responseFixture();
    const parent = { sessionId: record.id, conversation };
    const [queued, reserved, retry, delivered, unrelated] = await db
      .insert(fastAgentParentEvents)
      .values(
        [
          {
            eventKey: crypto.randomUUID(),
            event: { type: 'human_follow_up', question: 'queued' },
          },
          {
            eventKey: crypto.randomUUID(),
            event: { type: 'human_follow_up', question: 'reserved' },
            claimedUntil: new Date(Date.now() + 30_000),
          },
          {
            eventKey: crypto.randomUUID(),
            event: { type: 'human_follow_up', question: 'retry' },
            admission: 'inline' as const,
            retryAt: new Date(Date.now() + 60_000),
            attempts: 1,
          },
          {
            eventKey: crypto.randomUUID(),
            event: { type: 'human_follow_up', question: 'done' },
            deliveredAt: new Date(),
          },
          { eventKey: crypto.randomUUID(), event: { type: 'child_message' } },
        ].map((row) => ({ ...row, parent, conversationId: record.id })),
      )
      .returning();

    vi.mocked(cloudAgents.requestFastAgentTurnStop).mockImplementationOnce(
      async () => {
        const rows = await db.query.fastAgentParentEvents.findMany({
          where: eq(fastAgentParentEvents.conversationId, record.id),
        });
        for (const id of [queued!.id, reserved!.id, retry!.id]) {
          expect(rows.find((row) => row.id === id)?.discardedAt).toBeInstanceOf(
            Date,
          );
        }
        expect(
          rows.find((row) => row.id === delivered!.id)?.discardedAt,
        ).toBeNull();
        expect(
          rows.find((row) => row.id === unrelated!.id)?.discardedAt,
        ).toBeNull();
        return 'stopped';
      },
    );
    await expect(
      stopSessionTasksCommand(auth, session.id),
    ).resolves.toMatchObject({
      success: true,
      responseOutcome: 'stopped',
      cancelledResponseCount: 3,
    });
    // A later explicit message is new work, not covered by an earlier stop.
    const [later] = await db
      .insert(fastAgentParentEvents)
      .values({
        conversationId: record.id,
        parent,
        eventKey: crypto.randomUUID(),
        event: { type: 'human_follow_up', question: 'new request' },
      })
      .returning();
    expect(later!.discardedAt).toBeNull();
  });

  it.each(['timed_out', 'failed'] as const)(
    'reports response cancellation %s without claiming success',
    async (outcome) => {
      const { auth, session } = await responseFixture();
      if (outcome === 'failed')
        vi.mocked(cloudAgents.requestFastAgentTurnStop).mockRejectedValueOnce(
          new Error('redis unavailable'),
        );
      else
        vi.mocked(cloudAgents.requestFastAgentTurnStop).mockResolvedValueOnce(
          outcome,
        );
      await expect(
        stopSessionTasksCommand(auth, session.id),
      ).resolves.toMatchObject({
        success: false,
        stoppedCount: 0,
        responseOutcome: outcome,
      });
    },
  );

  it.each([
    ['stopped', false],
    ['timed_out', true],
    ['failed', true],
  ] as const)(
    'preserves linked stops and reports partial results (response=%s, task=%s)',
    async (responseOutcome, taskStopped) => {
      const { auth, session } = await responseFixture();
      const task = await taskFactory.create({ initiatorUserId: auth.userId });
      await db.insert(sessionTasks).values({
        sessionId: session.id,
        taskId: task.id,
        origin: 'fast_delegation',
      });
      await runFactory.create({
        taskId: task.id,
        status: RunStatus.Running,
        sandboxServerUrl: 'https://sandbox.example',
      });
      const responseStop = Promise.withResolvers<'stopped' | 'timed_out'>();
      vi.mocked(cloudAgents.requestFastAgentTurnStop).mockReturnValueOnce(
        responseStop.promise,
      );
      mocks.stopTaskRun.mockResolvedValueOnce({
        success: taskStopped,
        mode: 'sandbox_stop',
      });
      const stopping = stopSessionTasksCommand(auth, session.id);
      await vi.waitFor(() => expect(mocks.stopTaskRun).toHaveBeenCalledOnce());
      if (responseOutcome === 'failed')
        responseStop.reject(new Error('stop failed'));
      else responseStop.resolve(responseOutcome);
      await expect(stopping).resolves.toMatchObject({
        success: false,
        stoppedCount: taskStopped ? 1 : 0,
        responseOutcome,
        ...(taskStopped ? {} : { failedCount: 1 }),
      });
    },
  );

  it('clears a parked response even when no turn currently owns the lock', async () => {
    const { auth, session, record, conversation } = await parkedFixture();
    await expect(stopSessionTasksCommand(auth, session.id)).resolves.toEqual({
      success: true,
      stoppedCount: 0,
      responseOutcome: 'not_running',
      cancelledResponseCount: 1,
    });
    const rows = await db.query.fastAgentParentEvents.findMany({
      where: eq(fastAgentParentEvents.conversationId, record.id),
    });
    expect(rows[0]!.discardedAt).toBeInstanceOf(Date);
    const state = await responseState(session.id, record.id);
    expect(state.session).toMatchObject({
      respondingUntil: null,
      cachedStatus: 'ready',
    });
    expect(state.notice?.metadata).toMatchObject({
      purpose: 'closeout',
      inferenceRetryActive: false,
      interruptionReason: 'turn_aborted',
    });
    expect(cloudAgents.acquireFastAgentTurnLock).toHaveBeenCalledWith({
      conversation,
      maxWaitMs: 0,
    });
  });

  it('leaves a running successor alone when the cleanup lock is busy', async () => {
    const { auth, session, record } = await parkedFixture();
    vi.mocked(cloudAgents.acquireFastAgentTurnLock).mockResolvedValueOnce(null);
    await stopSessionTasksCommand(auth, session.id);
    const state = await responseState(session.id, record.id);
    expect(state.session?.respondingUntil).toBeInstanceOf(Date);
    expect(state.notice?.metadata).toMatchObject({
      inferenceRetryActive: true,
    });
  });

  it.each(['lease', 'pending_row'] as const)(
    'preserves an already parked successor through the %s fence',
    async (fence) => {
      const { auth, session, record, conversation } = await parkedFixture();
      vi.mocked(cloudAgents.requestFastAgentTurnStop)
        .mockReset()
        .mockImplementationOnce(async () => {
          if (fence === 'lease') {
            await db
              .update(sessions)
              .set({ respondingUntil: new Date(Date.now() + 30 * 60_000) })
              .where(eq(sessions.id, session.id));
          } else {
            await db.insert(fastAgentParentEvents).values({
              conversationId: record.id,
              parent: { sessionId: record.id, conversation },
              eventKey: crypto.randomUUID(),
              event: { type: 'human_follow_up', question: 'successor' },
              admission: 'inline',
              retryAt: new Date(Date.now() + 60_000),
            });
          }
          return 'not_running';
        });
      await stopSessionTasksCommand(auth, session.id);
      const state = await responseState(session.id, record.id);
      expect(state.session?.respondingUntil).toBeInstanceOf(Date);
      expect(state.notice?.metadata).toMatchObject({
        inferenceRetryActive: true,
      });
    },
  );

  it('reports failed cleanup and preserves response state after cleanup ownership is lost', async () => {
    const { auth, session, record } = await parkedFixture();
    const controller = new AbortController();
    controller.abort(new Error('Lock ownership lost.'));
    vi.mocked(cloudAgents.acquireFastAgentTurnLock).mockResolvedValueOnce(
      Object.assign(
        vi.fn(async () => {}),
        {
          signal: controller.signal,
          abort: vi.fn(),
          abortForShutdown: vi.fn(),
          shutdownCloseoutSettled: Promise.resolve(),
        },
      ),
    );
    await expect(
      stopSessionTasksCommand(auth, session.id),
    ).resolves.toMatchObject({
      success: false,
      responseOutcome: 'failed',
      cancelledResponseCount: 1,
    });
    const state = await responseState(session.id, record.id);
    expect(state.session?.respondingUntil).toBeInstanceOf(Date);
    expect(state.notice?.metadata).toMatchObject({
      inferenceRetryActive: true,
    });
  });

  it('does not cancel another owner’s response or queued work', async () => {
    const { auth, session, record, conversation } = await responseFixture();
    const stranger = await userFactory.create();
    const [queued] = await db
      .insert(fastAgentParentEvents)
      .values({
        conversationId: record.id,
        parent: { sessionId: record.id, conversation },
        eventKey: crypto.randomUUID(),
        event: { type: 'human_follow_up', question: 'keep' },
      })
      .returning();
    await expect(
      stopSessionTasksCommand({ ...auth, userId: stranger.id }, session.id),
    ).resolves.toMatchObject({ success: false });
    expect(cloudAgents.requestFastAgentTurnStop).not.toHaveBeenCalled();
    const row = await db.query.fastAgentParentEvents.findFirst({
      where: eq(fastAgentParentEvents.id, queued!.id),
    });
    expect(row!.discardedAt).toBeNull();
  });

  async function fixture() {
    const owner = await userFactory.create();
    const session = await sessionFactory.create({
      ownerKind: 'user',
      ownerUserId: owner.id,
    });
    const taskOne = await taskFactory.create({ initiatorUserId: owner.id });
    const taskTwo = await taskFactory.create({ initiatorUserId: owner.id });
    await db.insert(sessionTasks).values([
      { sessionId: session.id, taskId: taskOne.id, origin: 'direct_launch' },
      { sessionId: session.id, taskId: taskTwo.id, origin: 'fast_delegation' },
    ]);
    const runOne = await runFactory.create({
      taskId: taskOne.id,
      status: RunStatus.Running,
      sandboxServerUrl: 'https://sandbox-one.example',
    });
    const runTwo = await runFactory.create({
      taskId: taskTwo.id,
      status: RunStatus.Idle,
      sandboxServerUrl: 'https://sandbox-two.example',
    });
    const auth = {
      userId: owner.id,
      isAdmin: false,
      name: 'Session owner',
    } as UserAuthSuccess;
    return { auth, session, runOne, runTwo };
  }

  it('fans out resumable stops to every exact active run concurrently', async () => {
    const { auth, session, runOne, runTwo } = await fixture();
    const stops = [
      Promise.withResolvers<{ success: true; mode: 'sandbox' }>(),
      Promise.withResolvers<{ success: true; mode: 'sandbox' }>(),
    ];
    mocks.stopTaskRun
      .mockReturnValueOnce(stops[0]!.promise)
      .mockReturnValueOnce(stops[1]!.promise);

    const stopping = stopSessionTasksCommand(auth, session.id);
    await vi.waitFor(() => expect(mocks.stopTaskRun).toHaveBeenCalledTimes(2));
    expect(
      mocks.stopTaskRun.mock.calls.map(([input]) => input.run.id).sort(),
    ).toEqual([runOne.id, runTwo.id].sort((a, b) => a - b));
    for (const [input] of mocks.stopTaskRun.mock.calls) {
      expect(input).toMatchObject({
        authUserId: auth.userId,
        terminate: false,
        cancelledBy: { name: auth.name, source: 'web' },
      });
    }

    stops.forEach((stop) => stop.resolve({ success: true, mode: 'sandbox' }));
    await expect(stopping).resolves.toMatchObject({
      success: true,
      stoppedCount: 2,
    });
  });

  it('checks session management permission before stopping any run', async () => {
    const { auth, session } = await fixture();
    const stranger = await userFactory.create();

    await expect(
      stopSessionTasksCommand({ ...auth, userId: stranger.id }, session.id),
    ).resolves.toMatchObject({ success: false, stoppedCount: 0 });
    expect(mocks.stopTaskRun).not.toHaveBeenCalled();
  });
});
