import { RunStatus } from '@roomote/types';

const mocks = vi.hoisted(() => {
  class DeliveryError extends Error {
    readonly replyPosted: boolean;
    readonly permanent: boolean;

    constructor(
      message: string,
      options: { replyPosted: boolean; permanent?: boolean; cause?: unknown },
    ) {
      super(message, options.cause ? { cause: options.cause } : undefined);
      this.replyPosted = options.replyPosted;
      this.permanent = options.permanent ?? false;
    }
  }

  return {
    SessionStoppedError: class extends Error {},
    queueAdd: vi.fn(),
    insertValues: vi.fn(),
    insertOnConflict: vi.fn(),
    transaction: vi.fn(),
    selectForUpdate: vi.fn(),
    updateSet: vi.fn(),
    updateWhere: vi.fn(),
    updateReturning: vi.fn(),
    findPending: vi.fn(),
    findRun: vi.fn(),
    selectRows: vi.fn(),
    acquireLock: vi.fn(),
    publishRefresh: vi.fn(),
    releaseLock: Object.assign(vi.fn(), {
      signal: new AbortController().signal,
    }),
    deliver: vi.fn(),
    claimArtifact: vi.fn(),
    retryStartup: vi.fn(),
    recordAutomationOutcome: vi.fn(),
    recordWakeupOutcome: vi.fn(),
    DeliveryError,
  };
});

vi.mock('bullmq', () => ({
  Queue: class Queue {
    add = mocks.queueAdd;
  },
}));

vi.mock('@roomote/redis', () => ({ getRedis: vi.fn(() => ({})) }));

vi.mock('@roomote/cloud-agents/server', () => ({
  acquireFastAgentTurnLock: mocks.acquireLock,
  FastAgentSessionStoppedError: mocks.SessionStoppedError,
  findTerminalFastAgentInferenceFailure: (error: unknown) => {
    for (
      let current: unknown = error, depth = 0;
      depth < 6 && current && typeof current === 'object';
      current = (current as { cause?: unknown }).cause, depth += 1
    ) {
      const failure = (current as { failure?: { terminal?: boolean } }).failure;
      if (failure) return failure.terminal ? failure : null;
    }
    return null;
  },
  publishFastAgentSessionRefresh: mocks.publishRefresh,
  findFastAgentDurableRetryScheduledError: (error: unknown) =>
    error instanceof Error &&
    error.name === 'FastAgentDurableRetryScheduledError'
      ? error
      : error instanceof Error &&
          error.cause instanceof Error &&
          error.cause.name === 'FastAgentDurableRetryScheduledError'
        ? error.cause
        : null,
}));

vi.mock('@roomote/db/server', () => ({
  db: {
    insert: vi.fn(() => ({ values: mocks.insertValues })),
    transaction: mocks.transaction,
    update: vi.fn(() => ({ set: mocks.updateSet })),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => {
          // Both recovery queries await the rows; the pending one first
          // orders them.
          const rows: Promise<unknown[]> = mocks.selectRows();
          return Object.assign(rows, { orderBy: vi.fn(() => rows) });
        }),
      })),
    })),
    query: {
      fastAgentParentEvents: { findFirst: mocks.findPending },
      taskRuns: { findFirst: mocks.findRun },
    },
  },
  and: vi.fn((...values: unknown[]) => values),
  asc: vi.fn((value: unknown) => value),
  eq: vi.fn((...values: unknown[]) => values),
  gt: vi.fn((...values: unknown[]) => values),
  isNull: vi.fn((value: unknown) => value),
  lt: vi.fn((...values: unknown[]) => values),
  lte: vi.fn((...values: unknown[]) => values),
  ne: vi.fn((...values: unknown[]) => values),
  or: vi.fn((...values: unknown[]) => values),
  recordCustomAutomationRunOutcome: mocks.recordAutomationOutcome,
  recordSessionWakeupOutcome: mocks.recordWakeupOutcome,
  sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({
    strings: [...strings],
    values,
  })),
  fastAgentParentEvents: {
    id: 'id',
    conversationId: 'conversation_id',
    eventKey: 'event_key',
    attempts: 'attempts',
    admission: 'admission',
    claimedUntil: 'claimed_until',
    retryAt: 'retry_at',
    inferenceRetries: 'inference_retries',
    createdAt: 'created_at',
    deliveredAt: 'delivered_at',
    discardedAt: 'discarded_at',
  },
  fastAgentMessages: {
    conversationId: 'message_conversation_id',
    eventId: 'message_event_id',
  },
  taskRuns: { id: 'task_runs.id', status: 'task_runs.status' },
}));

vi.mock('./fast-agent-parent-event', () => ({
  buildEventClientMessageSeed: vi.fn(
    (event: {
      type: string;
      messageId?: string;
      pullRequest?: { url: string };
    }) =>
      `${event.type}:${event.messageId ?? event.pullRequest?.url ?? 'event'}`,
  ),
  deliverFastAgentParentEventWithLock: mocks.deliver,
  FastAgentParentEventDeliveryError: mocks.DeliveryError,
}));

vi.mock('./task-runs/fast-agent-startup-retry', () => ({
  retryFastAgentStartup: mocks.retryStartup,
}));
vi.mock('./artifacts/artifact-notification-claim', () => ({
  claimArtifactNotificationDelivery: mocks.claimArtifact,
}));

import {
  buildFastAgentParentEventKey,
  drainFastAgentParentEvents,
  enqueueFastAgentParentEvent,
  enqueueFastAgentParentEventForRun,
  FAST_AGENT_PARENT_EVENT_MAX_AGE_MS,
  FAST_AGENT_PARENT_EVENT_MAX_ATTEMPTS,
  FastAgentParentBusyError,
  getFastAgentParentEventRetryDelayMs,
  recoverPendingFastAgentParentEvents,
  wakeFastAgentParentEventsOnTurnRelease,
} from './fast-agent-parent-event-queue';
import type { FastAgentParentEvent } from './fast-agent-parent-event';

const parent = {
  sessionId: '11111111-1111-4111-8111-111111111111',
  conversation: {
    surface: 'slack' as const,
    workspaceId: 'T123',
    conversationId: '100.001',
    replyTarget: { channelId: 'C123', threadId: '100.001' },
  },
};

const event = {
  type: 'child_message' as const,
  taskId: 'child-task',
  runId: 42,
  messageId: 'message-1',
  purpose: 'closeout' as const,
  message: 'Done.',
};

const pullRequestOpenedEvent = {
  type: 'pull_request_opened' as const,
  taskId: 'child-task',
  runId: 42,
  taskUrl: 'https://roomote.example/task/child-task',
  pullRequest: {
    provider: 'github' as const,
    host: 'github.com',
    repository: 'acme/web',
    number: 42,
    title: '[Fix] Keep delivery ordered',
    url: 'https://github.com/acme/web/pull/42',
    status: 'draft' as const,
  },
};

function pendingRow(id: string, queuedEvent: FastAgentParentEvent = event) {
  return {
    id,
    conversationId: parent.sessionId,
    eventKey: `key-${id}`,
    parent,
    event: queuedEvent,
    retryTaskStartRunId: null,
    attempts: 0,
    lastError: null as string | null,
    createdAt: new Date(),
  };
}

