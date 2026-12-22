import { createHash } from 'node:crypto';

import { Queue } from 'bullmq';

import {
  acquireFastAgentTurnLock,
  FastAgentSessionStoppedError,
  findFastAgentDurableRetryScheduledError,
  findTerminalFastAgentInferenceFailure,
  publishFastAgentSessionRefresh,
  type FastAgentTurnLockHandle,
} from '@roomote/cloud-agents/server';
import {
  and,
  asc,
  count,
  db,
  eq,
  fastAgentMessages,
  fastAgentParentEvents,
  gt,
  isNull,
  lt,
  lte,
  ne,
  or,
  recordCustomAutomationRunOutcome,
  recordSessionWakeupOutcome,
  sql,
  taskRuns,
} from '@roomote/db/server';
import { getRedis } from '@roomote/redis';
import {
  ACP_ENVELOPE_EVENT_TYPES,
  RunStatus,
  exitedRunStatuses,
  formatSingleLineLog,
  type FastAgentParent,
  type FastAgentHumanFollowUpEvent,
} from '@roomote/types';

import {
  buildEventClientMessageSeed,
  deliverFastAgentParentEventWithLock,
  FastAgentParentEventDeliveryError,
  type FastAgentParentEvent,
} from './fast-agent-parent-event';
import { sanitizeFastAgentParentEventJson } from './fast-agent-parent-event-json';
import { retryFastAgentStartup } from './task-runs/fast-agent-startup-retry';
import { claimArtifactNotificationDelivery } from './artifacts/artifact-notification-claim';

export const FAST_AGENT_PARENT_EVENT_QUEUE_NAME = 'fast-agent-parent-events';
const MAX_DIAGNOSTIC_DURATION_MS = 24 * 60 * 60 * 1_000;

/**
 * Delivery attempts an event gets before the queue gives up on it. With the
 * backoff below this spans a little over a day, long enough to ride out a
 * provider outage and short enough that nothing is retried indefinitely.
 */
export const FAST_AGENT_PARENT_EVENT_MAX_ATTEMPTS = 20;
/** An event that has been attempted is abandoned once it is this old. */
export const FAST_AGENT_PARENT_EVENT_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1_000;
const RETRY_BACKOFF_BASE_MS = 30_000;
const RETRY_BACKOFF_MAX_MS = 2 * 60 * 60 * 1_000;

/** Exponential from 30 seconds, capped at two hours. */
export function getFastAgentParentEventRetryDelayMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(attempts - 1, 20));
  return Math.min(RETRY_BACKOFF_BASE_MS * 2 ** exponent, RETRY_BACKOFF_MAX_MS);
}
const parentEventWakeBindings = new WeakMap<
  FastAgentTurnLockHandle,
  Set<string>
>();

function boundedDurationMs(startedAtMs: number): number {
  return Math.min(
    MAX_DIAGNOSTIC_DURATION_MS,
    Math.max(0, Date.now() - startedAtMs),
  );
}

export type FastAgentParentEventQueueRequest = {
  conversationId: string;
  eventKey: string;
};

function buildSetupDiscoveryCompletedEvent(
  event: FastAgentHumanFollowUpEvent,
): FastAgentHumanFollowUpEvent | null {
  if (!event.setupContext) return null;
  const snapshot = JSON.parse(event.setupContext.setupSnapshot) as Record<
    string,
    unknown
  >;
  const discovery =
    snapshot.integrationDiscovery &&
    typeof snapshot.integrationDiscovery === 'object' &&
    !Array.isArray(snapshot.integrationDiscovery)
      ? (snapshot.integrationDiscovery as Record<string, unknown>)
      : {};
  const nextSnapshot = {
    ...snapshot,
    integrationDiscovery: { ...discovery, completed: true },
  };
  const eventId = `${event.eventId}:integration-discovery-completed`;
  return {
    type: 'human_follow_up',
    eventId,
    currentMessageId: eventId,
    userId: event.userId,
    question: `<platform_event>${JSON.stringify({
      type: 'setup_state_changed',
      snapshot: nextSnapshot,
      changes: [{ type: 'integration_discovery_completed' }],
    })}</platform_event>`,
    turnSource: 'platform_event',
    platformEventKind: 'setup',
    platformEventVisibility: 'required',
    setupSession: true,
    setupContext: {
      ...event.setupContext,
      setupSnapshot: JSON.stringify(nextSnapshot),
    },
  };
}
type FastAgentPullRequestOpenedEvent = Extract<
  FastAgentParentEvent,
  { type: 'pull_request_opened' }
