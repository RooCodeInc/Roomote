export { getFastSessionComposerSuggestionCommand } from './composer-suggestion';

import { randomUUID } from 'node:crypto';
import { after } from 'next/server';
import { TRPCError } from '@trpc/server';

import {
  acquireFastAgentTurnLock,
  answerFastAgentQuestion,
  buildFastAgentSetupAdapter,
  createFastAgentWebTaskLauncher,
  FastAgentDurableRetryScheduledError,
  getOrCreateFastAgentSession,
  requestFastAgentTurnStop,
  resolveApiBaseUrl,
  type FastAgentPlatformEventKind,
  type FastAgentPlatformEventVisibility,
  type FastAgentTurnSource,
  upsertFastAgentMessage,
} from '@roomote/cloud-agents/server';
import {
  buildFastAgentArtifactCreator,
  buildFastAgentSurfaceReplyDelivery,
  createFastAgentSessionArtifact,
  admitFastAgentHumanFollowUp,
  notifyFastWebSessionAttention,
  persistFastAgentInlineHumanTurn,
  resolveUserMcpServerConfigs,
  startFastSessionGoal,
  wakeFastAgentParentEventAt,
  wakeFastAgentParentEventNow,
  wakeFastAgentParentEventsOnTurnRelease,
  type FastAgentSurfaceReplyDelivery,
  type FastAgentHumanFollowUpAdmission,
} from '@roomote/sdk/server';
import {
  and,
  db,
  deploymentSettings,
  ensureSessionForFastConversation,
  eq,
  fastAgentConversations,
  fastAgentMessages,
  getSessionForFastConversation,
  retireCanonicalPrReviewActionsForDestinationKey,
  sessions,
  isPrivateSessionsExperimentEnabled,
  setIntegrationToolAutoForSession,
  sql,
  stopFastConversationWebhooks,
} from '@roomote/db/server';
import {
  ACP_ENVELOPE_EVENT_TYPES,
  formatRequestUserInputResponseText,
  formatErrorForLog,
  getAcpRequestUserInputValidationError,
  getUserDisplayName,
  isSetupIntegrationDiscoveryQuestionId,
  isSetupStarterTaskId,
  parseAcpRequestUserInputAnswers,
  parseAcpRequestUserInputPayload,
  parseAcpRequestUserInputResponsePayload,
  parseFastAgentCapabilityOfferPayload,
  type FastAgentCapabilityId,
  normalizeSetupNewSetupSession,
  normalizeSetupNewState,
  normalizeAcpRequestUserInputAnswers,
  type AcpRequestUserInputAnswers,
  type AcpRequestUserInputPayload,
  type FastAgentSetupTurnContext,
  type ReasoningEffort,
} from '@roomote/types';
import type { FastAgentTurnAdapter } from '@roomote/cloud-agents/server';
import { refreshSessionPresence } from '@roomote/redis';
import { captureEvent } from '@roomote/telemetry/server';

import type { UserAuthSuccess } from '@/types';
import {
  findAccessibleFastSession,
  findReadableFastSession,
  buildFastSessionPrReviewDestinationKey,
  getFastSessionById,
  getFastSessionTranscriptPage,
  getFastSessionPrReviewOfferStatus,
  getFastSessionTasks,
  hasFastSessionQueuedMessages,
  releaseFastSessionQueuedMessageSteerReservation,
  reserveFastSessionQueuedMessageForSteer,
  updateFastSessionPrReviewOfferStatus,
  withdrawFastSessionQueuedMessage,
  type FastSessionMessageCursor,
} from '@/lib/server/fast-sessions';
import { handleWebPrReviewAction } from '@/lib/server/pr-review-actions';
import {
  currentEpochSeconds,
  signArtifactId,
} from '@/lib/server/artifact-signature';
import type { PinnedFastSessionLaunchInput } from './input';
import { startPinnedFastSessionLaunch } from './pinned-launch';
import {
  canAssessAutoToolApprovals,
  isAutoToolApprovalsExperimentEnabled,
} from './auto-tool-approvals';

const ARTIFACT_SIGNATURE_CACHE_WINDOW_SECONDS = 60 * 60;

/**
 * Persist the session's model settings when the caller sent an explicit
 * choice, and return the effective settings for this turn. An omitted field
 * falls back to what the session already stores, so the choice sticks across
 * replies and reloads.
 */
async function resolveSessionModelSettings(
  sessionId: string,
  input: {
    model?: string | null;
    reasoningEffort?: ReasoningEffort | null;
  },
  stored: { model: string | null; reasoningEffort: ReasoningEffort | null },
): Promise<{ model?: string; reasoningEffort?: ReasoningEffort }> {
  const changes: Partial<{
    model: string | null;
    reasoningEffort: ReasoningEffort | null;
  }> = {};
  if (input.model !== undefined && input.model !== stored.model) {
    changes.model = input.model || null;
  }
  if (
    input.reasoningEffort !== undefined &&
    input.reasoningEffort !== stored.reasoningEffort
  ) {
    changes.reasoningEffort = input.reasoningEffort || null;
  }
  if (Object.keys(changes).length > 0) {
    await db
      .update(fastAgentConversations)
      .set(changes)
      .where(eq(fastAgentConversations.id, sessionId));
  }

  // An explicit null is a reset: it must yield undefined for this turn too,
  // not fall back to the stored override the update just cleared.
  return {
    model:
      (input.model === undefined ? stored.model : input.model) ?? undefined,
    reasoningEffort:
      (input.reasoningEffort === undefined
        ? stored.reasoningEffort
        : input.reasoningEffort) ?? undefined,
  };
}

type WebFastAgentConversation = {
  surface: 'web';
  workspaceId: string;
  conversationId: string;
};