/** What the session throws when the model call itself failed. */
function inferenceError(reason: string, terminal: boolean) {
  return new mocks.DeliveryError(`Fast mode inference failed (${reason})`, {
    replyPosted: false,
    cause: Object.assign(new Error(reason), {
      failure: { reason, terminal, message: reason },
    }),
  });
}

describe('Fast parent event durable queue', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.claimArtifact.mockResolvedValue({ status: 'queued' });
    mocks.insertValues.mockReturnValue({
      onConflictDoNothing: mocks.insertOnConflict,
    });
    mocks.insertOnConflict.mockResolvedValue(undefined);
    mocks.selectForUpdate.mockResolvedValue([{ status: RunStatus.Running }]);
    mocks.transaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          insert: vi.fn(() => ({ values: mocks.insertValues })),
          select: vi.fn(() => ({
            from: vi.fn(() => ({
              where: vi.fn(() => ({
                limit: vi.fn(() => ({ for: mocks.selectForUpdate })),
              })),
            })),
          })),
        }),
    );
    mocks.updateSet.mockReturnValue({ where: mocks.updateWhere });
    // Settlement writes are awaited directly; an attempt start reads back
    // the row it claimed.
    mocks.updateWhere.mockImplementation(() =>
      Object.assign(Promise.resolve(undefined), {
        returning: mocks.updateReturning,
      }),
    );
    mocks.updateReturning.mockResolvedValue([{ id: 'attempted' }]);
    mocks.queueAdd.mockResolvedValue(undefined);
    mocks.selectRows.mockResolvedValue([]);
    mocks.acquireLock.mockResolvedValue(mocks.releaseLock);
    mocks.releaseLock.signal = new AbortController().signal;
    mocks.releaseLock.mockResolvedValue(undefined);
    mocks.deliver.mockResolvedValue('delivered');
    mocks.publishRefresh.mockResolvedValue(undefined);
  });

  it.each(['in_progress', 'already_delivered'])(
    'honors artifact notification ownership before delivery: %s',
    async (status) => {
      const artifactEvent = {
        type: 'artifact_published' as const,
        taskId: 'child-task',
        runId: 42,
        artifact: {
          id: 'artifact-1',
          path: 'plans/test.md',
          version: 1,
          contentType: 'text/markdown',
          viewUrl: 'https://example.test/view',
        },
      };
      const retryAt = new Date(Date.now() + 60_000);
      mocks.claimArtifact.mockResolvedValue({ status, retryAt });
      const row = pendingRow('artifact-event', artifactEvent);
      mocks.findPending
        .mockResolvedValueOnce(row)
        .mockResolvedValueOnce(row)
        .mockResolvedValue(undefined);
      await drainFastAgentParentEvents({
        conversationId: parent.sessionId,
        eventKey: 'key-artifact-event',
      });
      expect(mocks.deliver).not.toHaveBeenCalled();
      if (status === 'in_progress')
        expect(mocks.updateSet).toHaveBeenCalledWith(
          expect.objectContaining({ claimedUntil: retryAt }),
        );
      else
        expect(mocks.updateSet).toHaveBeenCalledWith(
          expect.objectContaining({ deliveredAt: expect.any(Date) }),
        );
    },
  );

  it('persists before acknowledging and survives an immediate BullMQ failure', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.queueAdd.mockRejectedValueOnce(new Error('redis restarting'));

    await expect(
      enqueueFastAgentParentEvent({ parent, event }),
    ).resolves.toEqual(expect.objectContaining({ queued: true }));
    expect(mocks.insertValues).toHaveBeenCalledWith(
      expect.objectContaining({ parent, event }),
    );
    expect(mocks.insertOnConflict.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.queueAdd.mock.invocationCallOrder[0]!,
    );
    await vi.waitFor(() => expect(errorSpy).toHaveBeenCalledOnce());
    errorSpy.mockRestore();
  });

  it('acknowledges durable admission without waiting for BullMQ', async () => {
    mocks.queueAdd.mockReturnValueOnce(new Promise(() => {}));

    await expect(
      enqueueFastAgentParentEvent({ parent, event }),
    ).resolves.toEqual(expect.objectContaining({ queued: true }));

    expect(mocks.insertOnConflict).toHaveBeenCalledTimes(2);
    expect(mocks.queueAdd).toHaveBeenCalledOnce();
  });

  it('sanitizes nested NUL characters before either durable admission path', async () => {
    const parentWithNul = {
      ...parent,
      conversation: {
        ...parent.conversation,
        threadId: '100.\0' + '1',
      },
    };
    const eventWithNul = {
      ...pullRequestOpenedEvent,
      untrustedTaskGeneratedContext: '> \0<!-- attribution -->',
      pullRequest: {
        ...pullRequestOpenedEvent.pullRequest,
        title: 'Keep\0 delivery ordered',
      },
    };

    await enqueueFastAgentParentEvent({
      parent: parentWithNul,
      event: eventWithNul,
    });
    await enqueueFastAgentParentEventForRun({
      parent: parentWithNul,
      event: eventWithNul,
      runId: 42,
    });

    for (const [values] of mocks.insertValues.mock.calls) {
      expect(values).toEqual(
        expect.objectContaining({
          parent: {
            ...parent,
            conversation: {
              ...parent.conversation,
              threadId: '100.1',
            },
          },
          event: {
            ...eventWithNul,
            untrustedTaskGeneratedContext: '> <!-- attribution -->',
            pullRequest: {
              ...eventWithNul.pullRequest,
              title: 'Keep delivery ordered',
            },
          },
        }),
      );
    }
  });

  it('uses the normalized parent and event for both persistence and idempotency', async () => {
    const parentWithNul = {
      ...parent,
      sessionId: `${parent.sessionId}\0`,
    };
    const eventWithNul = {
      ...pullRequestOpenedEvent,
      pullRequest: {
        ...pullRequestOpenedEvent.pullRequest,
        url: 'https://github.com/acme/web/pull/42\0',
      },
    };
    const normalizedParent = {
      ...parentWithNul,
      sessionId: parent.sessionId,
    };
    const normalizedEvent = {
      ...eventWithNul,
      pullRequest: {
        ...eventWithNul.pullRequest,
        url: 'https://github.com/acme/web/pull/42',
      },
    };
    const expectedEventKey = buildFastAgentParentEventKey({
      parent: normalizedParent,
      event: normalizedEvent,
    });

    await enqueueFastAgentParentEvent({
      parent: parentWithNul,
      event: eventWithNul,
    });
    await enqueueFastAgentParentEventForRun({
      parent: parentWithNul,
      event: eventWithNul,
      runId: 42,
    });

    expect(mocks.insertValues).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        conversationId: parent.sessionId,
        eventKey: expectedEventKey,
        parent: normalizedParent,
        event: normalizedEvent,
      }),
    );
    expect(mocks.insertValues).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        conversationId: parent.sessionId,
        eventKey: expectedEventKey,
        parent: normalizedParent,
        event: normalizedEvent,
      }),
    );
  });

  it('persists and publishes one canonical child-report receipt before waking the parent', async () => {
    await enqueueFastAgentParentEvent({ parent, event });

    expect(mocks.insertValues).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        conversationId: parent.sessionId,
        eventId: 'child_message:message-1:user',
        turnId: 'child_message:message-1',
        eventType: 'roomote_runtime.tool_result',
        role: 'tool',
        payload: expect.objectContaining({
          toolName: 'receive_task_report',
          output: 'Done.',
        }),
      }),
    );
    expect(mocks.publishRefresh).toHaveBeenCalledWith(parent.sessionId, {
      type: 'task_report_admitted',
      eventId: 'child_message:message-1:user',
      taskId: 'child-task',
      admittedAtMs: expect.any(Number),
    });
    expect(mocks.insertOnConflict.mock.invocationCallOrder[1]).toBeLessThan(
      mocks.queueAdd.mock.invocationCallOrder[0]!,
    );
  });

  it('wakes the oldest pending row after the owning turn releases', async () => {
    const lock = Object.assign(vi.fn(), {
      signal: new AbortController().signal,
      abort: vi.fn(),
      abortForShutdown: vi.fn(),
      shutdownCloseoutSettled: Promise.resolve(),
      afterRelease: undefined as undefined | (() => Promise<void>),
    });
    mocks.findPending.mockResolvedValueOnce(pendingRow('pending'));

    wakeFastAgentParentEventsOnTurnRelease(lock, parent.sessionId);
    await lock.afterRelease?.();

    expect(mocks.queueAdd).toHaveBeenCalledWith(
      'deliver',
      { conversationId: parent.sessionId, eventKey: 'key-pending' },
      { jobId: expect.stringMatching(/^key-pending-release-\d+$/) },
    );
  });

  it('builds a stable BullMQ-safe idempotency key', () => {
    const first = buildFastAgentParentEventKey({ parent, event });
    expect(buildFastAgentParentEventKey({ parent, event })).toBe(first);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });

  it('admits each fenced recovery of the same automation occurrence once', () => {
    const automationEvent = {
      type: 'automation_triggered' as const,
      eventId: 'automation-1:2026-09-01T15:11:12.289Z',
      automationId: 'automation-1',
      automationName: 'Nightly scan',
      prompt: 'Find useful work.',
      trigger: 'manual' as const,
    };
    const firstRecovery = buildFastAgentParentEventKey({
      parent,
      event: {
        ...automationEvent,
        launchClaimedAt: '2026-09-01T15:14:52.418Z',
      },
    });
    const retryOfFirstRecovery = buildFastAgentParentEventKey({
      parent,
      event: {
        ...automationEvent,
        launchClaimedAt: '2026-09-01T15:14:52.418Z',
      },
    });
    const secondRecovery = buildFastAgentParentEventKey({
      parent,
      event: {
        ...automationEvent,
        launchClaimedAt: '2026-09-01T15:24:00.000Z',
      },
    });

    expect(retryOfFirstRecovery).toBe(firstRecovery);
    expect(secondRecovery).not.toBe(firstRecovery);
  });

  it('releases a Fast automation launch claim only after delivery settles', async () => {
    const eventClaimedAt = new Date('2026-09-01T15:11:12.289Z');
    const launchClaimedAt = new Date('2026-09-01T15:14:52.418Z');
    const automationEvent = {
      type: 'automation_triggered' as const,
      eventId: `automation-1:${eventClaimedAt.toISOString()}`,
      automationId: 'automation-1',
      automationName: 'Nightly scan',
      launchClaimedAt: launchClaimedAt.toISOString(),
      prompt: 'Find useful work.',
      trigger: 'manual' as const,
    };
    const row = pendingRow('automation-event', automationEvent);
    mocks.findPending
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(undefined);

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: row.eventKey,
    });

    expect(mocks.recordAutomationOutcome).toHaveBeenCalledWith(
      expect.anything(),
      {
        id: 'automation-1',
        launchClaimedAt,
        lastRunAt: eventClaimedAt,
        status: 'succeeded',
      },
    );
  });

  it('records webhook success without a shared launch claim', async () => {
    const occurrenceAt = new Date('2026-09-25T10:02:00.000Z');
    const webhookEvent: FastAgentParentEvent = {
      type: 'automation_triggered',
      eventId: 'automation-1:webhook:00000000-0000-4000-8000-000000000001',
      automationId: 'automation-1',
      automationName: 'Webhook report',
      occurrenceAt: occurrenceAt.toISOString(),
      prompt: 'Review the supplied event.',
      trigger: 'webhook',
    };
    const row = pendingRow('automation-webhook-success', webhookEvent);
    mocks.findPending
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(undefined);

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: row.eventKey,
    });

    expect(mocks.recordAutomationOutcome).toHaveBeenCalledWith(
      expect.anything(),
      { id: 'automation-1', lastRunAt: occurrenceAt, status: 'succeeded' },
    );
  });

  it('records terminal webhook failure without a shared launch claim', async () => {
    const occurrenceAt = new Date('2026-09-25T10:02:00.000Z');
    const webhookEvent: FastAgentParentEvent = {
      type: 'automation_triggered',
      eventId: 'automation-1:webhook:00000000-0000-4000-8000-000000000002',
      automationId: 'automation-1',
      automationName: 'Webhook report',
      occurrenceAt: occurrenceAt.toISOString(),
      prompt: 'Review the supplied event.',
      trigger: 'webhook',
    };
    const row = pendingRow('automation-webhook-failure', webhookEvent);
    mocks.findPending
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(undefined);
    mocks.deliver.mockRejectedValueOnce(
      new mocks.DeliveryError('webhook run failed', {
        replyPosted: false,
        permanent: true,
      }),
    );

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: row.eventKey,
    });

    expect(mocks.recordAutomationOutcome).toHaveBeenCalledWith(
      expect.anything(),
      {
        id: 'automation-1',
        lastRunAt: occurrenceAt,
        status: 'failed',
        error: 'webhook run failed',
      },
    );
  });

  it('records the new occurrence time for a manual retry', async () => {
    const failedOccurrenceAt = new Date('2026-09-25T09:00:00.000Z');
    const retryClaimedAt = new Date('2026-09-25T10:00:00.000Z');
    const manualRetryEvent: FastAgentParentEvent = {
      type: 'automation_triggered',
      eventId: `automation-1:${failedOccurrenceAt.toISOString()}`,
      automationId: 'automation-1',
      automationName: 'Webhook report',
      launchClaimedAt: retryClaimedAt.toISOString(),
      occurrenceAt: retryClaimedAt.toISOString(),
      prompt: 'Review the saved report.',
      trigger: 'manual',
    };
    const row = pendingRow('automation-manual-retry', manualRetryEvent);
    mocks.findPending
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(undefined);

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: row.eventKey,
    });

    expect(mocks.recordAutomationOutcome).toHaveBeenCalledWith(
      expect.anything(),
      {
        id: 'automation-1',
        launchClaimedAt: retryClaimedAt,
        lastRunAt: retryClaimedAt,
        status: 'succeeded',
      },
    );
  });

  it('records a permanent Fast automation delivery failure', async () => {
    const launchClaimedAt = new Date('2026-09-01T14:25:14.129Z');
    const automationEvent = {
      type: 'automation_triggered' as const,
      eventId: `automation-1:${launchClaimedAt.toISOString()}`,
      automationId: 'automation-1',
      automationName: 'Nightly scan',
      launchClaimedAt: launchClaimedAt.toISOString(),
      prompt: 'Find useful work.',
      trigger: 'manual' as const,
    };
    const row = pendingRow('automation-event', automationEvent);
    mocks.findPending
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(undefined);
    mocks.deliver.mockRejectedValueOnce(
      new mocks.DeliveryError('parent session missing', {
        replyPosted: false,
        permanent: true,
      }),
    );

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: row.eventKey,
    });

    expect(mocks.recordAutomationOutcome).toHaveBeenCalledWith(
      expect.anything(),
      {
        id: 'automation-1',
        launchClaimedAt,
        lastRunAt: launchClaimedAt,
        status: 'failed',
        error: 'parent session missing',
      },
    );
  });

  it('records the outcome of a scheduled wakeup turn once delivery settles', async () => {
    const wakeupEvent = {
      type: 'scheduled_wakeup' as const,
      eventId: 'wakeup-1:3',
      wakeupId: 'wakeup-1',
      name: 'Check PR #85',
      prompt: 'Check whether PR #85 merged.',
      runNumber: 3,
      maxRuns: null,
      firedAt: '2026-09-04T17:10:00.000Z',
      nextRunAt: '2026-09-04T17:20:00.000Z',
      reportPolicy: 'only_when_notable' as const,
      createdByUserId: 'user-1',
    };
    const row = pendingRow('wakeup-event', wakeupEvent);
    mocks.findPending
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(undefined);

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: row.eventKey,
    });

    expect(mocks.recordWakeupOutcome).toHaveBeenCalledWith({
      id: 'wakeup-1',
      status: 'succeeded',
    });
    expect(mocks.recordAutomationOutcome).not.toHaveBeenCalled();
  });

  it('counts a permanent delivery failure against the scheduled wakeup', async () => {
    const wakeupEvent = {
      type: 'scheduled_wakeup' as const,
      eventId: 'wakeup-1:4',
      wakeupId: 'wakeup-1',
      name: 'Check PR #85',
      prompt: 'Check whether PR #85 merged.',
      runNumber: 4,
      maxRuns: null,
      firedAt: '2026-09-04T17:20:00.000Z',
      nextRunAt: null,
      reportPolicy: 'always' as const,
      createdByUserId: 'user-1',
    };
    const row = pendingRow('wakeup-event', wakeupEvent);
    mocks.findPending
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(undefined);
    mocks.deliver.mockRejectedValueOnce(
      new mocks.DeliveryError('parent session missing', {
        replyPosted: false,
        permanent: true,
      }),
    );

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: row.eventKey,
    });

    expect(mocks.recordWakeupOutcome).toHaveBeenCalledWith({
      id: 'wakeup-1',
      status: 'failed',
      error: 'parent session missing',
    });
  });
  it('records success when delivery fails after a reply was posted', async () => {
    const launchClaimedAt = new Date('2026-09-01T15:18:41.782Z');
    const automationEvent = {
      type: 'automation_triggered' as const,
      eventId: `automation-1:${launchClaimedAt.toISOString()}`,
      automationId: 'automation-1',
      automationName: 'Nightly scan',
      launchClaimedAt: launchClaimedAt.toISOString(),
      prompt: 'Find useful work.',
      trigger: 'manual' as const,
    };
    const row = pendingRow('automation-replied', automationEvent);
    mocks.findPending
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(undefined);
    mocks.deliver.mockRejectedValueOnce(
      new mocks.DeliveryError('transcript persistence failed', {
        replyPosted: true,
      }),
    );

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: row.eventKey,
    });

    expect(mocks.recordAutomationOutcome).toHaveBeenCalledWith(
      expect.anything(),
      {
        id: 'automation-1',
        launchClaimedAt,
        lastRunAt: launchClaimedAt,
        status: 'succeeded',
      },
    );
  });

  it('uses the stable event key as the sole durable admission claim', async () => {
    const eventKey = buildFastAgentParentEventKey({ parent, event });

    await enqueueFastAgentParentEvent({ parent, event });

    expect(mocks.insertValues).toHaveBeenCalledWith(
      expect.objectContaining({ eventKey }),
    );
    expect(mocks.insertOnConflict).toHaveBeenCalledWith({
      target: 'event_key',
    });
  });

  it('locks the run row before admitting a PR-open event', async () => {
    const result = await enqueueFastAgentParentEventForRun({
      parent,
      event: pullRequestOpenedEvent,
      runId: pullRequestOpenedEvent.runId,
    });

    expect(result).toEqual(expect.objectContaining({ queued: true }));
    expect(mocks.selectForUpdate).toHaveBeenCalledWith('update');
    expect(mocks.insertOnConflict).toHaveBeenCalledWith({
      target: 'event_key',
    });
    expect(mocks.queueAdd).toHaveBeenCalledOnce();
  });

  it.each([RunStatus.Completed, RunStatus.Failed, RunStatus.Canceled])(
    'skips PR-open admission after %s settlement',
    async (status) => {
      mocks.selectForUpdate.mockResolvedValueOnce([{ status }]);

      const result = await enqueueFastAgentParentEventForRun({
        parent,
        event: pullRequestOpenedEvent,
        runId: pullRequestOpenedEvent.runId,
      });

      expect(result).toEqual(expect.objectContaining({ queued: false }));
      expect(mocks.insertValues).not.toHaveBeenCalled();
      expect(mocks.queueAdd).not.toHaveBeenCalled();
    },
  );

  it('still admits PR-open while the run is idle', async () => {
    mocks.selectForUpdate.mockResolvedValueOnce([{ status: RunStatus.Idle }]);

    await expect(
      enqueueFastAgentParentEventForRun({
        parent,
        event: pullRequestOpenedEvent,
        runId: pullRequestOpenedEvent.runId,
      }),
    ).resolves.toEqual(expect.objectContaining({ queued: true }));
  });

  it('drains one parent in durable creation order under one turn lock', async () => {
    const first = pendingRow('event-1', { ...event, messageId: 'message-1' });
    const second = pendingRow('event-2', { ...event, messageId: 'message-2' });
    mocks.findPending
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(undefined);

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: first.eventKey,
    });

    expect(mocks.acquireLock).toHaveBeenCalledOnce();
    expect(mocks.deliver).toHaveBeenCalledTimes(2);
    expect(mocks.deliver.mock.calls[0]?.[0]?.event.messageId).toBe('message-1');
    expect(mocks.deliver.mock.calls[1]?.[0]?.event.messageId).toBe('message-2');
    expect(mocks.releaseLock).toHaveBeenCalledOnce();
  });

  it.each(['merged', 'closed'] as const)(
    'keeps a newer %s pull request event ahead of a stale child closeout idempotently',
    async (status) => {
      const terminalEvent: FastAgentParentEvent = {
        type: 'pull_request_status_changed',
        taskId: event.taskId,
        runId: event.runId,
        taskUrl: 'https://roomote.test/task/child-task',
        pullRequest: {
          provider: 'github',
          host: null,
          repository: 'RooCodeInc/Roomote',
          number: 1887,
          title: 'Release Roomote 1.0.0',
          url: 'https://github.com/RooCodeInc/Roomote/pull/1887',
          status,
        },
        status,
        actorLogin: 'maintainer',
      };
      const staleCloseout: FastAgentParentEvent = {
        ...event,
        messageId: `stale-after-${status}`,
        message: 'The pull request remains draft and unpublished.',
      };
      const terminalRow = pendingRow(`pr-${status}`, terminalEvent);
      const staleRow = pendingRow(`stale-${status}`, staleCloseout);
      mocks.findPending
        .mockResolvedValueOnce(terminalRow)
        .mockResolvedValueOnce(terminalRow)
        .mockResolvedValueOnce(staleRow)
        .mockResolvedValueOnce(undefined);

      await drainFastAgentParentEvents({
        conversationId: parent.sessionId,
        eventKey: staleRow.eventKey,
      });
      await drainFastAgentParentEvents({
        conversationId: parent.sessionId,
        eventKey: staleRow.eventKey,
      });

      expect(mocks.deliver).toHaveBeenCalledTimes(2);
      expect(mocks.deliver.mock.calls.map(([params]) => params.event)).toEqual([
        terminalEvent,
        staleCloseout,
      ]);
    },
  );

  it('re-runs an interrupted inline-admitted human turn as a resumption', async () => {
    const inlineRow = {
      ...pendingRow('inline-1', {
        type: 'human_follow_up' as const,
        eventId: '100.2',
        currentMessageId: '100.2',
        userId: 'user-1',
        question: 'What broke?',
      }),
      admission: 'inline' as const,
      claimedUntil: null,
    };
    mocks.findPending
      .mockResolvedValueOnce(inlineRow)
      .mockResolvedValueOnce(inlineRow)
      // The resumed run settled its own row.
      .mockResolvedValueOnce({ deliveredAt: new Date(), discardedAt: null })
      .mockResolvedValueOnce(undefined);
    mocks.acquireLock.mockResolvedValueOnce(mocks.releaseLock);
    let boundDuringDelivery:
      | { durableRowId?: string; durableResume?: () => Promise<void> }
      | undefined;
    mocks.deliver.mockImplementationOnce(async () => {
      const lock = mocks.releaseLock as typeof mocks.releaseLock & {
        durableRowId?: string;
        durableResume?: () => Promise<void>;
      };
      boundDuringDelivery = {
        durableRowId: lock.durableRowId,
        durableResume: lock.durableResume,
      };
      return 'delivered';
    });

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: inlineRow.eventKey,
    });

    expect(mocks.deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        event: inlineRow.event,
        resumedAfterInterruption: true,
        durableAdmission: { eventId: 'inline-1' },
      }),
      mocks.releaseLock,
    );
    // While the resumed turn runs, its row is bound to the lock so a process
    // shutdown that aborts it during setup can still release the claim and
    // wake the queue; the binding does not outlive the delivery.
    expect(boundDuringDelivery?.durableRowId).toBe('inline-1');
    await boundDuringDelivery?.durableResume?.();
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      'deliver',
      { conversationId: parent.sessionId, eventKey: inlineRow.eventKey },
      { jobId: inlineRow.eventKey },
    );
    expect(
      (mocks.releaseLock as { durableRowId?: string }).durableRowId,
    ).toBeUndefined();
    // The resumed run settled its own row; the drain must not overwrite
    // that settlement (a replay-withdrawn row would otherwise also read as
    // delivered, losing its recorded reason).
    expect(
      mocks.updateSet.mock.calls.some(
        ([value]) =>
          value && typeof value === 'object' && 'deliveredAt' in value,
      ),
    ).toBe(false);
  });

  it('finishes quietly when the resumed run parks itself for a scheduled retry', async () => {
    const inlineRow = {
      ...pendingRow('inline-4', {
        type: 'human_follow_up' as const,
        eventId: '100.5',
        currentMessageId: '100.5',
        userId: 'user-1',
        question: 'Any luck?',
      }),
      admission: 'inline' as const,
      claimedUntil: null,
    };
    mocks.findPending
      .mockResolvedValueOnce(inlineRow)
      .mockResolvedValueOnce(inlineRow);
    const parked = new Error('parked');
    parked.name = 'FastAgentDurableRetryScheduledError';
    mocks.deliver.mockRejectedValueOnce(
      new mocks.DeliveryError('wrapped', { replyPosted: false, cause: parked }),
    );

    await expect(
      drainFastAgentParentEvents({
        conversationId: parent.sessionId,
        eventKey: inlineRow.eventKey,
      }),
    ).resolves.toBeUndefined();

    // No failure recorded on the row and no BullMQ failure: the row already
    // carries its retry time and its delayed wakeup is queued.
    expect(
      mocks.updateSet.mock.calls.some(
        ([value]) =>
          value &&
          typeof value === 'object' &&
          'lastError' in value &&
          value.lastError,
      ),
    ).toBe(false);
    expect(mocks.releaseLock).toHaveBeenCalled();
  });

  it('leaves a resumed inline turn pending when the run deferred itself', async () => {
    const inlineRow = {
      ...pendingRow('inline-2', {
        type: 'human_follow_up' as const,
        eventId: '100.3',
        currentMessageId: '100.3',
        userId: 'user-1',
        question: 'Still there?',
      }),
      admission: 'inline' as const,
      claimedUntil: null,
    };
    mocks.findPending
      .mockResolvedValueOnce(inlineRow)
      .mockResolvedValueOnce(inlineRow)
      // The run released its claim without settling: its terminal
      // revocation did not land, so recovery still owns the outcome.
      .mockResolvedValueOnce({ deliveredAt: null, discardedAt: null });
    mocks.acquireLock.mockResolvedValueOnce(mocks.releaseLock);
    mocks.deliver.mockResolvedValueOnce('delivered');

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: inlineRow.eventKey,
    });

    expect(mocks.deliver).toHaveBeenCalledTimes(1);
    // Not settled here and not re-run in a loop; the sweep retries later.
    expect(
      mocks.updateSet.mock.calls.some(
        ([value]) =>
          value && typeof value === 'object' && 'deliveredAt' in value,
      ),
    ).toBe(false);
    expect(mocks.releaseLock).toHaveBeenCalled();
  });

  it('re-runs a scheduled retry row as a retry resumption with queue wakeups bound', async () => {
    const retryRow = {
      ...pendingRow('inline-3', {
        type: 'human_follow_up' as const,
        eventId: '100.4',
        currentMessageId: '100.4',
        userId: 'user-1',
        question: 'Still failing?',
      }),
      admission: 'inline' as const,
      claimedUntil: null,
      retryAt: new Date(Date.now() - 10),
      inferenceRetries: 2,
    };
    mocks.findPending
      .mockResolvedValueOnce(retryRow)
      .mockResolvedValueOnce(retryRow)
      .mockResolvedValueOnce({ deliveredAt: new Date(), discardedAt: null })
      .mockResolvedValueOnce(undefined);

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: retryRow.eventKey,
    });

    const [params] = mocks.deliver.mock.calls[0]!;
    expect(params).toMatchObject({
      resumedAfterInferenceRetry: true,
      durableAdmission: { eventId: 'inline-3', inferenceRetries: 2 },
    });
    expect(params.resumedAfterInterruption).toBeUndefined();
    // An inline row keeps its retry time: the resumed run reads it.
    expect(mocks.updateSet.mock.calls[0]?.[0]).not.toHaveProperty('retryAt');

    // A second park schedules its own delayed wakeup keyed by the time.
    const retryAt = new Date(Date.now() + 30_000);
    await params.requestDurableRetry(retryAt);
    const [name, request, options] = mocks.queueAdd.mock.lastCall!;
    expect(name).toBe('deliver');
    expect(request).toEqual({
      conversationId: parent.sessionId,
      eventKey: retryRow.eventKey,
    });
    expect(options.jobId).toBe(
      `${retryRow.eventKey}-retry-${retryAt.getTime()}`,
    );
    expect(options.delay).toBeGreaterThan(29_000);
    expect(options.delay).toBeLessThanOrEqual(30_000);

    // An interruption of the resumed run wakes the queue at once.
    await params.requestDurableResume();
    expect(mocks.queueAdd).toHaveBeenLastCalledWith(
      'deliver',
      { conversationId: parent.sessionId, eventKey: retryRow.eventKey },
      { jobId: retryRow.eventKey },
    );
  });

  it('durably enqueues setup continuation after resumed zero-match discovery', async () => {
    const setupEvent = {
      type: 'human_follow_up' as const,
      eventId: 'setup-state-1',
      currentMessageId: 'setup-state-1',
      userId: 'user-1',
      question:
        '<platform_event>{"type":"setup_state_changed"}</platform_event>',
      turnSource: 'platform_event' as const,
      platformEventKind: 'setup' as const,
      platformEventVisibility: 'required' as const,
      setupSession: true,
      setupContext: {
        sessionId: parent.sessionId,
        fastConversationId: parent.sessionId,
        setupSnapshot: JSON.stringify({
          integrationDiscovery: { completed: false },
          rail: { source: 'ready' },
        }),
        starterTaskOptions: [],
      },
    };
    const row = {
      ...pendingRow('setup-inline', setupEvent),
      admission: 'inline' as const,
      claimedUntil: null,
      retryAt: null,
      inferenceRetries: 0,
    };
    mocks.findPending
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce({ deliveredAt: new Date(), discardedAt: null })
      .mockResolvedValueOnce(undefined);
    mocks.deliver.mockImplementationOnce(async (params) => {
      await params.onSetupIntegrationDiscoveryCompleted();
      return 'delivered';
    });

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: row.eventKey,
    });

    expect(mocks.insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        parent,
        event: expect.objectContaining({
          eventId: 'setup-state-1:integration-discovery-completed',
          currentMessageId: 'setup-state-1:integration-discovery-completed',
          setupContext: expect.objectContaining({
            setupSnapshot: expect.stringContaining('"completed":true'),
          }),
        }),
      }),
    );
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      'deliver',
      expect.objectContaining({ conversationId: parent.sessionId }),
      expect.objectContaining({
        jobId: expect.any(String),
      }),
    );
  });

  it('leaves scheduled retries alone until their time', async () => {
    mocks.findPending.mockResolvedValueOnce(undefined);

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: 'key-idle',
    });

    const [query] = mocks.findPending.mock.calls[0]!;
    expect(JSON.stringify(query.where)).toContain('retry_at');
  });

  it('re-adds delayed wakeups for scheduled retries during recovery', async () => {
    const retryAt = new Date(Date.now() + 20_000);
    mocks.selectRows
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { conversationId: parent.sessionId, eventKey: 'key-sched', retryAt },
      ]);

    await expect(recoverPendingFastAgentParentEvents()).resolves.toBe(0);

    expect(mocks.queueAdd).toHaveBeenCalledOnce();
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      'deliver',
      { conversationId: parent.sessionId, eventKey: 'key-sched' },
      expect.objectContaining({
        jobId: `key-sched-retry-${retryAt.getTime()}`,
      }),
    );
  });

  it('returns a retryable busy signal without occupying a worker slot', async () => {
    const first = pendingRow('event-1');
    mocks.findPending.mockResolvedValueOnce(first);
    mocks.acquireLock.mockResolvedValueOnce(null);

    await expect(
      drainFastAgentParentEvents({
        conversationId: parent.sessionId,
        eventKey: first.eventKey,
      }),
    ).rejects.toBeInstanceOf(FastAgentParentBusyError);
    expect(mocks.acquireLock).toHaveBeenCalledWith({
      conversation: parent.conversation,
      maxWaitMs: 0,
    });
    expect(mocks.deliver).not.toHaveBeenCalled();
  });

  it('admits a PR-open event before retrying delivery for a busy parent', async () => {
    const pullRequestOpened = {
      type: 'pull_request_opened' as const,
      taskId: 'child-task',
      runId: 42,
      taskUrl: 'https://roomote.example/task/child-task',
      pullRequest: {
        provider: 'github' as const,
        host: 'github.com',
        repository: 'acme/web',
        number: 42,
        title: '[Fix] Keep delivery asynchronous',
        url: 'https://github.com/acme/web/pull/42',
        status: 'draft' as const,
      },
    };
    const row = pendingRow('pr-opened', pullRequestOpened);
    mocks.findPending.mockResolvedValueOnce(row);
    mocks.acquireLock.mockResolvedValueOnce(null);

    await expect(
      enqueueFastAgentParentEvent({ parent, event: pullRequestOpened }),
    ).resolves.toEqual(expect.objectContaining({ queued: true }));
    await expect(
      drainFastAgentParentEvents({
        conversationId: parent.sessionId,
        eventKey: row.eventKey,
      }),
    ).rejects.toBeInstanceOf(FastAgentParentBusyError);

    expect(mocks.insertOnConflict).toHaveBeenCalled();
    expect(mocks.deliver).not.toHaveBeenCalled();
  });

  it('delivers PR-open before a later task-settled event', async () => {
    const pullRequestOpened = {
      type: 'pull_request_opened' as const,
      taskId: 'child-task',
      runId: 42,
      taskUrl: 'https://roomote.example/task/child-task',
      pullRequest: {
        provider: 'github' as const,
        host: 'github.com',
        repository: 'acme/web',
        number: 42,
        title: '[Fix] Keep delivery ordered',
        url: 'https://github.com/acme/web/pull/42',
        status: 'draft' as const,
      },
    };
    const taskSettled = {
      type: 'task_settled' as const,
      taskId: 'child-task',
      runId: 42,
      status: 'idle' as const,
      taskUrl: 'https://roomote.example/task/child-task',
      pullRequests: [pullRequestOpened.pullRequest],
    };
    const first = pendingRow('pr-opened', pullRequestOpened);
    const second = pendingRow('task-settled', taskSettled);
    mocks.findPending
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(undefined);

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: first.eventKey,
    });

    expect(
      mocks.deliver.mock.calls.map(([params]) => params.event.type),
    ).toEqual(['pull_request_opened', 'task_settled']);
  });

  it('delivers a durable human follow-up after response finalization releases the lock', async () => {
    const humanFollowUp = {
      type: 'human_follow_up' as const,
      eventId: '100.003',
      currentMessageId: '100.003',
      userId: 'user-2',
      question: 'Use the corrected requirement.',
    };
    const row = pendingRow('human-follow-up', humanFollowUp);
    mocks.findPending
      // The first wakeup overlaps the response finalization window.
      .mockResolvedValueOnce(row)
      // The retry acquires the released lock and drains the same durable row.
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(undefined);
    mocks.acquireLock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(mocks.releaseLock);

    const request = {
      conversationId: parent.sessionId,
      eventKey: row.eventKey,
    };
    await expect(drainFastAgentParentEvents(request)).rejects.toBeInstanceOf(
      FastAgentParentBusyError,
    );
    await drainFastAgentParentEvents(request);

    expect(mocks.deliver).toHaveBeenCalledOnce();
    expect(mocks.deliver).toHaveBeenCalledWith(
      { parent, event: humanFollowUp },
      mocks.releaseLock,
    );
    expect(mocks.releaseLock).toHaveBeenCalledOnce();
  });

  it('skips a queued follow-up its sender withdrew after the drain read it', async () => {
    const withdrawn = pendingRow('withdrawn-follow-up', {
      type: 'human_follow_up' as const,
      eventId: 'web-client-1',
      currentMessageId: 'web-client-1',
      userId: 'user-2',
      question: 'Never mind.',
      webFollowUp: true,
    });
    const next = pendingRow('next-event', { ...event, messageId: 'message-2' });
    mocks.findPending
      .mockResolvedValueOnce(withdrawn)
      // The lookup still sees the row as pending...
      .mockResolvedValueOnce(withdrawn)
      .mockResolvedValueOnce(next)
      .mockResolvedValueOnce(undefined);
    // ...but the withdrawal commits first, so the attempt start claims nothing.
    mocks.updateReturning.mockResolvedValueOnce([]);

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: withdrawn.eventKey,
    });

    expect(mocks.deliver).toHaveBeenCalledOnce();
    expect(mocks.deliver.mock.calls[0]?.[0]?.event).toEqual(next.event);
    // The attempt starts only on a still-pending row, and clears a queued
    // row's elapsed retry time so a withdrawal sees it in flight.
    expect(mocks.updateWhere.mock.calls[0]?.[0]).toEqual([
      ['id', withdrawn.id],
      'delivered_at',
      'discarded_at',
    ]);
    expect(mocks.updateSet.mock.calls[0]?.[0]).toMatchObject({
      retryAt: null,
    });
  });

  it.each([
    ['child_message', false],
    ['child_message', true],
    ['scheduled_wakeup', false],
    ['scheduled_wakeup', true],
  ] as const)(
    'settles only the user-stopped %s attempt without retrying or consuming unrelated events (replyPosted=%s)',
    async (eventType, replyPosted) => {
      const first = pendingRow(
        'stopped-event',
        eventType === 'child_message'
          ? event
          : {
              type: 'scheduled_wakeup',
              eventId: 'wakeup-1:1',
              wakeupId: 'wakeup-1',
              name: 'Check PR',
              prompt: 'Check whether the PR merged.',
              runNumber: 1,
              maxRuns: null,
              firedAt: new Date().toISOString(),
              nextRunAt: null,
              reportPolicy: 'always',
              createdByUserId: 'user-1',
            },
      );
      const second = pendingRow('unrelated-event', {
        ...event,
        messageId: 'unrelated-message',
      });
      const controller = new AbortController();
      const stopped = new mocks.SessionStoppedError('Stopped by the user.');
      mocks.releaseLock.signal = controller.signal;
      mocks.findPending
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(second);
      mocks.deliver.mockImplementationOnce(async () => {
        controller.abort(stopped);
        throw new mocks.DeliveryError(stopped.message, {
          replyPosted,
          cause: stopped,
        });
      });

      await drainFastAgentParentEvents({
        conversationId: parent.sessionId,
        eventKey: first.eventKey,
      });

      expect(mocks.deliver).toHaveBeenCalledOnce();
      expect(mocks.findPending).toHaveBeenCalledTimes(2);
      expect(mocks.queueAdd).not.toHaveBeenCalled();
      const settlement = mocks.updateSet.mock.calls[1]![0];
      expect(settlement).toMatchObject(
        replyPosted
          ? { deliveredAt: expect.any(Date) }
          : { discardedAt: expect.any(Date), lastError: stopped.message },
      );
      expect(mocks.updateWhere.mock.calls[1]![0]).toEqual(['id', first.id]);
      expect(mocks.releaseLock).toHaveBeenCalledOnce();
      if (eventType === 'scheduled_wakeup') {
        expect(mocks.recordWakeupOutcome).toHaveBeenCalledWith({
          id: 'wakeup-1',
          status: replyPosted ? 'succeeded' : 'failed',
          ...(replyPosted ? {} : { error: stopped.message }),
        });
      }

      // A fresh owner can still deliver the unrelated event.
      mocks.releaseLock.signal = new AbortController().signal;
      mocks.findPending
        .mockResolvedValueOnce(second)
        .mockResolvedValueOnce(undefined);
      await drainFastAgentParentEvents({
        conversationId: parent.sessionId,
        eventKey: second.eventKey,
      });
      expect(mocks.deliver).toHaveBeenCalledTimes(2);
      expect(mocks.deliver.mock.calls[1]![0].event).toEqual(second.event);
    },
  );

  it('does not discard a platform event on a resumable process interruption', async () => {
    const first = pendingRow('interrupted-event');
    const controller = new AbortController();
    mocks.releaseLock.signal = controller.signal;
    mocks.findPending.mockResolvedValueOnce(first).mockResolvedValueOnce(first);
    mocks.deliver.mockImplementationOnce(async () => {
      const shutdown = new Error('Process is shutting down.');
      controller.abort(shutdown);
      throw new mocks.DeliveryError(shutdown.message, {
        replyPosted: false,
        cause: shutdown,
      });
    });
    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: first.eventKey,
    });
    expect(mocks.updateSet.mock.calls[1]![0]).toMatchObject({
      retryAt: expect.any(Date),
    });
    expect(mocks.updateSet.mock.calls[1]![0]).not.toHaveProperty('discardedAt');
  });

  it('parks a transiently failing head with backoff and holds the events behind it', async () => {
    const first = pendingRow('event-1');
    const second = pendingRow('event-2', { ...event, messageId: 'message-2' });
    mocks.findPending
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    mocks.deliver.mockRejectedValueOnce(new Error('provider offline'));
    const before = Date.now();

    // Resolves: failing the job would retry it within seconds.
    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: first.eventKey,
    });

    // Order is preserved: the second event is not delivered around the head.
    expect(mocks.deliver).toHaveBeenCalledOnce();
    const parked = mocks.updateSet.mock.calls
      .map(([values]) => values as { retryAt?: Date; lastError?: string })
      .find((values) => values.retryAt);
    expect(parked?.lastError).toBe('provider offline');
    expect(parked!.retryAt!.getTime() - before).toBeGreaterThanOrEqual(
      getFastAgentParentEventRetryDelayMs(1) - 50,
    );
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      'deliver',
      { conversationId: parent.sessionId, eventKey: first.eventKey },
      expect.objectContaining({ delay: expect.any(Number) }),
    );
    expect(mocks.releaseLock).toHaveBeenCalledOnce();
  });

  it('does not deliver an event held behind a parked head', async () => {
    const second = pendingRow('event-2', { ...event, messageId: 'message-2' });
    mocks.findPending.mockResolvedValue(second);
    // An older worker-queued event in this conversation is waiting out its
    // backoff.
    mocks.selectRows.mockResolvedValue([{ id: 'event-1' }]);

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: second.eventKey,
    });

    expect(mocks.acquireLock).not.toHaveBeenCalled();
    expect(mocks.deliver).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid_credentials'],
    ['insufficient_credits'],
    ['model_unavailable'],
  ])(
    'discards an event whose inference failure cannot succeed on retry (%s) and continues',
    async (reason) => {
      const first = pendingRow('event-1');
      const second = pendingRow('event-2', {
        ...event,
        messageId: 'message-2',
      });
      mocks.findPending
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(second)
        .mockResolvedValueOnce(undefined);
      mocks.deliver
        .mockRejectedValueOnce(inferenceError(reason, true))
        .mockResolvedValueOnce('delivered');

      await drainFastAgentParentEvents({
        conversationId: parent.sessionId,
        eventKey: first.eventKey,
      });

      const discarded = mocks.updateSet.mock.calls
        .map(([values]) => values as { discardedAt?: Date; retryAt?: Date })
        .filter((values) => values.discardedAt);
      expect(discarded).toHaveLength(1);
      // Settled, not parked: nothing schedules another attempt.
      expect(
        mocks.updateSet.mock.calls.some(
          ([values]) => (values as { retryAt?: Date }).retryAt,
        ),
      ).toBe(false);
      expect(mocks.deliver).toHaveBeenCalledTimes(2);
    },
  );

  it('retries an inference failure that is not terminal instead of discarding it', async () => {
    const first = pendingRow('event-1');
    mocks.findPending.mockResolvedValueOnce(first).mockResolvedValueOnce(first);
    // Includes a generic provider rejection: a rebuilt session can still
    // succeed, so it is retried within the attempt budget.
    mocks.deliver.mockRejectedValueOnce(
      inferenceError('provider_error', false),
    );

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: first.eventKey,
    });

    const writes = mocks.updateSet.mock.calls.map(
      ([values]) => values as { discardedAt?: Date; retryAt?: Date },
    );
    expect(writes.some((values) => values.discardedAt)).toBe(false);
    expect(writes.some((values) => values.retryAt)).toBe(true);
  });

  it('abandons an event that has used its attempt budget without delivering it again', async () => {
    const spent = {
      ...pendingRow('event-1'),
      attempts: FAST_AGENT_PARENT_EVENT_MAX_ATTEMPTS,
      lastError: 'provider offline',
    };
    mocks.findPending
      .mockResolvedValueOnce(spent)
      .mockResolvedValueOnce(spent)
      .mockResolvedValueOnce(undefined);

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: spent.eventKey,
    });

    expect(mocks.deliver).not.toHaveBeenCalled();
    const discarded = mocks.updateSet.mock.calls
      .map(([values]) => values as { discardedAt?: Date; lastError?: string })
      .find((values) => values.discardedAt);
    expect(discarded?.lastError).toContain(
      `Gave up after ${FAST_AGENT_PARENT_EVENT_MAX_ATTEMPTS} delivery attempts.`,
    );
    expect(discarded?.lastError).toContain('provider offline');
  });

  it('abandons an attempted event once it is too old, but still delivers one never attempted', async () => {
    const old = new Date(Date.now() - FAST_AGENT_PARENT_EVENT_MAX_AGE_MS - 1);
    const attempted = { ...pendingRow('event-1'), attempts: 3, createdAt: old };
    // The worker never reached this one (for example it was down), so it is
    // still owed its first delivery however long it waited.
    const neverAttempted = {
      ...pendingRow('event-2', { ...event, messageId: 'message-2' }),
      createdAt: old,
    };
    mocks.findPending
      .mockResolvedValueOnce(attempted)
      .mockResolvedValueOnce(attempted)
      .mockResolvedValueOnce(neverAttempted)
      .mockResolvedValueOnce(undefined);

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: attempted.eventKey,
    });

    expect(mocks.deliver).toHaveBeenCalledOnce();
    expect(mocks.deliver.mock.calls[0]![0]).toMatchObject({
      event: { messageId: 'message-2' },
    });
  });

  it('leaves a failing inline turn to its own retry scheduling', async () => {
    const inline = { ...pendingRow('event-1'), admission: 'inline' as const };
    mocks.findPending
      .mockResolvedValueOnce(inline)
      .mockResolvedValueOnce(inline);
    mocks.deliver.mockRejectedValueOnce(new Error('provider offline'));

    await expect(
      drainFastAgentParentEvents({
        conversationId: parent.sessionId,
        eventKey: inline.eventKey,
      }),
    ).rejects.toThrow('provider offline');
    expect(
      mocks.updateSet.mock.calls.some(
        ([values]) => (values as { retryAt?: Date }).retryAt,
      ),
    ).toBe(false);
  });

  it('backs off exponentially from 30 seconds up to two hours', () => {
    expect(getFastAgentParentEventRetryDelayMs(1)).toBe(30_000);
    expect(getFastAgentParentEventRetryDelayMs(2)).toBe(60_000);
    expect(getFastAgentParentEventRetryDelayMs(5)).toBe(480_000);
    expect(getFastAgentParentEventRetryDelayMs(9)).toBe(2 * 60 * 60 * 1_000);
    expect(getFastAgentParentEventRetryDelayMs(500)).toBe(2 * 60 * 60 * 1_000);
    // The whole budget spans more than a day, so a provider outage is ridden
    // out, and is still finite.
    const total = Array.from(
      { length: FAST_AGENT_PARENT_EVENT_MAX_ATTEMPTS },
      (_, index) => getFastAgentParentEventRetryDelayMs(index + 1),
    ).reduce((sum, delay) => sum + delay, 0);
    expect(total).toBeGreaterThan(24 * 60 * 60 * 1_000);
  });

  it('discards a permanent head failure and continues to the next event', async () => {
    const first = pendingRow('event-1');
    const second = pendingRow('event-2', { ...event, messageId: 'message-2' });
    mocks.findPending
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(undefined);
    mocks.deliver
      .mockRejectedValueOnce(
        new mocks.DeliveryError('parent gone', {
          replyPosted: false,
          permanent: true,
        }),
      )
      .mockResolvedValueOnce('delivered');

    await drainFastAgentParentEvents({
      conversationId: parent.sessionId,
      eventKey: first.eventKey,
    });
    expect(mocks.deliver).toHaveBeenCalledTimes(2);
  });
});