>;

export class FastAgentParentBusyError extends Error {
  constructor() {
    super('Fast parent conversation is busy; retry the durable queue later.');
    this.name = 'FastAgentParentBusyError';
  }
}

let fastAgentParentEventQueue: Queue<FastAgentParentEventQueueRequest> | null =
  null;
const EXITED_RUN_STATUSES = new Set<RunStatus>(exitedRunStatuses);

function getFastAgentParentEventQueue() {
  fastAgentParentEventQueue ??= new Queue<FastAgentParentEventQueueRequest>(
    FAST_AGENT_PARENT_EVENT_QUEUE_NAME,
    {
      connection: getRedis(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2_000 },
        removeOnComplete: true,
        // PostgreSQL remains the source of truth. A scheduled recovery sweep
        // recreates jobs for rows that exhaust a transient BullMQ attempt.
        removeOnFail: true,
      },
    },
  );
  return fastAgentParentEventQueue;
}

export function buildFastAgentParentEventKey(params: {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
}): string {
  const hash = createHash('sha256')
    .update(params.parent.sessionId)
    .update('\0')
    .update(buildEventClientMessageSeed(params.event));
  if (
    params.event.type === 'automation_triggered' &&
    params.event.launchClaimedAt
  ) {
    hash.update('\0').update(params.event.launchClaimedAt);
  }
  return hash.digest('hex');
}

type FastAgentParentEventAdmission = {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
  eventKey: string;
};

/** Normalize every durable admission before deriving any related identity. */
export function normalizeFastAgentParentEvent(params: {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
}): FastAgentParentEventAdmission {
  const parent = sanitizeFastAgentParentEventJson(
    params.parent,
  ) as FastAgentParent;
  const event = sanitizeFastAgentParentEventJson(
    params.event,
  ) as FastAgentParentEvent;
  return {
    parent,
    event,
    eventKey: buildFastAgentParentEventKey({ parent, event }),
  };
}

async function addWakeupJob(request: FastAgentParentEventQueueRequest) {
  await getFastAgentParentEventQueue().add('deliver', request, {
    jobId: request.eventKey,
  });
}

/**
 * Wake the queue for a persisted row right away, for an interrupted inline
 * owner handing its turn back. Failure is not fatal: the recovery sweep
 * recreates the wakeup within its interval.
 */
export async function wakeFastAgentParentEventNow(
  request: FastAgentParentEventQueueRequest,
): Promise<void> {
  await addWakeupJob(request);
}

async function wakeFastAgentParentEventAfterRelease(
  request: FastAgentParentEventQueueRequest,
): Promise<void> {
  await getFastAgentParentEventQueue().add('deliver', request, {
    // The ordinary wakeup may still be delayed because the parent was busy.
    // A release-specific id creates an immediately runnable nudge without
    // disturbing that durable fallback.
    jobId: `${request.eventKey}-release-${Date.now()}`,
  });
}

/**
 * Wake the queue for a durably scheduled retry once its time arrives. The
 * job id carries the scheduled time so a repeated schedule (the owner's own
 * hint plus every recovery sweep before the time) collapses into one wakeup
 * while a later reschedule of the same row still gets its own. Failure is
 * not fatal: the recovery sweep re-adds the delayed wakeup.
 */
export async function wakeFastAgentParentEventAt(
  request: FastAgentParentEventQueueRequest,
  retryAt: Date,
): Promise<void> {
  await getFastAgentParentEventQueue().add('deliver', request, {
    jobId: `${request.eventKey}-retry-${retryAt.getTime()}`,
    delay: Math.max(0, retryAt.getTime() - Date.now()),
  });
}