type WebFastAgentTurnInput = {
  userId: string;
  delivery: FastAgentSurfaceReplyDelivery;
  question: string;
  images?: string[];
  attachmentTexts?: string[];
  model?: string;
  reasoningEffort?: ReasoningEffort;
  senderDisplayName?: string;
  turnSource?: FastAgentTurnSource;
  platformEventKind?: FastAgentPlatformEventKind;
  platformEventVisibility?: FastAgentPlatformEventVisibility;
  /** Deterministic turn ID override. Canonical event IDs derive from it, so a
   * fixed value lets a turn be claimed idempotently across retries. */
  currentMessageId?: string;
  /** Fast conversation id for durable admission of a human turn. Platform
   * turns (kickoffs, artifact builds) omit it and stay non-replayable. */
  durableSessionId?: string;
  /** Skip the turn if this exact canonical event row already exists when the
   * turn acquires its lock. This is the atomic claim for the setup kickoff:
   * concurrent submits can both pass the pre-schedule check, but the first
   * kickoff persists its prompt row under the turn lock, so the re-check
   * under the same lock is race-free — and unlike a transcript-emptiness
   * probe it is not fooled by an early human reply in the new session. */
  skipIfEventExists?: {
    conversationId: string;
    eventId: string;
  };
  /** Skip an idempotent platform turn only after it has a durable terminal
   * response. The synthetic prompt is deliberately not a completion marker:
   * it is persisted before inference and must remain retryable after failure. */
  skipIfTurnCompleted?: { conversationId: string; turnId: string };
  setupSnapshot?: string;
  setupSession?: boolean;
  /** Spoken on a voice call: Fast returns its result to the voice instead
   * of writing a chat reply. */
  voiceMode?: boolean;
  setupContext?: FastAgentSetupTurnContext;
  adapterExtensions?: Partial<FastAgentTurnAdapter>;
  preAdmitted?: Extract<FastAgentHumanFollowUpAdmission, { kind: 'turn' }>;
};

async function hasCompletedWebFastAgentTurn(input: {
  conversationId: string;
  turnId: string;
}): Promise<boolean> {
  const [completion] = await db
    .select({ id: fastAgentMessages.id })
    .from(fastAgentMessages)
    .where(
      and(
        eq(fastAgentMessages.conversationId, input.conversationId),
        eq(fastAgentMessages.turnId, input.turnId),
        sql`(
          (${fastAgentMessages.eventType} = ${ACP_ENVELOPE_EVENT_TYPES.AssistantMessage}
            AND ${fastAgentMessages.metadata} ->> 'purpose' IN ('closeout', 'clarification'))
          OR ${fastAgentMessages.eventType} IN (
            ${ACP_ENVELOPE_EVENT_TYPES.RequestUserInput},
            ${ACP_ENVELOPE_EVENT_TYPES.CapabilityOffer}
          )
        )`,
      ),
    )
    .limit(1);
  return Boolean(completion);
}

/**
 * Run one web-initiated Fast turn after the caller's response is ready. The
 * transcript view picks up canonical rows as the turn persists them. The Redis
 * turn lock serializes turns per conversation, so queued replies simply wait
 * their turn. The delivery's adapter routes agent replies to the conversation's
 * home surface (Slack/Discord threads for sessions that live there; the
 * canonical transcript alone for web).
 */
async function runWebFastAgentTurn({
  userId,
  delivery,
  question,
  images,
  attachmentTexts,
  model,
  reasoningEffort,
  senderDisplayName,
  currentMessageId,
  skipIfEventExists,
  skipIfTurnCompleted,
  turnSource,
  platformEventKind,
  platformEventVisibility,
  setupSnapshot,
  setupSession,
  voiceMode,
  setupContext,
  adapterExtensions,
  durableSessionId,
  preAdmitted,
}: WebFastAgentTurnInput): Promise<void> {
  const conversation = delivery.conversation;
  const release =
    preAdmitted?.kind === 'turn'
      ? preAdmitted.turnLock
      : await acquireFastAgentTurnLock({ conversation });
  if (!release) {
    console.error(
      `[Fast Web] Turn lock did not become available for ${conversation.conversationId}`,
    );
    return;
  }
  if (durableSessionId) {
    wakeFastAgentParentEventsOnTurnRelease(release, durableSessionId);
  }

  const apiBaseUrl = resolveApiBaseUrl() ?? undefined;
  try {
    if (preAdmitted?.settled) {
      return;
    }

    if (skipIfEventExists) {
      const [existingEvent] = await db
        .select({ id: fastAgentMessages.id })
        .from(fastAgentMessages)
        .where(
          and(
            eq(
              fastAgentMessages.conversationId,
              skipIfEventExists.conversationId,
            ),
            eq(fastAgentMessages.eventId, skipIfEventExists.eventId),
          ),
        )
        .limit(1);
      if (existingEvent) {
        console.log(
          `[Fast Web] Skipping duplicate turn for ${conversation.conversationId}: event ${skipIfEventExists.eventId} already ran.`,
        );
        return;
      }
    }

    if (skipIfTurnCompleted) {
      if (await hasCompletedWebFastAgentTurn(skipIfTurnCompleted)) {
        console.log(
          `[Fast Web] Skipping completed turn for ${conversation.conversationId}: turn ${skipIfTurnCompleted.turnId} already finished.`,
        );
        return;
      }
    }

    const turnMessageId = currentMessageId ?? `web-${randomUUID()}`;
    // Durable admission: a web turn is persisted under this process's claim
    // before it runs, so an interruption hands it to the queue. Platform
    // events ride the same row with their framing recorded. Setup context is
    // serializable, so its trusted adapter can be rebuilt by queue recovery.
    const durableTurn = preAdmitted?.durable
      ? preAdmitted.durable
      : durableSessionId && (!adapterExtensions || setupContext)
        ? await persistFastAgentInlineHumanTurn({
            parent: { sessionId: durableSessionId, conversation },
            event: {
              type: 'human_follow_up',
              eventId: turnMessageId,
              currentMessageId: turnMessageId,
              userId,
              question,
              webFollowUp: true,
              ...(images?.length ? { images } : {}),
              ...(attachmentTexts?.length ? { attachmentTexts } : {}),
              ...(senderDisplayName ? { senderDisplayName } : {}),
              ...(turnSource === 'platform_event'
                ? {
                    turnSource,
                    ...(platformEventKind ? { platformEventKind } : {}),
                    ...(platformEventVisibility
                      ? { platformEventVisibility }
                      : {}),
                  }
                : {}),
              ...(setupSession ? { setupSession: true } : {}),
              ...(voiceMode ? { voiceMode: true } : {}),
              ...(setupContext ? { setupContext } : {}),
            },
          }).catch((error) => {
            console.error(
              `[Fast Web] Failed to persist turn admission: ${formatErrorForLog(error)}`,
            );
            return null;
          })
        : null;
    if (durableTurn && durableSessionId) {
      release.durableRowId = durableTurn.id;
      release.durableResume = () =>
        wakeFastAgentParentEventNow({
          conversationId: durableSessionId,
          eventKey: durableTurn.eventKey,
        });
    }
    await answerFastAgentQuestion({
      question,
      images,
      attachmentTexts,
      userId,
      apiBaseUrl,
      conversation,
      currentMessageId: turnMessageId,
      signal: release.signal,
      ...(durableTurn ? { durableAdmission: { eventId: durableTurn.id } } : {}),
      // A row admission found still pending is an interrupted earlier
      // attempt (a kickoff re-scheduled after a restart); run it as a
      // resumption so recorded actions are not repeated.
      ...(durableTurn?.resumed ? { resumedAfterInterruption: true } : {}),
      model,
      reasoningEffort,
      senderDisplayName,
      ...(turnSource
        ? {
            turnSource,
            ...(platformEventKind ? { platformEventKind } : {}),
            ...(platformEventVisibility ? { platformEventVisibility } : {}),
          }
        : {}),
      ...(setupContext?.setupSnapshot || setupSnapshot
        ? { setupSnapshot: setupContext?.setupSnapshot ?? setupSnapshot }
        : {}),
      setupSession,
      ...(voiceMode ? { voiceMode: true } : {}),
      adapter: {
        ...(durableSessionId
          ? {
              notifyUserAttention: ({
                kind,
                presentationKind,
                eventId,
                message,
                manual,
              }) =>
                notifyFastWebSessionAttention({
                  fastConversationId: durableSessionId,
                  kind,
                  presentationKind,
                  eventId,
                  message,
                  manual,
                }).then(() => undefined),
            }
          : {}),
        resolveMcpServerConfigs: () =>
          resolveUserMcpServerConfigs({
            userId,
            apiBaseUrl,
            includeRoomoteMemberTools: true,
          }),
        ...(durableTurn && durableSessionId
          ? {
              requestDurableResume: () =>
                wakeFastAgentParentEventNow({
                  conversationId: durableSessionId,
                  eventKey: durableTurn.eventKey,
                }),
              requestDurableRetry: (retryAt: Date) =>
                wakeFastAgentParentEventAt(
                  {
                    conversationId: durableSessionId,
                    eventKey: durableTurn.eventKey,
                  },
                  retryAt,
                ),
            }
          : {}),
        ...delivery.adapter,
        ...(setupContext
          ? buildFastAgentSetupAdapter(setupContext, { setupSession })
          : {}),
        ...adapterExtensions,
      },
    });
  } catch (error) {
    if (error instanceof FastAgentDurableRetryScheduledError) {
      // Not a failure: the queue re-runs this turn at the scheduled time.
      console.info(
        `[Fast Web] Turn parked for a durable retry for ${conversation.conversationId}: ${error.message}`,
      );
      return;
    }
    console.error(
      `[Fast Web] Turn failed for ${conversation.conversationId}: ${formatErrorForLog(error)}`,
    );
  } finally {
    await release().catch(() => {});
    await adapterExtensions?.onTurnSettled?.().catch((error) => {
      console.error(
        `[Fast Web] Post-turn reconciliation failed for ${conversation.conversationId}: ${formatErrorForLog(error)}`,
      );
    });
  }
}

