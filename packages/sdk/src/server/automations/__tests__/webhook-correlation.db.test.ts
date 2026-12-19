const mocks = vi.hoisted(() => ({
  wake: vi.fn().mockResolvedValue(undefined),
  acquire: vi.fn(),
}));
vi.mock('bullmq', () => ({
  Queue: class {
    add = mocks.wake;
  },
}));
vi.mock('@roomote/cloud-agents/server', async (original) => ({
  ...(await original<typeof import('@roomote/cloud-agents/server')>()),
  acquireFastAgentTurnLock: mocks.acquire,
}));
vi.mock('../destination', async (original) => ({
  ...(await original<typeof import('../destination')>()),
  listConnectedCommunicationProviders: vi.fn(async () => []),
  resolveAutomationEmailTarget: vi.fn(async (target) => ({
    provider: 'email',
    userId: target.externalRef,
    identityId: 'test-identity',
    source: 'automation_target',
  })),
}));
vi.mock('../../lib/agentmail/outbound', async (original) => ({
  ...(await original<typeof import('../../lib/agentmail/outbound')>()),
  // Only remote credential/recipient eligibility is stubbed. Reservation and
  // shared conversation/inbox transactions use the actual test database.
  resolveAgentMailConversationReservation: vi.fn(async (input) => ({
    inboxId: 'correlation-test@agentmail.example',
    ownerUserId: input.userId,
    outboundIdentityId: input.identityId,
    subject: input.subject,
  })),
}));

import { getOrCreateFastAgentSession } from '@roomote/cloud-agents/server';
import {
  createCustomAutomation,
  agentmailConversations,
  customAutomations,
  db,
  eq,
  fastAgentConversations,
  fastAgentParentEvents,
  sessions,
  stopFastConversationWebhooks,
  updateCustomAutomation,
  userFactory,
  users,
  WEBHOOK_SESSION_STOPPED_ERROR,
} from '@roomote/db/server';
import {
  FAST_EXECUTION,
  type FastAgentConversation,
  type OptionalAutomationTarget,
} from '@roomote/types';
import { runCustomAutomationNow } from '../custom-automations';
import {
  drainFastAgentParentEvents,
  FastAgentParentBusyError,
} from '../../lib/fast-agent-parent-event-queue';
import {
  deliverFastAgentParentEvent,
  type FastAgentParentEvent,
} from '../../lib/fast-agent-parent-event';

let userId: string;
const automationIds: string[] = [];
beforeEach(async () => {
  userId = (await userFactory.create()).id;
  mocks.acquire.mockReset();
  mocks.wake.mockClear();
});
afterEach(async () => {
  for (const id of automationIds.splice(0))
    await db.delete(customAutomations).where(eq(customAutomations.id, id));
  await db.delete(users).where(eq(users.id, userId));
});

async function automation(
  key: string | null = 'jira:{{issue.id}}',
  target: OptionalAutomationTarget = {},
) {
  const row = await createCustomAutomation({
    name: `Correlation ${crypto.randomUUID()}`,
    prompt: 'Summarize the supplied issue comment.',
    enabled: true,
    scheduleMode: 'on_demand',
    environmentId: FAST_EXECUTION,
    target,
    createdByUserId: userId,
    webhookCorrelationKey: key,
  });
  automationIds.push(row.id);
  return row;
}
function send(id: string, delivery?: string, issue: unknown = '42') {
  return runCustomAutomationNow(id, {
    trigger: 'webhook',
    webhookInputJson: JSON.stringify({
      issue: { id: issue },
      comment: { id: delivery },
    }),
    ...(delivery ? { webhookDeliveryId: delivery } : {}),
  });
}
async function conversations(id: string) {
  return db.query.fastAgentConversations.findMany({
    where: eq(fastAgentConversations.workspaceId, id),
  });
}
async function events(id: string) {
  return db.query.fastAgentParentEvents.findMany({
    where: eq(fastAgentParentEvents.conversationId, id),
  });
}