function wakeFastAgentParentEvent(request: FastAgentParentEventQueueRequest) {
  void addWakeupJob(request).catch((error) => {
    // Admission is already durable. BullMQ startup and its periodic recovery
    // sweep recreate the wakeup without making the child task wait or retry.
    console.error(
      `[FastAgentParentEventQueue] Persisted ${request.eventKey}, but its immediate wakeup failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

/** Persist before acknowledging so child work never waits on the parent. */
export async function enqueueFastAgentParentEvent(params: {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
  retryTaskStartRunId?: number;
}): Promise<{ eventKey: string; queued: true }> {
  const { parent, event, eventKey } = normalizeFastAgentParentEvent(params);
  const admissionStartedAt = Date.now();
  await db
    .insert(fastAgentParentEvents)
    .values({
      conversationId: parent.sessionId,
      eventKey,
      parent,
      event,
      retryTaskStartRunId: params.retryTaskStartRunId,
    })
    .onConflictDoNothing({ target: fastAgentParentEvents.eventKey });

  if (event.type === 'child_message') {
    const admittedAtMs = event.admittedAtMs ?? Date.now();
    const turnId = buildEventClientMessageSeed(event);
    const eventId = `${turnId}:user`;
    await db
      .insert(fastAgentMessages)
      .values({
        conversationId: parent.sessionId,
        eventId,
        turnId,
        turnSeq: 0,
        ts: admittedAtMs,
        eventType: ACP_ENVELOPE_EVENT_TYPES.ToolResult,
        role: 'tool',
        contentBlocks: [{ type: 'text', text: event.message }],
        metadata: {
          visibleInTranscript: true,
          taskReportAdmittedAtMs: admittedAtMs,
        },
        payload: {
          toolName: 'receive_task_report',
          toolCallId: eventId,
          status: 'completed',
          rawInput: {
            taskId: event.taskId,
            runId: event.runId,
            messageId: event.messageId,
            purpose: event.purpose,
          },
          output: event.message,
        },
        source: parent.conversation.surface,
      })
      .onConflictDoNothing({
        target: [fastAgentMessages.conversationId, fastAgentMessages.eventId],
      });
    void publishFastAgentSessionRefresh(parent.sessionId, {
      type: 'task_report_admitted',
      eventId,
      taskId: event.taskId,
      admittedAtMs,
    });
  }

  wakeFastAgentParentEvent({
    conversationId: parent.sessionId,
    eventKey,
  });

  console.info(
    formatSingleLineLog('[FastAgentParentEventQueue] Event admitted.', {
      eventKey,
      eventType: event.type,
      purpose: event.type === 'child_message' ? event.purpose : undefined,
      admissionDurationMs: boundedDurationMs(admissionStartedAt),
    }),
  );

  return { eventKey, queued: true };
}

/** Nudge one pending row as soon as another owner releases this parent. */
export function wakeFastAgentParentEventsOnTurnRelease(
  turnLock: FastAgentTurnLockHandle,
  conversationId: string,
): void {
  const boundConversationIds =
    parentEventWakeBindings.get(turnLock) ?? new Set<string>();
  if (boundConversationIds.has(conversationId)) return;
  boundConversationIds.add(conversationId);
  parentEventWakeBindings.set(turnLock, boundConversationIds);

  const previous = turnLock.afterRelease;
  turnLock.afterRelease = async () => {
    await previous?.();
    const row = await getNextPendingEvent(conversationId);
    if (!row) return;
    await wakeFastAgentParentEventAfterRelease({
      conversationId,
      eventKey: row.eventKey,
    });
  };
}

/** Serialize PR-open admission with terminal run updates on the same row. */
export async function enqueueFastAgentParentEventForRun(params: {
  parent: FastAgentParent;
  event: FastAgentPullRequestOpenedEvent;
  runId: number;
}): Promise<{ eventKey: string; queued: boolean }> {
  const { parent, event, eventKey } = normalizeFastAgentParentEvent(params);
  const queued = await db.transaction(async (tx) => {
    const [run] = await tx
      .select({ status: taskRuns.status })
      .from(taskRuns)
      .where(eq(taskRuns.id, params.runId))
      .limit(1)
      .for('update');
    if (!run || EXITED_RUN_STATUSES.has(run.status)) {
      return false;
    }

    await tx
      .insert(fastAgentParentEvents)
      .values({
        conversationId: parent.sessionId,
        eventKey,
        parent,
        event,
      })
      .onConflictDoNothing({ target: fastAgentParentEvents.eventKey });
    return true;
  });

  if (queued) {
    wakeFastAgentParentEvent({
      conversationId: parent.sessionId,
      eventKey,
    });
  }
  return { eventKey, queued };
}

function pendingPredicate(conversationId?: string) {
  return and(
    ...(conversationId
      ? [eq(fastAgentParentEvents.conversationId, conversationId)]
      : []),
    isNull(fastAgentParentEvents.deliveredAt),
    isNull(fastAgentParentEvents.discardedAt),
    // An inline-admitted turn stays with its live owner while the owner's
    // claim is current; the queue takes over once the claim is released or
    // expires.
    or(
      isNull(fastAgentParentEvents.claimedUntil),
      lt(fastAgentParentEvents.claimedUntil, new Date()),
    ),
    // A durably scheduled inference retry is not due before its time.
    or(
      isNull(fastAgentParentEvents.retryAt),
      lte(fastAgentParentEvents.retryAt, new Date()),
    ),
  );
}

/** Pending rows parked for a durable inference retry that is not due yet. */
function scheduledRetryPredicate() {
  return and(
    isNull(fastAgentParentEvents.deliveredAt),
    isNull(fastAgentParentEvents.discardedAt),
    gt(fastAgentParentEvents.retryAt, new Date()),
  );
}

/**
 * A worker-queued event parked for a later attempt. It holds the events
 * queued behind it in the same conversation until it is delivered, discarded,
 * or due again. Inline turns schedule their own retries and hold nothing.
 */
function parkedHeadPredicate() {
  return and(
    isNull(fastAgentParentEvents.deliveredAt),
    isNull(fastAgentParentEvents.discardedAt),
    isNull(fastAgentParentEvents.admission),
    gt(fastAgentParentEvents.retryAt, new Date()),
  );
}

async function getNextPendingEvent(conversationId: string) {
  const next = await db.query.fastAgentParentEvents.findFirst({
    where: pendingPredicate(conversationId),
    orderBy: [
      asc(fastAgentParentEvents.createdAt),
      asc(fastAgentParentEvents.id),
    ],
  });
  if (!next) return undefined;

  const heldBy = await db
    .select({ id: fastAgentParentEvents.id })
    .from(fastAgentParentEvents)
    .where(
      and(
        eq(fastAgentParentEvents.conversationId, conversationId),
        parkedHeadPredicate(),
        lte(fastAgentParentEvents.createdAt, next.createdAt),
        ne(fastAgentParentEvents.id, next.id),
      ),
    );
  return heldBy.length > 0 ? undefined : next;
}

function isFastAgentParentEvent(value: unknown): value is FastAgentParentEvent {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'type' in value &&
    typeof value.type === 'string',
  );
}

async function buildRetryTaskStart(
  runId: number | null,
  parent: FastAgentParent,
) {
  if (runId === null) return undefined;
  const run = await db.query.taskRuns.findFirst({
    where: eq(taskRuns.id, runId),
  });
  return run ? () => retryFastAgentStartup(run, parent) : undefined;
}

/**
 * Why the queue should stop attempting an event, if it should. Only an event
 * that has already been attempted can age out: one the worker never reached
 * is still owed its first delivery however long it waited.
 */
function getAbandonReason(row: {
  attempts: number;
  createdAt: Date | string | null;
}): string | null {
  if (row.attempts >= FAST_AGENT_PARENT_EVENT_MAX_ATTEMPTS) {
    return `Gave up after ${row.attempts} delivery attempts.`;
  }
  const createdAtMs =
    row.createdAt instanceof Date
      ? row.createdAt.getTime()
      : row.createdAt
        ? Date.parse(row.createdAt)
        : Number.NaN;
  if (
    row.attempts > 0 &&
    Number.isFinite(createdAtMs) &&
    Date.now() - createdAtMs > FAST_AGENT_PARENT_EVENT_MAX_AGE_MS
  ) {
    return `Gave up after ${row.attempts} delivery attempts over more than ${Math.round(FAST_AGENT_PARENT_EVENT_MAX_AGE_MS / 3_600_000)} hours.`;
  }
  return null;
}

async function isStillPending(id: string): Promise<boolean> {
  const row = await db.query.fastAgentParentEvents.findFirst({
    where: eq(fastAgentParentEvents.id, id),
    columns: { deliveredAt: true, discardedAt: true },
  });
  return Boolean(row) && !row!.deliveredAt && !row!.discardedAt;
}

async function markDelivered(id: string) {
  await db
    .update(fastAgentParentEvents)
    .set({ deliveredAt: new Date(), lastError: null, updatedAt: new Date() })
    .where(eq(fastAgentParentEvents.id, id));
}

async function markDiscarded(id: string, error: unknown) {
  await db
    .update(fastAgentParentEvents)
    .set({
      discardedAt: new Date(),
      lastError: error instanceof Error ? error.message : String(error),
      updatedAt: new Date(),
    })
    .where(eq(fastAgentParentEvents.id, id));
}

function getAutomationOutcomeIdentity(
  event: FastAgentParentEvent,
): { id: string; lastRunAt: Date; launchClaimedAt?: Date } | null {
  if (event.type !== 'automation_triggered') return null;

  const prefix = `${event.automationId}:`;
  if (!event.eventId.startsWith(prefix)) return null;

  if (event.trigger === 'webhook') {
    if (!event.eventId.startsWith(`${prefix}webhook:`)) return null;
  }

  const occurrenceAt = event.occurrenceAt
    ? new Date(event.occurrenceAt)
    : event.trigger === 'webhook'
      ? new Date()
      : new Date(event.eventId.slice(prefix.length));
  if (Number.isNaN(occurrenceAt.getTime())) return null;

  if (event.trigger === 'webhook') {
    return { id: event.automationId, lastRunAt: occurrenceAt };
  }

  const launchClaimedAt = new Date(
    event.launchClaimedAt ?? event.eventId.slice(prefix.length),
  );
  if (Number.isNaN(launchClaimedAt.getTime())) return null;

  return { id: event.automationId, launchClaimedAt, lastRunAt: occurrenceAt };
}

async function finalizeAutomationLaunch(
  event: FastAgentParentEvent,
  status: 'succeeded' | 'failed',
  error?: unknown,
) {
  const outcomeIdentity = getAutomationOutcomeIdentity(event);
  if (!outcomeIdentity) return;

  await recordCustomAutomationRunOutcome(db, {
    ...outcomeIdentity,
    status,
    ...(status === 'failed'
      ? { error: error instanceof Error ? error.message : String(error) }
      : {}),
  });
}

async function finalizeScheduledWakeup(
  event: FastAgentParentEvent,
  status: 'succeeded' | 'failed',
  error?: unknown,
) {
  if (event.type !== 'scheduled_wakeup') return;

  await recordSessionWakeupOutcome({
    id: event.wakeupId,
    status,
    ...(status === 'failed'
      ? { error: error instanceof Error ? error.message : String(error) }
      : {}),
  });
}

/** Drain one parent's durable inbox in creation order under one turn lock. */
export async function drainFastAgentParentEvents(
  request: FastAgentParentEventQueueRequest,
): Promise<void> {
  const first = await getNextPendingEvent(request.conversationId);
  if (!first) return;

  const parent = first.parent;
  if (parent.sessionId !== request.conversationId) {
    await markDiscarded(first.id, 'Queued parent identity did not match.');
    return drainFastAgentParentEvents(request);
  }

  // Admission is already durable, so a busy parent should not occupy a worker
  // slot. BullMQ moves this wakeup to delayed and retries without consuming an
  // attempt. Once acquired, event execution itself has no wall-clock cutoff.
  const turnLock = await acquireFastAgentTurnLock({
    conversation: parent.conversation,
    maxWaitMs: 0,
  });
  if (!turnLock) {
    throw new FastAgentParentBusyError();
  }

  const queueWaitMs =
    first.createdAt instanceof Date
      ? boundedDurationMs(first.createdAt.getTime())
      : undefined;
  console.info(
    formatSingleLineLog('[FastAgentParentEventQueue] Drain acquired.', {
      eventKey: first.eventKey,
      eventType: isFastAgentParentEvent(first.event)
        ? first.event.type
        : 'invalid',
      queueWaitMs,
      attempts: first.attempts,
    }),
  );

  try {
    for (;;) {
      // A drain owns several events under one lock. Never pass a stopped
      // owner's signal to the next, unrelated event.
      if (turnLock.signal.aborted) return;
      const row = await getNextPendingEvent(request.conversationId);
      if (!row) return;
      if (
        row.parent.sessionId !== request.conversationId ||
        !isFastAgentParentEvent(row.event)
      ) {
        await markDiscarded(row.id, 'Queued Fast parent event was invalid.');
        continue;
      }

      const abandonReason = getAbandonReason(row);
      if (abandonReason) {
        const abandonError = new Error(
          row.lastError
            ? `${abandonReason} Last error: ${row.lastError}`
            : abandonReason,
        );
        console.error(
          `[FastAgentParentEventQueue] Abandoning event ${row.id}: ${abandonError.message}`,
        );
        await finalizeAutomationLaunch(row.event, 'failed', abandonError);
        await finalizeScheduledWakeup(row.event, 'failed', abandonError);
        await markDiscarded(row.id, abandonError);
        continue;
      }

      if (row.event.type === 'artifact_published') {
        const event = row.event;
        const claim = await db.transaction((tx) =>
          claimArtifactNotificationDelivery(tx, event.runId, event.artifact.id),
        );
        if (claim.status === 'already_delivered') {
          await markDelivered(row.id);
          continue;
        }
        if (claim.status === 'in_progress') {
          await db
            .update(fastAgentParentEvents)
            .set({ claimedUntil: claim.retryAt, updatedAt: new Date() })
            .where(eq(fastAgentParentEvents.id, row.id));
          await wakeFastAgentParentEventAt(
            { conversationId: request.conversationId, eventKey: row.eventKey },
            claim.retryAt,
          ).catch(() => {});
          return;
        }
      }

      // Start the attempt only while the row is still pending: a follow-up
      // its sender withdrew since the lookup must not be delivered. Starting
      // it also clears a queued row's elapsed retry time, so a withdrawal
      // sees the row in flight rather than parked.
      const [attempt] = await db
        .update(fastAgentParentEvents)
        .set({
          attempts: sql`${fastAgentParentEvents.attempts} + 1`,
          lastError: null,
          ...(row.admission === 'inline' ? {} : { retryAt: null }),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(fastAgentParentEvents.id, row.id),
            isNull(fastAgentParentEvents.deliveredAt),
            isNull(fastAgentParentEvents.discardedAt),
          ),
        )
        .returning({ id: fastAgentParentEvents.id });
      if (!attempt) continue;

      try {
        const retryTaskStart = await buildRetryTaskStart(
          row.retryTaskStartRunId,
          row.parent,
        );
        const wakeRequest = {
          conversationId: request.conversationId,
          eventKey: row.eventKey,
        };
        const durableSetupEvent =
          row.event.type === 'human_follow_up' && row.event.setupContext
            ? row.event
            : null;
        if (row.admission === 'inline') {
          // Bind the row to the lock the way the inline surfaces do, so a
          // process shutdown that aborts this turn before it reaches its own
          // abort handling (still in setup, no inference yet) can release
          // the claim and wake the queue instead of leaving the row held
          // until its lease expires.
          turnLock.durableRowId = row.id;
          turnLock.durableResume = () =>
            wakeFastAgentParentEventNow(wakeRequest);
        }
        await deliverFastAgentParentEventWithLock(
          {
            parent: row.parent,
            event: row.event,
            ...(retryTaskStart ? { retryTaskStart } : {}),
            // An inline-admitted row only reaches the queue after its owner
            // was interrupted or parked it for a scheduled retry, so this
            // delivery is a resumption of the same turn.
            ...(row.admission === 'inline'
              ? {
                  ...(row.retryAt
                    ? { resumedAfterInferenceRetry: true }
                    : { resumedAfterInterruption: true }),
                  // The resumed run owns the same row and is told what the
                  // earlier attempt already did, so it continues rather than
                  // repeating actions. The consumed retry count keeps the
                  // per-turn cap honest.
                  durableAdmission: {
                    eventId: row.id,
                    inferenceRetries: row.inferenceRetries,
                  },
                  // A resumed run that is interrupted again, or parks itself
                  // for another retry, hands the row back through these.
                  requestDurableResume: () =>
                    wakeFastAgentParentEventNow(wakeRequest),
                  requestDurableRetry: (retryAt: Date) =>
                    wakeFastAgentParentEventAt(wakeRequest, retryAt),
                }
              : {}),
            ...(durableSetupEvent
              ? {
                  onSetupIntegrationDiscoveryCompleted: async () => {
                    const continuation =
                      buildSetupDiscoveryCompletedEvent(durableSetupEvent);
                    if (!continuation) return;
                    await enqueueFastAgentParentEvent({
                      parent: row.parent,
                      event: continuation,
                    });
                  },
                }
              : {}),
          },
          turnLock,
        );
        if (row.admission === 'inline') {
          // The resumed run settles its own row (delivered, or withdrawn
          // from replay before a terminal action), so nothing is written
          // here. If it is still pending, the run handed it back without
          // settling: its terminal revocation did not land and it released
          // the claim for the next recovery sweep. Do not re-run it in a
          // tight loop.
          if (await isStillPending(row.id)) {
            console.warn(
              `[FastAgentParentEventQueue] Resumed Fast turn ${row.id} handed itself back to the queue; leaving it pending.`,
            );
            return;
          }
          continue;
        }
        await finalizeAutomationLaunch(row.event, 'succeeded');
        await finalizeScheduledWakeup(row.event, 'succeeded');
        await markDelivered(row.id);
      } catch (error) {
        if (findFastAgentDurableRetryScheduledError(error)) {
          // The resumed run parked itself for a scheduled retry: the row
          // already carries its retry time and its delayed wakeup is queued,
          // so this drain is simply done with it.
          console.info(
            `[FastAgentParentEventQueue] Resumed Fast turn ${row.id} parked itself for a scheduled retry.`,
          );
          return;
        }
        const deliveryError =
          error instanceof FastAgentParentEventDeliveryError ? error : null;
        if (
          turnLock.signal.aborted &&
          turnLock.signal.reason instanceof FastAgentSessionStoppedError
        ) {
          // Explicit cancellation is terminal for this attempt, not a
          // transient delivery failure. Leave every other inbox row alone.
          if (deliveryError?.replyPosted) {
            await finalizeAutomationLaunch(row.event, 'succeeded');
            await finalizeScheduledWakeup(row.event, 'succeeded');
            await markDelivered(row.id);
          } else {
            await finalizeAutomationLaunch(row.event, 'failed', error);
            await finalizeScheduledWakeup(row.event, 'failed', error);
            await markDiscarded(row.id, turnLock.signal.reason);
          }
          return;
        }
        if (deliveryError?.replyPosted) {
          await finalizeAutomationLaunch(row.event, 'succeeded');
          await finalizeScheduledWakeup(row.event, 'succeeded');
          await markDelivered(row.id);
          continue;
        }
        if (deliveryError?.permanent) {
          await finalizeAutomationLaunch(row.event, 'failed', deliveryError);
          await finalizeScheduledWakeup(row.event, 'failed', deliveryError);
          await markDiscarded(row.id, deliveryError);
          continue;
        }

        // A failure that will repeat identically (rejected credentials, no
        // credits, an unavailable model) is settled rather than retried.
        const inferenceFailure = findTerminalFastAgentInferenceFailure(error);
        if (inferenceFailure) {
          console.error(
            `[FastAgentParentEventQueue] Event ${row.id} cannot succeed on retry (${inferenceFailure.reason}); discarding.`,
          );
          await finalizeAutomationLaunch(row.event, 'failed', error);
          await finalizeScheduledWakeup(row.event, 'failed', error);
          await markDiscarded(row.id, error);
          continue;
        }

        const lastError =
          error instanceof Error ? error.message : String(error);
        if (row.admission === 'inline') {
          // A resumed turn schedules its own inference retries and reads
          // `retryAt` to tell a retry from an interruption, so the queue does
          // not set it; the attempt budget above still bounds the row.
          await db
            .update(fastAgentParentEvents)
            .set({ lastError, updatedAt: new Date() })
            .where(eq(fastAgentParentEvents.id, row.id));
          throw error;
        }

        // Park the event for a later attempt. It keeps holding the events
        // queued behind it, because a conversation's events are delivered in
        // order; failing the job instead would retry within seconds.
        const retryAt = new Date(
          Date.now() + getFastAgentParentEventRetryDelayMs(row.attempts + 1),
        );
        console.error(
          `[FastAgentParentEventQueue] Event ${row.id} failed (attempt ${row.attempts + 1}); next attempt at ${retryAt.toISOString()}: ${lastError}`,
        );
        await db
          .update(fastAgentParentEvents)
          .set({ lastError, retryAt, updatedAt: new Date() })
          .where(eq(fastAgentParentEvents.id, row.id));
        await wakeFastAgentParentEventAt(
          { conversationId: request.conversationId, eventKey: row.eventKey },
          retryAt,
        ).catch((wakeError) => {
          // The recovery sweep re-adds the delayed wakeup.
          console.warn(
            `[FastAgentParentEventQueue] Failed to schedule retry wakeup for ${row.id}: ${wakeError instanceof Error ? wakeError.message : String(wakeError)}`,
          );
        });
        return;
      } finally {
        // The same lock carries every row this drain delivers; a settled or
        // handed-back row must not stay bound to it.
        delete turnLock.durableRowId;
        delete turnLock.durableResume;
      }
    }
  } finally {
    await turnLock().catch(() => {});
  }
}

/**
 * When the queue worker became responsible for a pending row. A row queued
 * at creation has waited since then; an inline-admitted row only since its
 * owner released the claim (`updated_at`, which the release stamps) or let
 * it expire (`claimed_until`); a durably scheduled retry only since its due
 * time. Any later bookkeeping write (`updated_at`) also restarts the clock,
 * since it proves something is still working the row.
 */
const queueEligibleSince = () => sql`GREATEST(
  ${fastAgentParentEvents.createdAt},
  ${fastAgentParentEvents.updatedAt},
  COALESCE(${fastAgentParentEvents.claimedUntil}, ${fastAgentParentEvents.createdAt}),
  COALESCE(${fastAgentParentEvents.retryAt}, ${fastAgentParentEvents.createdAt})
)`;

/**
 * Pending events the queue worker has owed a delivery since before
 * `olderThan`: undelivered, undiscarded, not waiting on a scheduled retry,
 * and without a live inline claim, measured from the moment the queue became
 * responsible rather than from creation. A non-zero count means the queue
 * worker is not draining, which is what `/health/bullmq` reports.
 *
 * An event the worker attempted and could not deliver is not counted: it is
 * either settled or parked with a future `retryAt`. Events held behind a
 * parked one are not counted either, since the worker is deliberately not
 * delivering them yet. Both count again once the retry comes due and the
 * worker still does not pick them up.
 */
export async function countOverdueQueuedFastAgentParentEvents(
  olderThan: Date,
): Promise<number> {
  // A Date inside a raw fragment binds as Date#toString, which Postgres
  // rejects; the drizzle column serializer only runs for column-typed
  // comparisons. Bind the ISO text and cast to the columns' own type.
  const olderThanParam = sql`${olderThan.toISOString()}::timestamp`;
  // Compared against `retry_at`, which the application clock wrote; the
  // database clock and session time zone are deliberately not consulted.
  const nowParam = sql`${new Date().toISOString()}::timestamp`;
  const [row] = await db
    .select({ count: count() })
    .from(fastAgentParentEvents)
    .where(
      and(
        pendingPredicate(),
        sql`${queueEligibleSince()} < ${olderThanParam}`,
        sql`NOT EXISTS (
          SELECT 1 FROM fast_agent_parent_events AS head
          WHERE head.conversation_id = ${fastAgentParentEvents.conversationId}
            AND head.id <> ${fastAgentParentEvents.id}
            AND head.delivered_at IS NULL
            AND head.discarded_at IS NULL
            AND head.admission IS NULL
            AND head.retry_at > ${nowParam}
            AND head.created_at <= ${fastAgentParentEvents.createdAt}
        )`,
      ),
    );
  return row?.count ?? 0;
}

/** Recreate BullMQ wakeups for durable rows after restarts or Redis outages. */
export async function recoverPendingFastAgentParentEvents(): Promise<number> {
  const rows = await db
    .select({
      conversationId: fastAgentParentEvents.conversationId,
      eventKey: fastAgentParentEvents.eventKey,
    })
    .from(fastAgentParentEvents)
    .where(pendingPredicate())
    .orderBy(
      asc(fastAgentParentEvents.createdAt),
      asc(fastAgentParentEvents.id),
    );

  for (const row of rows) {
    await addWakeupJob(row);
  }

  // Rows parked for a scheduled retry get their delayed wakeup re-added, so
  // a Redis outage or a restart between the schedule and its time does not
  // leave the retry waiting for a sweep that happens to land after it.
  const scheduled = await db
    .select({
      conversationId: fastAgentParentEvents.conversationId,
      eventKey: fastAgentParentEvents.eventKey,
      retryAt: fastAgentParentEvents.retryAt,
    })
    .from(fastAgentParentEvents)
    .where(scheduledRetryPredicate());
  for (const row of scheduled) {
    await wakeFastAgentParentEventAt(
      { conversationId: row.conversationId, eventKey: row.eventKey },
      row.retryAt!,
    );
  }
  return rows.length;
}