export function scheduleWebFastAgentTurn(input: WebFastAgentTurnInput): void {
  // Keep the server invocation alive after tRPC returns the session to the UI.
  // A detached promise can be suspended between a retry notice and its timer.
  after(() => runWebFastAgentTurn(input));
}
export async function startFastSessionCommand(
  auth: UserAuthSuccess,
  input: {
    text: string;
    images?: string[];
    attachmentTexts?: string[];
    model?: string | null;
    reasoningEffort?: ReasoningEffort | null;
    conversationId?: string;
    privacy?: 'shared' | 'private';
    pinnedLaunch?: PinnedFastSessionLaunchInput;
    voiceCall?: boolean;
    autoToolApprovals?: boolean;
  },
): Promise<{
  sessionId: string;
  fastConversationId?: string;
  taskId?: string;
}> {
  if (
    input.privacy === 'private' &&
    !(await isPrivateSessionsExperimentEnabled())
  ) {
    throw new Error('Private sessions are not enabled for this deployment.');
  }
  if (input.autoToolApprovals) {
    if (!(await isAutoToolApprovalsExperimentEnabled(auth))) {
      throw new Error('Auto tool approvals are not enabled.');
    }
    // The same rule as choosing Auto mid-session: without something to
    // assess calls with, the first tool call would only pause the session.
    if (!(await canAssessAutoToolApprovals())) {
      throw new Error('Auto isn’t available yet.');
    }
  }
  if (input.pinnedLaunch) {
    if (input.autoToolApprovals) {
      // The task would start before Auto could be turned on for its session.
      throw new Error(
        'Auto cannot be turned on when starting a pinned environment task.',
      );
    }
    if (input.privacy === 'private') {
      throw new Error(
        'Private sessions cannot start as pinned environment tasks.',
      );
    }
    return startPinnedFastSessionLaunch(auth, {
      text: input.text,
      images: input.images,
      attachmentTexts: input.attachmentTexts,
      model: input.model,
      reasoningEffort: input.reasoningEffort,
      pinnedLaunch: input.pinnedLaunch,
    });
  }

  const conversation: WebFastAgentConversation = {
    surface: 'web',
    workspaceId: auth.userId,
    conversationId: input.conversationId ?? randomUUID(),
  };

  const session = await getOrCreateFastAgentSession({
    userId: auth.userId,
    conversation,
    ...(input.privacy ? { privacy: input.privacy } : {}),
    userInitiated: { surface: 'web', trigger: 'message' },
  });
  const settings = await resolveSessionModelSettings(session.id, input, {
    model: null,
    reasoningEffort: null,
  });
  const unifiedSession = await ensureSessionForFastConversation(db, session.id);
  // Before the first turn, so its tool calls are already assessed. The
  // owner asked for the check; without it the turn must not run.
  if (
    input.autoToolApprovals &&
    !(await setIntegrationToolAutoForSession({
      sessionId: unifiedSession.id,
      userId: auth.userId,
      enabled: true,
    }))
  ) {
    throw new Error('Could not turn Auto on for this session.');
  }

  const kickoffTurnId = input.conversationId
    ? `web-kickoff:${session.id}`
    : undefined;
  const kickoffPromptEventId = kickoffTurnId
    ? `${kickoffTurnId}:user`
    : undefined;
  // A voice call with nothing pre-typed opens an empty Session; the first
  // thing the person says arrives as an ordinary reply once the call is up.
  const hasKickoffContent = Boolean(
    input.text.trim() || input.images?.length || input.attachmentTexts?.length,
  );
  let scheduleKickoff = session.created && hasKickoffContent;
  if (!scheduleKickoff && hasKickoffContent && kickoffPromptEventId) {
    const [existingKickoff] = await db
      .select({ id: fastAgentMessages.id })
      .from(fastAgentMessages)
      .where(
        and(
          eq(fastAgentMessages.conversationId, session.id),
          eq(fastAgentMessages.eventId, kickoffPromptEventId),
        ),
      )
      .limit(1);
    if (!existingKickoff) {
      scheduleKickoff = true;
    }
  }

  if (scheduleKickoff) {
    if (input.conversationId) {
      await refreshSessionPresence({
        sessionId: unifiedSession.id,
        userId: auth.userId,
        clientId: input.conversationId,
      }).catch((error) => {
        console.warn(
          `[Fast Web] Failed to seed Session presence before kickoff: ${formatErrorForLog(error)}`,
        );
      });
    }
    const launchTask = createFastAgentWebTaskLauncher({
      userId: auth.userId,
    });
    const { resolveSetupSessionTurnContext } =
      await import('../setup/setup-session');
    const capabilityContext = await resolveSetupSessionTurnContext(
      auth,
      unifiedSession.id,
    );

    scheduleWebFastAgentTurn({
      userId: auth.userId,
      delivery: {
        conversation,
        adapter: {
          createArtifact: (artifact) => {
            return createFastAgentSessionArtifact({
              sessionId: unifiedSession.id,
              ...artifact,
            });
          },
          launchTask,
          postReply: async () => {},
        },
      },
      question: input.text,
      images: input.images,
      attachmentTexts: input.attachmentTexts,
      model: settings.model,
      reasoningEffort: settings.reasoningEffort,
      durableSessionId: session.id,
      // A call opened with typed text: its first reply belongs to the voice.
      ...(input.voiceCall ? { voiceMode: true } : {}),
      ...(kickoffTurnId && kickoffPromptEventId
        ? {
            currentMessageId: kickoffTurnId,
            skipIfEventExists: {
              conversationId: session.id,
              eventId: kickoffPromptEventId,
            },
          }
        : {}),
      ...capabilityContext,
    });
  }

  return {
    sessionId: unifiedSession?.id ?? session.id,
    fastConversationId: session.id,
  };
}