describe('correlated custom webhook admission (real PostgreSQL)', () => {
  it('rolls back route reservation when logical-session creation fails', async () => {
    await expect(
      getOrCreateFastAgentSession({
        userId,
        conversation: {
          surface: 'automation',
          workspaceId: crypto.randomUUID(),
          conversationId: 'fallback',
        },
        logicalIdentity: `rollback:${crypto.randomUUID()}`,
        initializeConversation: async (tx) => {
          await tx.insert(agentmailConversations).values({
            inboxId: 'rollback@agentmail.example',
            providerThreadId: 'pending:rollback',
            ownerUserId: userId,
          });
          throw new Error('reservation interrupted');
        },
      }),
    ).rejects.toThrow('reservation interrupted');
    expect(
      await db.query.agentmailConversations.findMany({
        where: eq(agentmailConversations.ownerUserId, userId),
      }),
    ).toHaveLength(0);
    expect(
      await db.query.fastAgentConversations.findMany({
        where: eq(fastAgentConversations.userId, userId),
      }),
    ).toHaveLength(0);
  });
  it('atomically creates one email route, reuses it after provider-thread promotion, and replaces it after deletion', async () => {
    const row = await automation('jira:{{issue.id}}', {
      provider: 'email',
      targetKind: 'email_user',
      externalRef: userId,
      metadata: { emailIdentityId: 'test-identity' },
    });
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => send(row.id, `email-${i}`)),
    );
    expect(results.every((result) => result.outcome === 'queued')).toBe(true);
    const emailRows = () =>
      db.query.agentmailConversations.findMany({
        where: eq(agentmailConversations.ownerUserId, userId),
      });
    const fastRows = () =>
      db.query.fastAgentConversations.findMany({
        where: eq(fastAgentConversations.userId, userId),
      });
    expect(await emailRows()).toHaveLength(1);
    expect(await fastRows()).toHaveLength(1);
    const original = (await fastRows())[0]!;
    const email = (await emailRows())[0]!;
    expect(original.conversationId).toBe(email.id);
    expect(await events(original.id)).toHaveLength(8);
    await db
      .update(agentmailConversations)
      .set({ providerThreadId: 'provider-assigned-thread' })
      .where(eq(agentmailConversations.id, email.id));
    await send(row.id, 'after-send');
    expect((await fastRows())[0]?.id).toBe(original.id);
    expect(await emailRows()).toHaveLength(1);
    await stopFastConversationWebhooks(original.id);
    expect(await send(row.id, 'after-stop')).toEqual({
      outcome: 'failed',
      error: WEBHOOK_SESSION_STOPPED_ERROR,
    });
    expect(await emailRows()).toHaveLength(1);
    await db
      .delete(sessions)
      .where(eq(sessions.fastConversationId, original.id));
    await db
      .delete(fastAgentConversations)
      .where(eq(fastAgentConversations.id, original.id));
    expect((await send(row.id, 'replacement')).outcome).toBe('queued');
    const replacement = (await fastRows())[0]!;
    expect(replacement.id).not.toBe(original.id);
    expect(replacement.conversationId).not.toBe(email.id);
    expect(await emailRows()).toHaveLength(2);
  });
  it('atomically resolves concurrent first events and admits every distinct event', async () => {
    const row = await automation();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => send(row.id, `delivery-${i}`)),
    );
    expect(results.every((result) => result.outcome === 'queued')).toBe(true);
    const records = await conversations(row.id);
    expect(records).toHaveLength(1);
    const turns = await events(records[0]!.id);
    expect(turns).toHaveLength(12);
    expect(
      turns.every(
        (turn) =>
          turn.event.type === 'automation_triggered' &&
          turn.event.trigger === 'webhook',
      ),
    ).toBe(true);
    const linked = await db.query.sessions.findMany({
      where: eq(sessions.fastConversationId, records[0]!.id),
    });
    expect(linked).toHaveLength(1);
    expect(linked[0]?.ownerUserId).toBe(userId);
  });

  it('queues busy follow-ups without consuming attempts, and deduplicates retries even after delivery', async () => {
    const row = await automation();
    await send(row.id, 'first');
    const record = (await conversations(row.id))[0]!;
    await Promise.all([send(row.id, 'second'), send(row.id, 'second')]);
    expect(await events(record.id)).toHaveLength(2);
    const first = (await events(record.id))[0]!;
    mocks.acquire.mockResolvedValue(null);
    await expect(
      drainFastAgentParentEvents({
        conversationId: record.id,
        eventKey: first.eventKey,
      }),
    ).rejects.toBeInstanceOf(FastAgentParentBusyError);
    expect(
      (await events(record.id)).every(
        (turn) => turn.attempts === 0 && !turn.deliveredAt,
      ),
    ).toBe(true);
    await db
      .update(fastAgentParentEvents)
      .set({ deliveredAt: new Date() })
      .where(eq(fastAgentParentEvents.conversationId, record.id));
    await send(row.id, 'first');
    await send(row.id, 'second');
    expect(await events(record.id)).toHaveLength(2);
    await send(row.id, 'third');
    expect(await conversations(row.id)).toHaveLength(1);
    expect(await events(record.id)).toHaveLength(3);
  });

  it('isolates automations, keys, and workspace identities', async () => {
    const a = await automation();
    const b = await automation();
    await Promise.all([
      send(a.id, 'same'),
      send(b.id, 'same'),
      send(a.id, 'other', '43'),
    ]);
    expect(await conversations(a.id)).toHaveLength(2);
    expect(await conversations(b.id)).toHaveLength(1);
    const conversation: FastAgentConversation = {
      surface: 'automation',
      workspaceId: a.id,
      conversationId: 'same-key',
    };
    const [left, right] = await Promise.all([
      getOrCreateFastAgentSession({ userId, conversation }),
      getOrCreateFastAgentSession({
        userId,
        conversation: { ...conversation, workspaceId: b.id },
      }),
    ]);
    expect(left.id).not.toBe(right.id);
  });

  it.each([null, '', ' ', {}, false])(
    'rejects invalid resolved keys before creating sessions: %j',
    async (value) => {
      const row = await automation();
      expect(await send(row.id, 'invalid', value)).toMatchObject({
        outcome: 'failed',
        error: expect.stringContaining('Webhook correlation key'),
      });
      expect(await conversations(row.id)).toHaveLength(0);
    },
  );

  it('replaces deleted sessions but fences stopped sessions and already queued turns', async () => {
    const row = await automation();
    await send(row.id, 'first');
    const original = (await conversations(row.id))[0]!;
    await db
      .delete(sessions)
      .where(eq(sessions.fastConversationId, original.id));
    await db
      .delete(fastAgentConversations)
      .where(eq(fastAgentConversations.id, original.id));
    await send(row.id, 'second');
    const replacement = (await conversations(row.id))[0]!;
    expect(replacement.id).not.toBe(original.id);
    const queued = (await events(replacement.id))[0]!;
    await stopFastConversationWebhooks(replacement.id);
    expect(await send(row.id, 'third')).toEqual({
      outcome: 'failed',
      error: WEBHOOK_SESSION_STOPPED_ERROR,
    });
    expect(await conversations(row.id)).toHaveLength(1);
    mocks.acquire.mockResolvedValue(
      Object.assign(vi.fn(), { signal: new AbortController().signal }),
    );
    expect(
      await deliverFastAgentParentEvent({
        parent: queued.parent,
        event: queued.event as FastAgentParentEvent,
      }),
    ).toBe('skipped');
    expect(await events(replacement.id)).toHaveLength(1);
  });

  it('rejects archived sessions at admission', async () => {
    const row = await automation();
    await send(row.id, 'first');
    const record = (await conversations(row.id))[0]!;
    await db
      .update(sessions)
      .set({ archivedAt: new Date() })
      .where(eq(sessions.fastConversationId, record.id));
    expect(await send(row.id, 'second')).toEqual({
      outcome: 'failed',
      error: WEBHOOK_SESSION_STOPPED_ERROR,
    });
  });

  it('preserves independent default and manual runs, and clears correlation on explicit null', async () => {
    const row = await automation(null);
    await Promise.all([send(row.id), send(row.id)]);
    expect(await conversations(row.id)).toHaveLength(2);
    const correlated = await automation();
    await send(correlated.id, 'first');
    expect(
      (await runCustomAutomationNow(correlated.id, { trigger: 'manual' }))
        .outcome,
    ).toBe('queued');
    expect(await conversations(correlated.id)).toHaveLength(2);
    await updateCustomAutomation(correlated.id, {
      ...correlated,
      scheduleMode: 'on_demand',
      environmentId: FAST_EXECUTION,
      webhookCorrelationKey: null,
    });
    await send(correlated.id);
    expect(await conversations(correlated.id)).toHaveLength(3);
  });

  it('preserves an established delivery thread and rejects owner mismatch', async () => {
    const conversation: FastAgentConversation = {
      surface: 'discord',
      workspaceId: crypto.randomUUID(),
      conversationId: crypto.randomUUID(),
      replyTarget: { channelId: 'channel' },
    };
    const logicalIdentity = `test:${crypto.randomUUID()}`;
    const created = await getOrCreateFastAgentSession({
      userId,
      conversation,
      logicalIdentity,
    });
    await getOrCreateFastAgentSession({
      userId,
      conversation: {
        ...conversation,
        replyTarget: { channelId: 'channel', threadId: 'established-thread' },
      },
    });
    const reused = await getOrCreateFastAgentSession({
      userId,
      conversation,
      logicalIdentity,
    });
    expect(reused.id).toBe(created.id);
    expect(reused.conversation).toMatchObject({
      replyTarget: { threadId: 'established-thread' },
    });
    await expect(
      getOrCreateFastAgentSession({
        owner: { kind: 'user', userId: 'different-owner' },
        conversation,
        logicalIdentity,
      }),
    ).rejects.toThrow('owner does not match');
  });
});