/**
 * Creates (or reuses) the first-run setup session and schedules its kickoff
 * as a trusted setup platform event instead of a human message. The
 * deterministic conversationId makes creation idempotent per launch batch. A
 * kickoff is scheduled on creation, and again on reuse while the transcript
 * is still empty: creation can commit while a later failure (or a process
 * crash) loses the kickoff, and an empty transcript means it never ran.
 */
export async function startSetupFastSessionCommand(
  auth: UserAuthSuccess,
  input: {
    conversationId: string;
    title: string;
    event: Record<string, unknown>;
  },
): Promise<{ sessionId: string; created: boolean }> {
  const conversation: WebFastAgentConversation = {
    surface: 'web',
    workspaceId: auth.userId,
    conversationId: input.conversationId,
  };

  const session = await getOrCreateFastAgentSession({
    userId: auth.userId,
    conversation,
  });

  // The kickoff turn runs under a deterministic turn ID. Only a durable
  // terminal response completes it; a prompt row left by failed inference is
  // intentionally retried.
  const kickoffTurnId = `setup-kickoff:${session.id}`;

  let scheduleKickoff = session.created;
  if (!scheduleKickoff) {
    scheduleKickoff = !(await hasCompletedWebFastAgentTurn({
      conversationId: session.id,
      turnId: kickoffTurnId,
    }));
  }

  if (scheduleKickoff) {
    // Fixed, human-authored-style title: marking it user-edited keeps the
    // LLM title refresh from renaming the setup session later. Best-effort:
    // a failed rename must never cost the kickoff and the starter launches.
    const titleEditedByUserAt = new Date();
    try {
      await Promise.all([
        db
          .update(fastAgentConversations)
          .set({ title: input.title, titleEditedByUserAt })
          .where(eq(fastAgentConversations.id, session.id)),
        db
          .update(sessions)
          .set({ title: input.title, titleEditedByUserAt })
          .where(eq(sessions.fastConversationId, session.id)),
      ]);
    } catch (error) {
      console.error(
        `[Fast Web] Failed to title setup session ${session.id}: ${formatErrorForLog(error)}`,
      );
    }

    scheduleWebFastAgentTurn({
      userId: auth.userId,
      delivery: {
        conversation,
        adapter: {
          createArtifact: buildFastAgentArtifactCreator(session.id),
          launchTask: createFastAgentWebTaskLauncher({
            userId: auth.userId,
          }),
          postReply: async () => {},
        },
      },
      question: `<platform_event>${JSON.stringify(input.event)}</platform_event>`,
      turnSource: 'platform_event',
      platformEventKind: 'setup',
      platformEventVisibility: 'required',
      currentMessageId: kickoffTurnId,
      durableSessionId: session.id,
      skipIfTurnCompleted: {
        conversationId: session.id,
        turnId: kickoffTurnId,
      },
    });
  }

  const unifiedSession = await getSessionForFastConversation(db, session.id);
  return {
    sessionId: unifiedSession?.id ?? session.id,
    created: session.created,
  };
}

export async function getFastSessionTasksCommand(
  auth: UserAuthSuccess,
  sessionId: string,
) {
  const tasks = await getFastSessionTasks(auth, sessionId);
  if (!tasks) return null;

  const artifactSignatureTimestamp =
    Math.floor(
      currentEpochSeconds() / ARTIFACT_SIGNATURE_CACHE_WINDOW_SECONDS,
    ) * ARTIFACT_SIGNATURE_CACHE_WINDOW_SECONDS;

  return tasks.map((task) => ({
    ...task,
    artifacts: task.artifacts.map((artifact) => {
      const isImage = artifact.contentType.startsWith('image/');
      const isVideo = artifact.contentType.startsWith('video/');
      const previewUrl =
        isImage || isVideo
          ? `/api/artifacts/${artifact.id}/raw?sig=${signArtifactId(artifact.id, artifactSignatureTimestamp)}&ts=${artifactSignatureTimestamp}`
          : undefined;

      return {
        ...artifact,
        thumbnailUrl: isImage ? previewUrl : undefined,
        previewUrl: isVideo ? previewUrl : undefined,
      };
    }),
  }));
}

/** Client-facing Fast transcript load: canonical rows plus paging state. */
export async function getFastSessionMessagesCommand(
  auth: UserAuthSuccess,
  sessionId: string,
) {
  const session = await findReadableFastSession(auth, sessionId);
  if (!session) {
    throw new Error('Session not found');
  }
  const detail = await getFastSessionById(auth, session.id);
  if (!detail) {
    throw new Error('Session not found');
  }
  return {
    sessionId: detail.id,
    title: detail.title,
    model: detail.model,
    reasoningEffort: detail.reasoningEffort,
    messages: detail.messages,
    queuedMessages: detail.queuedMessages,
    hasOlderMessages: detail.hasOlderMessages,
  };
}

export async function getFastSessionOlderMessagesCommand(
  auth: UserAuthSuccess,
  input: {
    sessionId: string;
    cursor: FastSessionMessageCursor;
  },
) {
  const page = await getFastSessionTranscriptPage(
    auth,
    input.sessionId,
    input.cursor,
  );
  if (!page) throw new Error('Session not found');
  return page;
}

export async function updateFastSessionModelSelectionCommand(
  auth: UserAuthSuccess,
  input: {
    sessionId: string;
    model?: string | null;
    reasoningEffort?: ReasoningEffort | null;
  },
): Promise<{ success: true }> {
  const session = await findAccessibleFastSession(auth, input.sessionId);
  if (!session) {
    throw new Error('Session not found');
  }

  await resolveSessionModelSettings(session.id, input, {
    model: session.model,
    reasoningEffort: session.reasoningEffort,
  });

  return { success: true };
}

export async function replyToFastSessionCommand(
  auth: UserAuthSuccess,
  input: {
    sessionId: string;
    clientMessageId?: string;
    voiceMode?: boolean;
    text: string;
    images?: string[];
    attachmentTexts?: string[];
    model?: string | null;
    reasoningEffort?: ReasoningEffort | null;
  },
): Promise<{
  success: true;
  admission: 'turn' | 'queued';
  clientMessageId: string;
}> {
  const session = await findAccessibleFastSession(auth, input.sessionId);
  if (!session) {
    throw new Error('Session not found');
  }
  const { resolveSetupSessionTurnContext } =
    await import('../setup/setup-session');
  const setupContext = await resolveSetupSessionTurnContext(auth, session.id);

  const senderDisplayName =
    getUserDisplayName({ name: auth.name, email: auth.primaryEmail }) ?? null;
  const clientMessageId = input.clientMessageId ?? randomUUID();
  const [settings, delivery] = await Promise.all([
    resolveSessionModelSettings(session.id, input, {
      model: session.model,
      reasoningEffort: session.reasoningEffort,
    }),
    buildFastAgentSurfaceReplyDelivery({
      sessionId: session.id,
      userId: auth.userId,
      senderDisplayName,
      question: input.text,
      currentMessageId: clientMessageId,
      webFollowUp: true,
    }),
  ]);
  if (!delivery) {
    throw new Error(
      "This session's chat surface is not connected, so replies cannot be delivered.",
    );
  }

  const retiredDeliveryIds =
    await retireCanonicalPrReviewActionsForDestinationKey({
      destinationKind: 'fast_conversation',
      destinationKey: buildFastSessionPrReviewDestinationKey(session),
    });
  await updateFastSessionPrReviewOfferStatus(
    session.id,
    retiredDeliveryIds,
    'dismissed',
  );

  const hasQueuedMessages = await hasFastSessionQueuedMessages(session.id);
  const admission = await admitFastAgentHumanFollowUp({
    parent: {
      sessionId: session.id,
      conversation: delivery.canonicalConversation ?? delivery.conversation,
    },
    event: {
      type: 'human_follow_up',
      eventId: clientMessageId,
      currentMessageId: clientMessageId,
      userId: auth.userId,
      question: input.text,
      ...(input.images?.length ? { images: input.images } : {}),
      ...(input.attachmentTexts?.length
        ? { attachmentTexts: input.attachmentTexts }
        : {}),
      ...(senderDisplayName ? { senderDisplayName } : {}),
      webFollowUp: true,
      ...(input.voiceMode ? { voiceMode: true } : {}),
      ...(setupContext?.setupContext
        ? { setupContext: setupContext.setupContext }
        : {}),
      ...(setupContext?.setupSession ? { setupSession: true } : {}),
    },
    forceQueue: hasQueuedMessages,
  });

  if (admission.kind === 'turn') {
    after(() =>
      runWebFastAgentTurn({
        userId: auth.userId,
        delivery,
        question: input.text,
        images: input.images,
        attachmentTexts: input.attachmentTexts,
        model: settings.model,
        reasoningEffort: settings.reasoningEffort,
        ...(senderDisplayName ? { senderDisplayName } : {}),
        currentMessageId: clientMessageId,
        durableSessionId: session.id,
        ...(input.voiceMode ? { voiceMode: true } : {}),
        ...setupContext,
        preAdmitted: admission,
      }),
    );
  }

  return {
    success: true,
    admission: admission.kind === 'turn' ? 'turn' : 'queued',
    clientMessageId,
  };
}

/**
 * Withdraw the caller's own follow-up while it still waits in the Session
 * queue. `not_queued` means delivery already started or the message is no
 * longer pending, so there is nothing left to withdraw.
 */
export async function deleteFastSessionQueuedMessageCommand(
  auth: UserAuthSuccess,
  input: { sessionId: string; clientMessageId: string },
): Promise<{ outcome: 'withdrawn' | 'not_queued' }> {
  const session = await findAccessibleFastSession(auth, input.sessionId);
  if (!session) {
    throw new Error('Session not found');
  }

  const outcome = await withdrawFastSessionQueuedMessage({
    sessionId: session.id,
    clientMessageId: input.clientMessageId,
    userId: auth.userId,
  });
  if (outcome === 'forbidden') {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Only the sender can delete a queued message',
    });
  }
  return { outcome };
}

export async function stopFastSessionCommand(
  auth: UserAuthSuccess,
  input: { sessionId: string },
): Promise<{
  outcome: 'stopped' | 'not_running' | 'timed_out';
}> {
  const session = await findAccessibleFastSession(auth, input.sessionId);
  if (!session) throw new Error('Session not found');

  await stopFastConversationWebhooks(session.id);

  return {
    outcome: await requestFastAgentTurnStop({
      surface: session.surface,
      workspaceId: session.workspaceId,
      conversationId: session.conversationId,
    }),
  };
}

/** Stop the active predecessor, then wake the oldest queued web follow-up. */
export async function steerFastSessionQueuedMessageCommand(
  auth: UserAuthSuccess,
  input: { sessionId: string; clientMessageId: string },
): Promise<{
  outcome: 'steered' | 'not_queued' | 'not_first' | 'timed_out';
}> {
  const session = await findAccessibleFastSession(auth, input.sessionId);
  if (!session) throw new Error('Session not found');

  const reservation = await reserveFastSessionQueuedMessageForSteer({
    sessionId: session.id,
    clientMessageId: input.clientMessageId,
  });
  if (reservation.outcome !== 'reserved') return reservation;

  let stopOutcome: 'stopped' | 'not_running' | 'timed_out';
  try {
    stopOutcome = await requestFastAgentTurnStop({
      surface: session.surface,
      workspaceId: session.workspaceId,
      conversationId: session.conversationId,
    });
  } finally {
    try {
      await releaseFastSessionQueuedMessageSteerReservation(reservation);
    } finally {
      await wakeFastAgentParentEventNow({
        conversationId: session.id,
        eventKey: reservation.eventKey,
      }).catch((error) => {
        console.warn(
          `[Fast Web] Failed to wake a steered queued message: ${formatErrorForLog(error)}`,
        );
      });
    }
  }

  return {
    outcome: stopOutcome === 'timed_out' ? 'timed_out' : 'steered',
  };
}

export async function startFastSessionGoalCommand(
  auth: UserAuthSuccess,
  input: { sessionId: string; objective: string; clientMessageId?: string },
) {
  const session = await findAccessibleFastSession(auth, input.sessionId);
  if (!session) throw new Error('Session not found');
  return startFastSessionGoal({
    sessionId: session.id,
    userId: auth.userId,
    senderDisplayName:
      getUserDisplayName({ name: auth.name, email: auth.primaryEmail }) ?? null,
    objective: input.objective,
    currentMessageId: input.clientMessageId ?? `web-goal:${randomUUID()}`,
  });
}

export async function handleFastSessionPrReviewActionCommand(
  auth: UserAuthSuccess,
  input: {
    sessionId: string;
    deliveryId: string;
    choice: 'yes' | 'auto' | 'dismiss';
  },
): Promise<{
  status: 'pending' | 'resolved' | 'auto_resolved' | 'dismissed' | 'stale';
}> {
  const session = await findAccessibleFastSession(auth, input.sessionId);
  if (!session) throw new Error('Session not found');

  return handleWebPrReviewAction({
    deliveryId: input.deliveryId,
    choice: input.choice,
    actingUserId: auth.userId,
    expectedDestinationKind: 'fast_conversation',
    expectedDestinationKey: buildFastSessionPrReviewDestinationKey(session),
    getOfferStatus: () =>
      getFastSessionPrReviewOfferStatus(session.id, input.deliveryId),
    updateOfferStatus: (status) =>
      updateFastSessionPrReviewOfferStatus(
        session.id,
        [input.deliveryId],
        status,
      ),
  });
}

export async function resolveFastSessionCapabilityOfferCommand(
  auth: UserAuthSuccess,
  input: {
    sessionId: string;
    offerId: string;
    capability: FastAgentCapabilityId;
    resolution: 'completed' | 'dismissed';
    selectedIds?: string[];
  },
): Promise<{ success: true }> {
  if (!auth.isAdmin)
    throw new Error('Only administrators can use capability cards.');
  const session = await findAccessibleFastSession(auth, input.sessionId);
  if (!session) throw new Error('Session not found');
  const [offer] = await db
    .select({
      eventId: fastAgentMessages.eventId,
      payload: fastAgentMessages.payload,
    })
    .from(fastAgentMessages)
    .where(
      and(
        eq(fastAgentMessages.conversationId, session.id),
        eq(
          fastAgentMessages.eventType,
          ACP_ENVELOPE_EVENT_TYPES.CapabilityOffer,
        ),
        sql`${fastAgentMessages.payload}->>'offerId' = ${input.offerId}`,
      ),
    )
    .limit(1);
  const parsed = parseFastAgentCapabilityOfferPayload(offer?.payload);
  if (!offer || !parsed || parsed.capability !== input.capability) {
    throw new Error('This capability offer is no longer valid.');
  }
  const selectedStarterIds = (input.selectedIds ?? []).filter(
    isSetupStarterTaskId,
  );
  if (input.capability !== 'starter_work' && input.selectedIds?.length) {
    throw new Error('Selections are only valid for starter-work offers.');
  }
  if (
    input.capability === 'starter_work' &&
    selectedStarterIds.length !== (input.selectedIds ?? []).length
  ) {
    throw new Error('A selected starter task was not found.');
  }
  const now = new Date();
  let responseCreated = false;
  let advancedInitialSetup = false;
  await db.transaction(async (tx) => {
    const insertedResponses = await tx
      .insert(fastAgentMessages)
      .values({
        conversationId: session.id,
        eventId: `${offer.eventId}:response`,
        turnId: offer.eventId,
        turnSeq: 2_000_000_000,
        ts: now.getTime(),
        eventType: ACP_ENVELOPE_EVENT_TYPES.CapabilityOfferResponse,
        role: 'user',
        contentBlocks: [
          {
            type: 'text',
            text:
              input.resolution === 'dismissed'
                ? `Not now: ${input.capability.replaceAll('_', ' ')}.`
                : `Completed: ${input.capability.replaceAll('_', ' ')}.`,
          },
        ],
        metadata: {
          visibleInTranscript: true,
          inputKind: 'capability_offer_response',
        },
        payload: {
          offerId: input.offerId,
          capability: input.capability,
          resolution: input.resolution,
          ...(selectedStarterIds.length
            ? { selectedIds: selectedStarterIds }
            : {}),
        },
        source: 'web',
      })
      .onConflictDoNothing({
        target: [fastAgentMessages.conversationId, fastAgentMessages.eventId],
      })
      .returning({ eventId: fastAgentMessages.eventId });
    responseCreated = insertedResponses.length > 0;
    if (!responseCreated) return;

    const [settings] = await tx
      .select({ setupNewState: deploymentSettings.setupNewState })
      .from(deploymentSettings)
      .where(eq(deploymentSettings.id, 'default'))
      .limit(1);
    const state = normalizeSetupNewState(settings?.setupNewState ?? {});
    const setupSession = normalizeSetupNewSetupSession(state.setupSession);
    if (!setupSession) return;
    const [setupSessionRecord] = await tx
      .select({ fastConversationId: sessions.fastConversationId })
      .from(sessions)
      .where(eq(sessions.id, setupSession.sessionId))
      .limit(1);
    if (setupSessionRecord?.fastConversationId !== session.id) return;
    const setupUpdates =
      input.capability === 'source_control' &&
      input.resolution === 'dismissed' &&
      setupSession.sourceControlSkippedAt === null
        ? { sourceControlSkippedAt: now.toISOString() }
        : input.capability === 'integrations' &&
            setupSession.integrationDiscoveryCompletedAt === null
          ? { integrationDiscoveryCompletedAt: now.toISOString() }
          : input.capability === 'starter_work' &&
              setupSession.starterTaskSelection === null
            ? {
                starterTaskSelection: {
                  requestId: input.offerId,
                  taskIds: selectedStarterIds,
                  selectedAt: now.toISOString(),
                },
              }
            : null;
    if (!setupUpdates) return;
    advancedInitialSetup = true;
    await tx
      .update(deploymentSettings)
      .set({
        setupNewState: {
          ...state,
          setupSession: { ...setupSession, ...setupUpdates },
        },
        updatedAt: now,
      })
      .where(eq(deploymentSettings.id, 'default'));
  });
  if (!responseCreated) return { success: true };

  void captureEvent(`capability_offer_${input.resolution}`, {
    userId: auth.userId,
    properties: {
      capability: input.capability,
      advanced_initial_setup: advancedInitialSetup,
    },
  });

  if (advancedInitialSetup) {
    const { reconcileSetupPlatformEvents } =
      await import('../setup/setup-session');
    await reconcileSetupPlatformEvents(auth);
  }

  const { resolveSetupSessionTurnContext } =
    await import('../setup/setup-session');
  const freshCapabilityContext = await resolveSetupSessionTurnContext(
    auth,
    session.id,
  );
  const responseTurnId = `capability-response:${input.offerId}`;
  scheduleWebFastAgentTurn({
    userId: auth.userId,
    delivery: {
      conversation: {
        surface: 'web',
        workspaceId: session.userId ?? auth.userId,
        conversationId: session.conversationId,
      },
      adapter: {
        createArtifact: buildFastAgentArtifactCreator(session.id),
        launchTask: createFastAgentWebTaskLauncher({ userId: auth.userId }),
        postReply: async () => {},
      },
    },
    question: `<capability_offer_response>${JSON.stringify({
      offerId: input.offerId,
      capability: input.capability,
      resolution: input.resolution,
    })}</capability_offer_response>`,
    turnSource: 'platform_event',
    platformEventKind: 'input_response',
    platformEventVisibility: 'required',
    currentMessageId: responseTurnId,
    durableSessionId: session.id,
    skipIfTurnCompleted: {
      conversationId: session.id,
      turnId: responseTurnId,
    },
    ...freshCapabilityContext,
  });
  return { success: true };
}

/**
 * Submit an authenticated structured response to a session's pending
 * `request_user_input` request. The response is persisted as a canonical
 * transcript event, duplicate or already-resolved submissions are rejected,
 * and the same Fast conversation resumes automatically with a hidden
 * normalized answer payload while the visible transcript keeps only the
 * structured response event.
 */
export async function submitFastSessionUserInputCommand(
  auth: UserAuthSuccess,
  input: {
    sessionId: string;
    requestId: string;
    answers: Record<string, { answers: string[] }>;
    resolution?: 'submitted' | 'cancelled';
  },
  options: {
    adapterExtensions?: Partial<FastAgentTurnAdapter>;
    setupSnapshot?: string;
    setupSession?: boolean;
    setupContext?: FastAgentSetupTurnContext;
    persistSetupPresetResponse?: (input: {
      fastConversationId: string;
      request: {
        eventId: string;
        turnId: string;
        payload: AcpRequestUserInputPayload;
      };
      answers: Record<string, { answers: string[] }>;
    }) => Promise<unknown>;
  } = {},
): Promise<{ success: true }> {
  const session = await findAccessibleFastSession(auth, input.sessionId);
  if (!session) {
    throw new Error('Session not found');
  }
  const {
    reconcileSetupPlatformEvents,
    resolveSetupSessionTurnContext,
    submitSetupSessionUserInputCommand,
  } = await import('../setup/setup-session');
  // Check setup ownership before persisting input; rebuild its snapshot after the write.
  const setupContext = await resolveSetupSessionTurnContext(auth, session.id);

  const [request] = await db
    .select({
      eventId: fastAgentMessages.eventId,
      turnId: fastAgentMessages.turnId,
      payload: fastAgentMessages.payload,
    })
    .from(fastAgentMessages)
    .where(
      and(
        eq(fastAgentMessages.conversationId, session.id),
        sql`${fastAgentMessages.eventType} = ${ACP_ENVELOPE_EVENT_TYPES.RequestUserInput}`,
        sql`(${fastAgentMessages.payload}->>'requestId') = ${input.requestId}`,
      ),
    )
    .orderBy(sql`${fastAgentMessages.ts} desc`)
    .limit(1);

  if (!request) {
    throw new Error('This input request does not exist in the session.');
  }

  const [existingResponse] = await db
    .select({
      eventId: fastAgentMessages.eventId,
      payload: fastAgentMessages.payload,
    })
    .from(fastAgentMessages)
    .where(
      and(
        eq(fastAgentMessages.conversationId, session.id),
        sql`${fastAgentMessages.eventType} = ${ACP_ENVELOPE_EVENT_TYPES.RequestUserInputResponse}`,
        sql`(${fastAgentMessages.payload}->>'requestId') = ${input.requestId}`,
      ),
    )
    .limit(1);
  const requestPayload = parseAcpRequestUserInputPayload(request.payload);
  if (!requestPayload) {
    throw new Error('This input request is no longer valid.');
  }
  const parsedAnswers = parseAcpRequestUserInputAnswers(input.answers) ?? {};
  const submitted = normalizeAcpRequestUserInputAnswers(
    requestPayload.questions,
    parsedAnswers,
  );
  const resolution = input.resolution ?? 'submitted';
  // Starter work is optional: an explicitly empty submitted response means the
  // administrator will begin the conversation in their own words.
  const skippedOptionalStarterTasks =
    requestPayload.preset === 'setup_starter_tasks' &&
    resolution === 'submitted' &&
    Object.keys(submitted).length === 0;
  if (requestPayload.preset && resolution === 'cancelled') {
    throw new Error('This required setup choice cannot be cancelled.');
  }
  const validationError = getAcpRequestUserInputValidationError(
    requestPayload.questions,
    submitted,
    resolution,
  );
  if (validationError && !skippedOptionalStarterTasks) {
    throw new Error(validationError);
  }
  if (requestPayload.preset && existingResponse) {
    if (setupContext) await reconcileSetupPlatformEvents(auth);
    return { success: true };
  }
  const savedResponse = existingResponse
    ? parseAcpRequestUserInputResponsePayload(existingResponse.payload)
    : null;
  if (existingResponse && !savedResponse) {
    throw new Error('This input response is no longer valid.');
  }
  let responseAnswers = savedResponse?.answers ?? submitted;
  let responseResolution = savedResponse?.resolution ?? resolution;

  const scheduleResponseTurn = async (
    answers: AcpRequestUserInputAnswers,
    responseResolution: 'submitted' | 'cancelled',
  ) => {
    const freshSetupContext = setupContext
      ? await resolveSetupSessionTurnContext(auth, session.id)
      : null;
    const skippedDiscovery =
      freshSetupContext &&
      requestPayload.questions.some((question) =>
        isSetupIntegrationDiscoveryQuestionId(question.id),
      );
    if (responseResolution === 'cancelled' && !skippedDiscovery) return;
    const responseTurnId = `input-response:${input.requestId}`;
    const conversation =
      session.surface === 'automation'
        ? {
            surface: 'automation' as const,
            workspaceId: session.workspaceId,
            conversationId: session.conversationId,
          }
        : {
            surface: 'web' as const,
            workspaceId: session.userId ?? auth.userId,
            conversationId: session.conversationId,
          };
    scheduleWebFastAgentTurn({
      userId: auth.userId,
      delivery: {
        conversation,
        adapter: {
          createArtifact: buildFastAgentArtifactCreator(session.id),
          launchTask: createFastAgentWebTaskLauncher({
            userId: auth.userId,
          }),
          postReply: async () => {},
        },
      },
      question: `<structured_input_response>${JSON.stringify({
        requestId: input.requestId,
        answers,
        ...(responseResolution === 'cancelled'
          ? { resolution: responseResolution }
          : {}),
      })}</structured_input_response>`,
      turnSource: 'platform_event',
      platformEventKind: 'input_response',
      platformEventVisibility: 'required',
      currentMessageId: responseTurnId,
      durableSessionId: session.id,
      skipIfTurnCompleted: {
        conversationId: session.id,
        turnId: responseTurnId,
      },
      ...(options.adapterExtensions
        ? { adapterExtensions: options.adapterExtensions }
        : {}),
      ...(options.setupSnapshot
        ? { setupSnapshot: options.setupSnapshot }
        : {}),
      ...(options.setupContext ? { setupContext: options.setupContext } : {}),
      setupSession: options.setupSession ?? false,
      ...freshSetupContext,
    });
  };

  const responseEventId = `${request.eventId}:response`;
  if (requestPayload.preset) {
    if (setupContext && !options.persistSetupPresetResponse) {
      return submitSetupSessionUserInputCommand(auth, input);
    }
    if (!options.persistSetupPresetResponse || resolution !== 'submitted') {
      throw new Error('This trusted setup response cannot be handled here.');
    }
    await options.persistSetupPresetResponse({
      fastConversationId: session.id,
      request: {
        eventId: request.eventId,
        turnId: request.turnId,
        payload: requestPayload,
      },
      answers: submitted,
    });
    return { success: true };
  }
  if (!existingResponse) {
    const responseClaim = await upsertFastAgentMessage({
      sessionId: session.id,
      insertOnly: true,
      message: {
        eventId: responseEventId,
        turnId: request.turnId,
        turnSeq: 2_000_000_000,
        ts: Date.now(),
        eventType: ACP_ENVELOPE_EVENT_TYPES.RequestUserInputResponse,
        role: 'user',
        contentBlocks: [
          {
            type: 'text' as const,
            text: formatRequestUserInputResponseText(requestPayload, {
              answers: responseAnswers,
              resolution: responseResolution,
            }),
          },
        ],
        metadata: {
          visibleInTranscript: true,
          userId: auth.userId,
          ...(auth.name ? { userName: auth.name } : {}),
          ...(auth.primaryEmail ? { userEmail: auth.primaryEmail } : {}),
          ...(auth.resource?.imageUrl
            ? { userImageUrl: auth.resource.imageUrl }
            : {}),
        },
        payload: {
          requestId: input.requestId,
          sessionId: session.id,
          turnId: request.turnId,
          callId: input.requestId,
          answers: responseAnswers,
          resolution: responseResolution,
        },
        source: 'web',
      },
    });
    if (responseClaim?.inserted === false) {
      const [winningResponse] = await db
        .select({ payload: fastAgentMessages.payload })
        .from(fastAgentMessages)
        .where(
          and(
            eq(fastAgentMessages.conversationId, session.id),
            eq(fastAgentMessages.eventId, responseEventId),
          ),
        )
        .limit(1);
      const winningPayload = parseAcpRequestUserInputResponsePayload(
        winningResponse?.payload ?? null,
      );
      if (!winningPayload) {
        throw new Error('This input response is no longer valid.');
      }
      responseAnswers = winningPayload.answers;
      responseResolution = winningPayload.resolution;
    }
  }
  // A retry may be the first process that survives long enough to register
  // `after()`. Re-admit the deterministic turn on every accepted submission;
  // the durable event key and terminal-output check collapse contenders.
  await scheduleResponseTurn(responseAnswers, responseResolution);

  return { success: true };
}
