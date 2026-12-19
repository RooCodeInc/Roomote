import { createHash } from 'node:crypto';
import { basename } from 'node:path';

import {
  acquireFastAgentTurnLock,
  answerFastAgentQuestion,
  buildFastAgentSetupAdapter,
  createFastAgentTaskLauncher,
  createFastAgentWebTaskLauncher,
  fastAgentConversationRepository,
  isFastAgentVoiceCallActive,
  resolveApiBaseUrl,
  type FastAgentConversationRecord,
  type FastAgentTurnLockHandle,
  type FastAgentReplyHandle,
  type FastAgentTurnAdapter,
  type LaunchFastAgentTask,
  type TaskCommunicationTriageHint,
} from '@roomote/cloud-agents/server';
import { buildCommunicationTaskThreadName } from '@roomote/communication/task-thread-title';
import {
  asc,
  assertFastConversationAcceptsWebhook,
  WEBHOOK_SESSION_STOPPED_ERROR,
  and,
  db,
  customAutomations,
  eq,
  fastAgentProviderMessages,
  getAutomationResultByDedupeKey,
  getCustomAutomationById,
  listRecentCustomAutomationResults,
  recordCustomAutomationResult,
  getSessionForFastConversation,
  getSessionWakeupById,
  inArray,
  isNull,
  slackInstallations,
  taskArtifacts,
  taskPullRequests,
  taskRuns,
  users,
} from '@roomote/db/server';
import { Env, getArtifactSigningKey } from '@roomote/env';
import {
  acquireSlackFastRootBindingLock,
  buildSlackPrReviewActionBlocks,
  createFastAgentSlackLiveTaskLauncher,
  createFastAgentSlackSessionActivity,
  postSlackThreadMessageWithFooterText,
  resolveSlackReactionNames,
  SlackNotifier,
} from '@roomote/slack';
import {
  buildAutomationResultLinkButtonRows,
  buildFastSessionUrl,
  buildFastSessionReplyFooterText,
  deliverManagedThreadReplyFooter,
  postTextThreadReplyWithFooter,
  getDiscordFooterlessFinalChunk,
  resolveFastSessionReplyFooterContext,
  type FastSessionReplyFooterContext,
} from '@roomote/communication';
import {
  resolveFastAgentLaunchWorkspace,
  buildFastAgentChildTaskMetadata,
  buildDataVisualizationBlocks,
  buildPrReviewActionCallbackData,
  PR_REVIEW_ACTION_LABELS,
  TaskPayloadKind,
  exitedRunStatuses,
  type FastAgentConversation,
  type DataVisualizationInput,
  type FastAgentHumanFollowUpEvent,
  type FastAgentScheduledWakeupEvent,
  type FastAgentSourceControlReplyTarget,
  type FastAgentParent,
  type ModelFallbackNotice,
  type PullRequestStatus,
  RunStatus,
  type TaskRunErrorCode,
  type SourceControlProvider,
  type StandardTask,
  type AutomationTarget,
  isFastAgentSourceControlConversation,
  isFastAgentCommunicationConversation,
  stripLeadingIntegrationSavedBlock,
} from '@roomote/types';

import { resolveUserMcpServerConfigs } from '../routers/mcp-connections';
import { notifyFastWebSessionAttention } from './session-attention-notification';
import {
  gateDelegatedTaskCommunication,
  isTaskCommunicationTriageEnabled,
  listUnsharedTaskUpdates,
  markTaskCloseoutRelayed,
  wasTaskCloseoutRelayed,
  type TaskActivityDigestItem,
} from './task-communication-triage';
import { buildDeterministicMessageId } from './deterministic-message-id';
import {
  buildLinearFastReplyMessageId,
  createFastAgentLinearTaskLauncher,
  resolveLinearFastSessionClient,
} from './linear-fast-session';
import {
  buildSourceControlFastAdapter,
  buildSourceControlFastConversation,
  buildSourceControlFastDelivery,
  buildSourceControlReplyQuote,
  type SourceControlFastDiscussion,
} from './source-control-fast-delivery';
import {
  buildCustomAutomationSettingsUrl,
  buildCustomAutomationSlackMessage,
} from './manager-slack';
import { resolveCustomAutomationResultVisibility } from './automation-result-visibility';
import { enqueueAutomationResultPreparation } from './automation-result-preparation';
import { evaluateCustomAutomationLaunchGate } from '../automations/custom-automation-launch-gate';
import {
  appendFastAutomationSuggestionInstruction,
  postFastAutomationSuggestionsToDiscord,
  postFastAutomationSuggestionsToSlack,
  postFastAutomationSuggestionsToTeams,
  postFastAutomationSuggestionsToTelegram,
} from './fast-automation-suggestions';
import { requireFastSuggestionOriginSessionId } from './fast-suggestion-origin';

import {
  buildSignedArtifactRawUrl,
  currentEpochSeconds,
} from './artifacts/raw-url';
import {
  resolveFastAgentSessionImages,
  type FastAgentReplyImage,
} from './fast-agent-session-images';
import { deliverFastAgentSessionVideos } from './fast-agent-session-videos';
import { buildFastAgentArtifactCreator } from './artifacts/fast-agent-artifact-creator';
import { createDiscordCommunicationProviderFromRuntimeCredentials } from './discord-communication';
import { createTeamsCommunicationProviderFromRuntimeCredentials } from './teams-communication';
import { createAgentMailCommunicationProviderFromRuntimeCredentials } from './agentmail-communication';
import { AgentMailRecipientUnavailableError } from './agentmail/outbound';
import { createTelegramCommunicationProviderFromRuntimeCredentials } from './telegram-communication';
import {
  settleTelegramLiveTaskStreamForRun,
  startTelegramLiveTaskStream,
  type TelegramLiveTaskStreamProvider,
} from './telegram-live-task-stream';
import { createFastAgentTypingActivity } from './fast-agent-typing-activity';
import {
  createFastAgentTelegramActivity,
  runWithFastAgentTelegramActivityReassertion,
} from './fast-agent-telegram-activity';
import { findTeamsConversationRoute } from '../automations/destination';
import {
  isFastAgentManagedTelegramTopic,
  recordFastAgentConversationMessageBestEffort,
} from './fast-agent-provider-message';
import { addFastAgentTelegramTopicTitleSync } from './fast-agent-telegram-title-sync';
import {
  createDiscordFastReplyReplacer,
  createSlackFastReplyReplacer,
  createTeamsFastReplyReplacer,
  createTelegramFastReplyReplacer,
} from './fast-agent-reply-replacement';
import { buildFastAgentSlackReplyBodyBlocks } from './fast-agent-slack-reply-blocks';
import {
  buildMarkdownReplyQuote,
  buildSlackReplyQuote,
  createPendingFastAgentReplyQuote,
} from './fast-agent-reply-quote';
import {
  attachPendingPrReviewActionMessageWithRetirement,
  retirePrReviewActionMessagesBestEffort,
  setPendingPrReviewAction,
} from './task-runs/pr-review-action';

const EXITED_RUN_STATUSES = new Set<RunStatus>(exitedRunStatuses);

function requireFastAgentActorUserId(
  session: FastAgentConversationRecord,
  actorUserId?: string,
): string {
  const userId = actorUserId ?? session.userId;
  if (!userId) {
    throw new FastAgentParentEventDeliveryError(
      'Automation-owned sessions require a human actor for this turn.',
      { replyPosted: false, permanent: true },
    );
  }
  return userId;
}

/** Deterministic uuid-shaped Slack client_msg_id so a retried delivery of the
 * same event posts with the same idempotency key instead of duplicating. */
export function buildSlackClientMessageId(seed: string): string {
  return buildDeterministicMessageId(seed);
}

export class FastAgentParentEventDeliveryError extends Error {
  /** True once the orchestrator's reply reached the chat; callers must not
   * release their delivery claim in that case or a retry double-posts. */
  readonly replyPosted: boolean;
  /** True when no retry can ever succeed (parent session or surface
   * installation is gone); callers should stop retrying. */
  readonly permanent: boolean;

  constructor(
    message: string,
    options: { cause?: unknown; replyPosted: boolean; permanent?: boolean },
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : {});
    this.name = 'FastAgentParentEventDeliveryError';
    this.replyPosted = options.replyPosted;
    this.permanent = options.permanent ?? false;
  }
}

export type FastAgentPullRequestContext = {
  provider: SourceControlProvider;
  host: string | null;
  repository: string | null;
  number: number | null;
  title: string | null;
  url: string;
  targetBranch?: string | null;
  status: PullRequestStatus | null;
};

export type FastAgentParentEvent =
  | FastAgentHumanFollowUpEvent
  | FastAgentScheduledWakeupEvent
  | {
      type: 'automation_triggered';
      /** Opt-in external-event lifecycle fence; never a human follow-up. */
      correlatedWebhook?: true;
      eventId: string;
      automationId: string;
      automationName: string;
      launchClaimedAt?: string;
      /** Original trigger time used to keep run recency monotonic at settlement. */
      occurrenceAt?: string;
      prompt: string;
      trigger: 'schedule' | 'manual' | 'webhook';
      /** Saved criteria are immutable for this occurrence. */
      launchCriteria?: string | null;
      runWhen?: import('@roomote/types').CustomAutomationRunWhen | null;
      targetKind?: AutomationTarget['targetKind'];
      /** Environment the automation was configured for; `all` for every repository. */
      preferredEnvironmentId?: string;
      rootMessageId?: string;
    }
  | {
      type: 'child_message';
      taskId: string;
      runId: number;
      /** Trusted latest actor copied from task_runs when the report is queued. */
      actingUserId?: string;
      messageId: string;
      admittedAtMs?: number;
      purpose: 'ack' | 'progress' | 'closeout' | 'clarification';
      message: string;
      imageArtifactIds?: string[];
      charts?: DataVisualizationInput[];
    }
  | {
      /** Condensed delegated-task activity; only produced while the
       * `sessionTaskCommunicationTriage` experiment is on. */
      type: 'task_activity';
      taskId: string;
      runId: number;
      actingUserId?: string;
      /** Latest `task_messages.ts` covered; the next digest starts after it. */
      throughTs: number;
      items: TaskActivityDigestItem[];
    }
  | {
      type: 'artifact_published';
      taskId: string;
      runId: number;
      artifact: {
        id: string;
        path: string;
        version: number;
        contentType: string;
        viewUrl: string;
      };
    }
  | {
      type: 'task_settled';
      taskId: string;
      runId: number;
      /** Trusted latest actor copied from task_runs at settle time. */
      actingUserId?: string;
      customAutomationId?: string;
      /** Task updates triage kept from the user, attached at delivery. */
      unsharedTaskUpdates?: string[];
      title?: string;
      status: string;
      error?: string;
      errorCode?: TaskRunErrorCode;
      taskUrl: string;
      pullRequests: FastAgentPullRequestContext[];
    }
  | {
      type: 'task_turn_provider_error';
      taskId: string;
      runId: number;
      messageTs: number;
      error: string;
      taskUrl: string;
    }
  | {
      type: 'task_model_fallback';
      taskId: string;
      runId: number;
      messageTs: number;
      fallback: ModelFallbackNotice;
      taskUrl: string;
    }
  | {
      type: 'pull_request_opened';
      taskId: string;
      runId: number;
      taskUrl: string;
      untrustedTaskGeneratedContext?: string;
      pullRequest: FastAgentPullRequestContext;
    }
  | {
      type: 'pull_request_feedback';
      feedbackId: string;
      taskId: string;
      runId: number;
      taskUrl: string;
      pullRequest: FastAgentPullRequestContext;
      summary: string;
      suggestedActionQuestion?: string;
      suggestedActionPrompt?: string;
      reviewActionDeliveryId?: string;
      reviewResult?: {
        reviewKind: 'initial' | 'sync' | null;
        outcome: string | null;
        findingCount: number | null;
        approvalStatus: 'approved' | 'skipped' | null;
        headSha: string | null;
      };
    }
  | {
      type: 'pull_request_status_changed';
      taskId: string;
      runId: number;
      taskUrl: string;
      pullRequest: FastAgentPullRequestContext;
      status: 'merged' | 'closed';
      actorLogin: string;
    }
  | {
      type: 'pull_request_conflict_detected';
      taskId: string;
      runId: number;
      taskUrl: string;
      pullRequest: FastAgentPullRequestContext;
      conflictDetectedAt: string;
      message: string;
    };

export async function listFastAgentPullRequestContexts(
  taskId: string,
): Promise<FastAgentPullRequestContext[]> {
  const rows = await db.query.taskPullRequests.findMany({
    where: eq(taskPullRequests.taskId, taskId),
    columns: {
      sourceControlProvider: true,
      host: true,
      repository: true,
      prNumber: true,
      prTitle: true,
      prUrl: true,
      status: true,
    },
    orderBy: [
      asc(taskPullRequests.detectedAt),
      asc(taskPullRequests.createdAt),
    ],
  });

  return rows.map((row) => ({
    provider: row.sourceControlProvider,
    host: row.host,
    repository: row.repository,
    number: row.prNumber,
    title: row.prTitle,
    url: row.prUrl,
    status: row.status,
  }));
}

async function buildSelectedImages(params: {
  artifactIds: string[];
  event: FastAgentParentEvent;
  sessionId: string;
}): Promise<FastAgentReplyImage[]> {
  const artifactIds = [...new Set(params.artifactIds)];
  if (artifactIds.length === 0) {
    return [];
  }

  if (params.event.type === 'human_follow_up') {
    return resolveFastAgentSessionImages({
      artifactIds,
      sessionId: params.sessionId,
    });
  }

  const eventIds = new Set(
    params.event.type === 'artifact_published'
      ? [params.event.artifact.id]
      : params.event.type === 'child_message'
        ? (params.event.imageArtifactIds ?? [])
        : [],
  );
  if (eventIds.size === 0) {
    return [];
  }
  const artifacts = await db.query.taskArtifacts.findMany({
    where: inArray(taskArtifacts.id, artifactIds),
    columns: {
      id: true,
      taskId: true,
      runId: true,
      path: true,
      contentType: true,
      uploaded: true,
    },
  });
  const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact]));
  const ts = currentEpochSeconds();

  return artifactIds.map((id) => {
    const artifact = byId.get(id);
    const belongsToCurrentEvent =
      artifact &&
      eventIds.has(id) &&
      'taskId' in params.event &&
      artifact.taskId === params.event.taskId &&
      artifact.runId === params.event.runId;
    if (
      !artifact ||
      !artifact.uploaded ||
      !belongsToCurrentEvent ||
      !artifact.contentType.startsWith('image/')
    ) {
      throw new Error(`Invalid Fast parent image artifact: ${id}`);
    }

    return {
      url: buildSignedArtifactRawUrl({
        artifactId: artifact.id,
        ts,
        apiBaseUrl: Env.R_APP_URL,
        signingKey: getArtifactSigningKey(),
      }),
      altText: basename(artifact.path) || 'Task artifact',
      contentType: artifact.contentType,
    };
  });
}

export function buildEventClientMessageSeed(
  event: FastAgentParentEvent,
): string {
  switch (event.type) {
    case 'human_follow_up':
      return `fast-parent-human-follow-up:${event.eventId}`;
    case 'automation_triggered':
      return `fast-parent-automation:${event.eventId}`;
    case 'scheduled_wakeup':
      return `fast-parent-wakeup:${event.eventId}`;
    case 'child_message':
      return `fast-parent-child-message:${event.messageId}`;
    case 'task_activity':
      return `fast-parent-task-activity:${event.runId}:${event.throughTs}`;
    case 'artifact_published':
      return `fast-parent-artifact:${event.artifact.id}:v${event.artifact.version}`;
    case 'pull_request_opened':
      return `fast-parent-pr-opened:${event.taskId}:${event.pullRequest.url}`;
    case 'pull_request_feedback':
      return `fast-parent-pr-feedback:${event.feedbackId}`;
    case 'pull_request_status_changed':
      return `fast-parent-pr-status:${event.taskId}:${event.pullRequest.url}:${event.status}`;
    case 'pull_request_conflict_detected':
      return `fast-parent-pr-conflict:${event.taskId}:${event.pullRequest.url}:${event.conflictDetectedAt}`;
    case 'task_settled':
      return `fast-parent-settle:${event.runId}`;
    case 'task_turn_provider_error':
      return `fast-parent-task-turn-provider-error:${event.runId}:${event.messageTs}`;
    case 'task_model_fallback':
      return `fast-parent-task-model-fallback:${event.runId}:${event.messageTs}`;
  }
}

/**
 * Events whose closeout is a custom automation's report: the run's own turn,
 * and the settle of a task that turn delegated. Both may carry launchable
 * suggestions.
 */
function isFastAutomationReportEvent(
  event: FastAgentParentEvent,
): event is Extract<
  FastAgentParentEvent,
  { type: 'automation_triggered' | 'task_settled' }
> {
  return (
    event.type === 'automation_triggered' ||
    (event.type === 'task_settled' && Boolean(event.customAutomationId))
  );
}

function buildTelegramAutomationMessage(params: {
  automationName: string;
  message: string;
}): string {
  const automationName = params.automationName
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  return `<h3>${automationName}</h3>\n\n${params.message}`;
}

/** Groups a report's suggestion cards; unique per run occurrence. */
function buildFastAutomationSuggestionEventId(
  event: Extract<
    FastAgentParentEvent,
    { type: 'automation_triggered' | 'task_settled' }
  >,
): string {
  return event.type === 'automation_triggered'
    ? event.eventId
    : `${event.customAutomationId}:task:${event.taskId}`;
}

function buildPrReviewActionNonce(event: FastAgentParentEvent): string {
  return buildSlackClientMessageId(
    `${buildEventClientMessageSeed(event)}:pr-review-action`,
  );
}

type FastAgentParentTurn = {
  userId: string;
  conversation: FastAgentConversation;
  canonicalConversation?: FastAgentConversation;
  adapter: FastAgentTurnAdapter;
};

type FastAgentParentTurnParams = {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
  actorUserId?: string;
  onReplyPosted: () => void;
  footerContext: FastSessionReplyFooterContext;
  deliveryConversation?: FastAgentConversation;
  pendingReplyQuote?: ReturnType<typeof createPendingFastAgentReplyQuote>;
};

type CommunicationParentSurface =
  | 'slack'
  | 'discord'
  | 'teams'
  | 'agentmail'
  | 'telegram';

async function loadFastAgentCommunicationParent<
  Surface extends CommunicationParentSurface,
>(
  params: FastAgentParentTurnParams,
  surface: Surface,
  notFoundMessage: string,
): Promise<{
  session: FastAgentConversationRecord;
  conversation: Extract<FastAgentConversation, { surface: Surface }>;
  actorUserId: string;
}> {
  const fallbackConversation =
    params.deliveryConversation ?? params.parent.conversation;
  if (fallbackConversation.surface !== surface) {
    throw new Error(`Expected a ${surface} Fast parent conversation.`);
  }

  const session = await fastAgentConversationRepository.findById({
    id: params.parent.sessionId,
    ...(params.deliveryConversation ? {} : { fallbackConversation }),
  });
  if (!session) {
    throw new FastAgentParentEventDeliveryError(notFoundMessage, {
      replyPosted: false,
      permanent: true,
    });
  }

  const conversation = params.deliveryConversation ?? session.conversation;
  if (conversation.surface !== surface) {
    throw new FastAgentParentEventDeliveryError(
      `Fast parent session is not a ${surface} conversation.`,
      { replyPosted: false, permanent: true },
    );
  }

  return {
    session,
    conversation: conversation as Extract<
      FastAgentConversation,
      { surface: Surface }
    >,
    actorUserId: requireFastAgentActorUserId(session, params.actorUserId),
  };
}

/** The custom automation a Fast conversation is running for, when known. */
type FastAutomationLaunchContext = {
  automationId: string;
  automationName: string;
  trigger: 'schedule' | 'manual' | 'webhook';
};

const AUTOMATION_OCCURRENCE_ID_PATTERN =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/iu;

/**
 * Custom automation conversations on Slack, Teams, Telegram, and Discord DMs
 * are keyed by the run occurrence, `<automationId>:<claimedAt>`. A Discord
 * channel run is keyed by its thread instead, so only the event can name
 * the automation there.
 */
function parseCustomAutomationIdFromConversationId(
  conversationId: string,
): string | undefined {
  return AUTOMATION_OCCURRENCE_ID_PATTERN.exec(conversationId)?.[1];
}

async function resolveFastAutomationLaunchContext(params: {
  event: FastAgentParentEvent;
  conversation: FastAgentConversation;
}): Promise<FastAutomationLaunchContext | null> {
  if (params.event.type === 'automation_triggered') {
    return {
      automationId: params.event.automationId,
      automationName: params.event.automationName,
      trigger: params.event.trigger,
    };
  }
  const automationId =
    (params.event.type === 'task_settled'
      ? params.event.customAutomationId
      : undefined) ??
    parseCustomAutomationIdFromConversationId(
      params.conversation.conversationId,
    );
  if (!automationId) {
    return null;
  }
  const automation = await getCustomAutomationById(automationId);
  return {
    automationId,
    automationName: automation?.name ?? 'Custom automation',
    trigger: 'schedule',
  };
}

async function findFastAutomationRootMessage(input: {
  sessionId: string;
  conversation: FastAgentConversation;
}): Promise<{ messageId: string; threadId: string | null } | null> {
  if (!isFastAgentCommunicationConversation(input.conversation)) return null;
  const row = await db.query.fastAgentProviderMessages.findFirst({
    where: and(
      eq(fastAgentProviderMessages.conversationId, input.sessionId),
      eq(fastAgentProviderMessages.provider, input.conversation.surface),
      eq(fastAgentProviderMessages.workspaceId, input.conversation.workspaceId),
      eq(
        fastAgentProviderMessages.channelId,
        input.conversation.replyTarget.channelId,
      ),
    ),
    columns: { messageId: true, threadId: true },
    orderBy: [asc(fastAgentProviderMessages.createdAt)],
  });
  return row ?? null;
}

/** Create the provider root only after a criteria-bearing run continues. */
async function prepareFastAutomationDestinationRoot(params: {
  event: Extract<FastAgentParentEvent, { type: 'automation_triggered' }>;
  sessionId: string;
  userId: string;
  conversation: FastAgentConversation;
}): Promise<FastAgentConversation> {
  const { event, conversation, sessionId, userId } = params;
  if (
    conversation.surface !== 'discord' &&
    conversation.surface !== 'teams' &&
    conversation.surface !== 'telegram'
  ) {
    return conversation;
  }

  const existing = await findFastAutomationRootMessage({
    sessionId,
    conversation,
  });
  if (existing) {
    event.rootMessageId = existing.messageId;
    const threadId =
      existing.threadId ?? conversation.replyTarget.threadId ?? undefined;
    if (threadId === conversation.replyTarget.threadId) return conversation;
    const updated = {
      ...conversation,
      replyTarget: {
        ...conversation.replyTarget,
        ...(threadId ? { threadId } : {}),
      },
    } as FastAgentConversation;
    const stored = await fastAgentConversationRepository.getOrCreate({
      userId,
      conversation: updated,
    });
    Object.assign(conversation, stored.conversation);
    return conversation;
  }

  if (conversation.surface === 'discord') {
    const provider =
      await createDiscordCommunicationProviderFromRuntimeCredentials();
    if (!provider) throw new Error('Discord is not connected.');
    if (params.event.targetKind === 'discord_user') {
      const posted = await provider.postMessage({
        channelId: conversation.replyTarget.channelId,
        text: `${event.automationName} is running.`,
        textFormat: 'markdown',
        idempotencyKey: `fast-automation-root:${event.eventId}`,
      });
      event.rootMessageId = posted.messageId;
      await recordFastAgentConversationMessageBestEffort({
        sessionId,
        conversation,
        messageId: posted.messageId,
      });
      return conversation;
    }

    const thread = await provider.createTaskThread({
      channelId: conversation.replyTarget.channelId,
      name: event.automationName,
      initialText: `${event.automationName} is running.`,
    });
    if (!thread.messageId) {
      throw new Error('Discord did not return an automation root message id.');
    }
    event.rootMessageId = thread.messageId;
    const updated = {
      ...conversation,
      replyTarget: {
        ...conversation.replyTarget,
        threadId: thread.channelId,
      },
    } as FastAgentConversation;
    await recordFastAgentConversationMessageBestEffort({
      sessionId,
      conversation: updated,
      messageId: thread.messageId,
    });
    const stored = await fastAgentConversationRepository.getOrCreate({
      userId,
      conversation: updated,
    });
    Object.assign(conversation, stored.conversation);
    return conversation;
  }

  if (conversation.surface === 'teams') {
    const serviceUrl = conversation.replyTarget.serviceUrl;
    if (!serviceUrl) throw new Error('Teams destination is unavailable.');
    const provider =
      await createTeamsCommunicationProviderFromRuntimeCredentials();
    if (!provider) throw new Error('Teams is not connected.');
    const posted = await provider.postMessage({
      channelId: conversation.replyTarget.channelId,
      serviceUrl,
      text: `${event.automationName} is running.`,
      textFormat: 'markdown',
      idempotencyKey: `fast-automation-root:${event.eventId}`,
    });
    event.rootMessageId = posted.messageId;
    const updated = {
      ...conversation,
      replyTarget: {
        ...conversation.replyTarget,
        ...(params.event.targetKind === 'teams_channel'
          ? { threadId: posted.messageId }
          : {}),
      },
    } as FastAgentConversation;
    await recordFastAgentConversationMessageBestEffort({
      sessionId,
      conversation: updated,
      messageId: posted.messageId,
    });
    const stored = await fastAgentConversationRepository.getOrCreate({
      userId,
      conversation: updated,
    });
    Object.assign(conversation, stored.conversation);
    return conversation;
  }

  if (params.event.targetKind !== 'telegram_user') return conversation;
  const provider =
    await createTelegramCommunicationProviderFromRuntimeCredentials();
  if (!provider) throw new Error('Telegram is not connected.');
  const topic = await provider.createForumTopic({
    channelId: conversation.replyTarget.channelId,
    name: buildCommunicationTaskThreadName(event.automationName),
  });
  event.rootMessageId = topic.messageThreadId;
  const updated = {
    ...conversation,
    replyTarget: {
      ...conversation.replyTarget,
      threadId: topic.messageThreadId,
    },
  } as FastAgentConversation;
  await recordFastAgentConversationMessageBestEffort({
    sessionId,
    conversation: updated,
    messageId: topic.messageThreadId,
  });
  const stored = await fastAgentConversationRepository.getOrCreate({
    userId,
    conversation: updated,
  });
  Object.assign(conversation, stored.conversation);
  return conversation;
}

/**
 * Launch options that make a delegated task the automation's own work: it
 * is attributed to the automation (acting as the run's user), carries the
 * automation id so its settle is a report, and updates the automation's
 * last-launched task.
 */
function buildFastAutomationLaunchOptions(params: {
  userId: string;
  automation: FastAutomationLaunchContext;
}): Pick<
  Parameters<typeof createFastAgentTaskLauncher>[0],
  'initiator' | 'trigger' | 'afterKickoff' | 'onQueueFailure'
> & { payload: { customAutomationId: string } } {
  const { automationId } = params.automation;
  return {
    trigger: params.automation.trigger,
    initiator: {
      kind: 'automation',
      key: 'custom_automation',
      actor: {
        externalId: automationId,
        displayName: params.automation.automationName,
      },
      actingUserId: params.userId,
    },
    afterKickoff: async (taskRun) => {
      await db
        .update(customAutomations)
        .set({ lastLaunchedTaskId: taskRun.taskId })
        .where(eq(customAutomations.id, automationId));
    },
    onQueueFailure: async (taskRun) => {
      await db
        .update(customAutomations)
        .set({ lastLaunchedTaskId: null })
        .where(
          and(
            eq(customAutomations.id, automationId),
            eq(customAutomations.lastLaunchedTaskId, taskRun.taskId),
          ),
        );
    },
    payload: { customAutomationId: automationId },
  };
}

function createFastAgentAutomationTaskLauncher(params: {
  userId: string;
  conversation: FastAgentConversation;
  automationId: string;
  automationName: string;
  event: FastAgentParentEvent;
}): LaunchFastAgentTask {
  const { payload, ...launchOptions } = buildFastAutomationLaunchOptions({
    userId: params.userId,
    automation: {
      automationId: params.automationId,
      automationName: params.automationName,
      trigger:
        params.event.type === 'automation_triggered'
          ? params.event.trigger
          : 'schedule',
    },
  });
  return createFastAgentTaskLauncher({
    userId: params.userId,
    surface: 'system',
    taskUrlCampaign: 'fast-automation-delegation',
    ...launchOptions,
    buildTask: ({
      prompt,
      environmentId,
      model,
      reasoningEffort,
      parentSessionId,
    }) => ({
      type: TaskPayloadKind.StandardTask,
      payload: {
        ...resolveFastAgentLaunchWorkspace(environmentId),
        description: prompt,
        ...payload,
        ...buildFastAgentChildTaskMetadata({
          sessionId: parentSessionId,
          conversation: params.conversation,
        }),
        ...(model
          ? { harnessModelOverrides: { 'opencode-server': model } }
          : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
      },
    }),
  });
}

async function createAutomationFastAgentParentTurn(params: {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
  actorUserId?: string;
  onReplyPosted: () => void;
}): Promise<FastAgentParentTurn> {
  const fallbackConversation = params.parent.conversation;
  if (fallbackConversation.surface !== 'automation') {
    throw new Error('Expected an automation Fast parent conversation.');
  }

  const session = await fastAgentConversationRepository.findById({
    id: params.parent.sessionId,
    fallbackConversation,
  });
  if (!session || session.conversation.surface !== 'automation') {
    throw new FastAgentParentEventDeliveryError(
      'Fast automation parent session was not found.',
      { replyPosted: false, permanent: true },
    );
  }
  const actorUserId = requireFastAgentActorUserId(session, params.actorUserId);

  return {
    userId: actorUserId,
    conversation: session.conversation,
    adapter: {
      launchTask: createFastAgentAutomationTaskLauncher({
        userId: actorUserId,
        conversation: session.conversation,
        automationId: session.conversation.workspaceId,
        automationName:
          params.event.type === 'automation_triggered'
            ? params.event.automationName
            : 'Custom automation',
        event: params.event,
      }),
      postReply: async () => {
        params.onReplyPosted();
      },
    },
  };
}

async function createWebFastAgentParentTurn(params: {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
  actorUserId?: string;
  onReplyPosted: () => void;
}): Promise<FastAgentParentTurn> {
  const fallbackConversation = params.parent.conversation;
  if (fallbackConversation.surface !== 'web') {
    throw new Error('Expected a web Fast parent conversation.');
  }

  const session = await fastAgentConversationRepository.findById({
    id: params.parent.sessionId,
    fallbackConversation,
  });
  if (!session || session.conversation.surface !== 'web') {
    throw new FastAgentParentEventDeliveryError(
      'Fast web parent session was not found.',
      { replyPosted: false, permanent: true },
    );
  }
  const actorUserId = requireFastAgentActorUserId(session, params.actorUserId);

  return {
    userId: actorUserId,
    conversation: session.conversation,
    adapter: {
      launchTask: createFastAgentWebTaskLauncher({
        userId: actorUserId,
      }),
      // Web replies are read from the canonical transcript; posting is the
      // persistence the service already performs.
      postReply: async () => {
        params.onReplyPosted();
      },
      notifyUserAttention: ({
        kind,
        presentationKind,
        eventId,
        message,
        manual,
      }) =>
        notifyFastWebSessionAttention({
          fastConversationId: session.id,
          kind,
          presentationKind,
          eventId,
          message,
          manual,
        }).then(() => undefined),
    },
  };
}

async function createSlackFastAgentParentTurn(
  params: FastAgentParentTurnParams,
): Promise<FastAgentParentTurn> {
  const [parent, installation] = await Promise.all([
    loadFastAgentCommunicationParent(
      params,
      'slack',
      'Fast parent session or Slack installation was not found.',
    ),
    db.query.slackInstallations.findFirst({
      where: and(
        eq(slackInstallations.isActive, true),
        eq(
          slackInstallations.teamId,
          (params.deliveryConversation ?? params.parent.conversation)
            .workspaceId,
        ),
      ),
      columns: { botAccessToken: true, teamDomain: true },
    }),
  ]);

  if (!installation?.botAccessToken) {
    throw new FastAgentParentEventDeliveryError(
      'Fast parent session or Slack installation was not found.',
      { replyPosted: false, permanent: true },
    );
  }

  const { session, conversation, actorUserId } = parent;
  const slack = new SlackNotifier(installation.botAccessToken);
  const threadId = conversation.replyTarget.threadId;
  const pendingAutomationRoot = !threadId;
  const customAutomationId =
    params.event.type === 'automation_triggered'
      ? params.event.automationId
      : params.event.type === 'task_settled'
        ? params.event.customAutomationId
        : pendingAutomationRoot
          ? conversation.conversationId.split(':', 1)[0]
          : undefined;
  const customAutomation = customAutomationId
    ? await getCustomAutomationById(customAutomationId)
    : null;
  const automationName =
    params.event.type === 'automation_triggered'
      ? params.event.automationName
      : (customAutomation?.name ?? 'Custom automation');

  if (
    conversation.replyTarget.threadId &&
    params.event.type === 'pull_request_status_changed' &&
    params.event.status === 'merged'
  ) {
    const { completionEmoji } = await resolveSlackReactionNames();
    await slack.addReaction({
      channel: conversation.replyTarget.channelId,
      timestamp: conversation.replyTarget.threadId,
      name: completionEmoji,
    });
  }

  return {
    userId: actorUserId,
    conversation,
    adapter: {
      ...(pendingAutomationRoot
        ? {}
        : {
            activity: createFastAgentSlackSessionActivity({
              slack,
              workspaceId: conversation.workspaceId,
              channel: conversation.replyTarget.channelId,
              threadTs: threadId!,
              title: session.title,
              resolveTitle: async () =>
                (
                  await fastAgentConversationRepository.findById({
                    id: session.id,
                  })
                )?.title,
            }),
          }),
      launchTask: pendingAutomationRoot
        ? createFastAgentAutomationTaskLauncher({
            userId: actorUserId,
            conversation,
            automationId: customAutomationId ?? conversation.conversationId,
            automationName,
            event: params.event,
          })
        : createFastAgentSlackLiveTaskLauncher({
            slack,
            userId: actorUserId,
            teamId: conversation.workspaceId,
            ...(installation.teamDomain
              ? { teamDomain: installation.teamDomain }
              : {}),
            channelId: conversation.replyTarget.channelId,
            threadTs: threadId!,
            visibleInTranscript: false,
            // A bound automation thread keeps delegating as the automation,
            // so later launches settle as its reports too.
            ...(customAutomationId
              ? {
                  customAutomationId,
                  initiator: {
                    kind: 'automation',
                    key: 'custom_automation',
                    actor: {
                      externalId: customAutomationId,
                      displayName: automationName,
                    },
                    actingUserId: actorUserId,
                  },
                }
              : {}),
          }),
      // A resumed turn edits the retry notice its predecessor posted, so the
      // queue-side adapter needs the same in-place replacement as the
      // webhook handler.
      ...(pendingAutomationRoot
        ? {}
        : {
            replaceReply: createSlackFastReplyReplacer({
              slack,
              conversation,
              channelId: conversation.replyTarget.channelId,
              threadTs: threadId!,
              sessionId: session.id,
              footerContext: params.footerContext,
            }),
          }),
      postReply: async ({
        message,
        imageArtifactIds = [],
        videoArtifactIds = [],
        charts = [],
        suggestions = [],
        kickoff,
        purpose,
      }) => {
        const images = await buildSelectedImages({
          artifactIds: imageArtifactIds,
          event: params.event,
          sessionId: params.parent.sessionId,
        });
        const action =
          params.event.type === 'pull_request_feedback' &&
          params.event.suggestedActionQuestion &&
          params.event.suggestedActionPrompt &&
          params.event.pullRequest.repository &&
          params.event.pullRequest.number
            ? {
                nonce: buildPrReviewActionNonce(params.event),
                taskId: params.event.taskId,
                followUpPrompt: params.event.suggestedActionPrompt,
                repository: params.event.pullRequest.repository,
                prNumber: params.event.pullRequest.number,
                prUrl: params.event.pullRequest.url,
              }
            : null;

        const videoFallback =
          threadId && videoArtifactIds.length
            ? await deliverFastAgentSessionVideos({
                artifactIds: videoArtifactIds,
                sessionId: session.id,
                channelId: conversation.replyTarget.channelId,
                threadTs: threadId,
              })
            : '';
        message = [message, videoFallback].filter(Boolean).join('\n\n');
        const reportMessage =
          isFastAutomationReportEvent(params.event) && !kickoff
            ? appendFastAutomationSuggestionInstruction(
                message,
                'slack',
                suggestions.length > 0,
              )
            : message;
        const contentBlocks = buildFastAgentSlackReplyBodyBlocks({
          message: reportMessage,
          charts,
          images,
        });
        if (pendingAutomationRoot) {
          const shouldPostResult =
            !kickoff && (purpose === 'closeout' || purpose === 'clarification');
          if (!shouldPostResult || !customAutomationId) {
            return;
          }

          const releaseRootBindingLock = await acquireSlackFastRootBindingLock({
            teamId: conversation.workspaceId,
            channelId: conversation.replyTarget.channelId,
          });
          let messageTs: string | undefined;
          try {
            messageTs = await slack.postMessage({
              channel: conversation.replyTarget.channelId,
              ...buildCustomAutomationSlackMessage({
                automationId: customAutomationId,
                automationName,
                text: reportMessage,
                contentBlocks,
                sessionId: params.parent.sessionId,
                ...(params.event.type === 'task_settled'
                  ? { taskUrl: params.event.taskUrl }
                  : {}),
              }),
              unfurl_links: false,
              unfurl_media: false,
              client_msg_id: buildSlackClientMessageId(
                `fast-automation-root:${conversation.conversationId}`,
              ),
            });
            if (!messageTs) {
              throw new Error(
                'Slack did not create the Fast automation result.',
              );
            }
            // Text-only roots are already delivered; selected videos still need a retry on failure.
            if (!videoArtifactIds.length) params.onReplyPosted();
            // Video delivery authorizes against the persisted Session destination.
            await fastAgentConversationRepository.getOrCreate({
              userId: actorUserId,
              conversation: {
                ...conversation,
                replyTarget: {
                  ...conversation.replyTarget,
                  threadId: messageTs,
                },
              },
            });
            if (videoArtifactIds.length) {
              const fallback = await deliverFastAgentSessionVideos({
                artifactIds: videoArtifactIds,
                sessionId: session.id,
                channelId: conversation.replyTarget.channelId,
                threadTs: messageTs,
              });
              if (fallback) {
                const updated = await slack.updateMessage({
                  channel: conversation.replyTarget.channelId,
                  ts: messageTs,
                  message: buildCustomAutomationSlackMessage({
                    automationId: customAutomationId,
                    automationName,
                    text: `${reportMessage}\n\n${fallback}`,
                    contentBlocks: [
                      ...contentBlocks,
                      { type: 'markdown' as const, text: fallback },
                    ],
                    sessionId: params.parent.sessionId,
                    ...(params.event.type === 'task_settled'
                      ? { taskUrl: params.event.taskUrl }
                      : {}),
                  }),
                });
                if (!updated)
                  throw new Error('Slack did not accept the video fallback.');
              }
            }
            if (videoArtifactIds.length) params.onReplyPosted();
            await recordFastAgentConversationMessageBestEffort({
              sessionId: session.id,
              conversation: {
                ...conversation,
                replyTarget: {
                  ...conversation.replyTarget,
                  threadId: messageTs,
                },
              },
              messageId: messageTs,
            });
          } finally {
            await releaseRootBindingLock().catch(() => {});
          }
          if (
            isFastAutomationReportEvent(params.event) &&
            suggestions.length > 0
          ) {
            await postFastAutomationSuggestionsToSlack({
              originSessionId: await requireFastSuggestionOriginSessionId(
                session.id,
              ),
              slack,
              channelId: conversation.replyTarget.channelId,
              threadTs: messageTs,
              eventId: buildFastAutomationSuggestionEventId(params.event),
              createdByUserId: actorUserId,
              suggestions,
            });
          }
          return { messageId: messageTs };
        }

        if (
          !kickoff &&
          (params.event.type === 'automation_triggered' ||
            (params.event.type === 'task_settled' && customAutomationId))
        ) {
          const rootMessageId =
            params.event.type === 'automation_triggered'
              ? (params.event.rootMessageId ?? threadId!)
              : threadId!;
          const updated = await slack.updateMessage({
            channel: conversation.replyTarget.channelId,
            ts: rootMessageId,
            message: buildCustomAutomationSlackMessage({
              automationId: customAutomationId!,
              automationName,
              text: reportMessage,
              contentBlocks,
              sessionId: params.parent.sessionId,
              ...(params.event.type === 'task_settled'
                ? { taskUrl: params.event.taskUrl }
                : {}),
            }),
          });
          if (!updated) {
            throw new Error('Slack did not update the Fast automation root.');
          }
          if (
            isFastAutomationReportEvent(params.event) &&
            suggestions.length > 0
          ) {
            await postFastAutomationSuggestionsToSlack({
              originSessionId: await requireFastSuggestionOriginSessionId(
                session.id,
              ),
              slack,
              channelId: conversation.replyTarget.channelId,
              threadTs: rootMessageId,
              eventId: buildFastAutomationSuggestionEventId(params.event),
              createdByUserId: actorUserId,
              suggestions,
            });
          }
          await recordFastAgentConversationMessageBestEffort({
            sessionId: session.id,
            conversation,
            messageId: rootMessageId,
          });
          params.onReplyPosted();
          return;
        }

        if (action) {
          await setPendingPrReviewAction({
            nonce: action.nonce,
            provider: 'slack',
            slackTeamId: conversation.workspaceId,
            taskId: action.taskId,
            repository: action.repository,
            prNumber: action.prNumber,
            prUrl: action.prUrl,
            channelId: conversation.replyTarget.channelId,
            threadId: threadId ?? null,
            followUpPrompt: action.followUpPrompt,
          });
        }
        const quote = params.pendingReplyQuote?.peek(buildSlackReplyQuote);
        const messageTs = await postSlackThreadMessageWithFooterText({
          slack,
          channel: conversation.replyTarget.channelId,
          threadTs: threadId!,
          text: quote ? `${quote}\n${message}` : message,
          bodyBlocks: action
            ? [
                ...buildSlackPrReviewActionBlocks({
                  text: message,
                  nonce: action.nonce,
                }),
                ...buildDataVisualizationBlocks(charts),
              ]
            : buildFastAgentSlackReplyBodyBlocks({
                message,
                quote,
                charts,
                images,
              }),
          footerText: buildFastSessionReplyFooterText({
            provider: 'slack',
            sessionId: params.parent.sessionId,
            ...params.footerContext,
          }),
          clientMsgId: buildSlackClientMessageId(
            buildEventClientMessageSeed(params.event),
          ),
        });
        if (!messageTs) {
          throw new Error(
            'Slack did not return a Fast parent event timestamp.',
          );
        }
        params.pendingReplyQuote?.markDelivered();
        await recordFastAgentConversationMessageBestEffort({
          sessionId: session.id,
          conversation,
          messageId: messageTs,
        });
        if (action) {
          const { superseded } =
            await attachPendingPrReviewActionMessageWithRetirement(
              action.nonce,
              messageTs,
            );
          if (superseded.length > 0) {
            await retirePrReviewActionMessagesBestEffort(superseded);
          }
        }
        params.onReplyPosted();
        // The handle lets the turn edit this message later (a retry notice
        // becoming the answer), including from a run the queue resumes.
        return { messageId: messageTs };
      },
    },
  };
}

export function createFastAgentDiscordTaskLauncher(params: {
  provider: NonNullable<
    Awaited<
      ReturnType<
        typeof createDiscordCommunicationProviderFromRuntimeCredentials
      >
    >
  >;
  userId: string;
  conversation: Extract<FastAgentConversation, { surface: 'discord' }>;
  /** Set when the conversation is a custom automation run. */
  automation?: FastAutomationLaunchContext | null;
  /** Per-turn attribution and prompt visibility from an automated mention. */
  delegatedTaskInitiator?: FastAgentHumanFollowUpEvent['delegatedTaskInitiator'];
  visibleInTranscript?: boolean;
}): LaunchFastAgentTask {
  const { payload: automationPayload, ...automationLaunchOptions } =
    params.automation
      ? buildFastAutomationLaunchOptions({
          userId: params.userId,
          automation: params.automation,
        })
      : {
          payload: {},
          ...(params.delegatedTaskInitiator
            ? {
                initiator: {
                  ...params.delegatedTaskInitiator,
                  actingUserId: params.userId,
                },
              }
            : {}),
        };
  return createFastAgentTaskLauncher({
    userId: params.userId,
    surface: 'discord',
    taskUrlCampaign: 'fast-delegation',
    ...automationLaunchOptions,
    buildTask: async ({
      prompt,
      environmentId,
      model,
      reasoningEffort,
      parentSessionId,
    }) => {
      const isDirectMessage = params.conversation.workspaceId === 'dm';
      const thread = isDirectMessage
        ? null
        : await params.provider.createTaskThread({
            channelId: params.conversation.replyTarget.channelId,
            name: buildCommunicationTaskThreadName(prompt),
            initialText: `Delegated by Fast:\n\n${prompt}`,
          });
      return {
        type: TaskPayloadKind.StandardTask,
        payload: {
          ...resolveFastAgentLaunchWorkspace(environmentId),
          description: prompt,
          ...automationPayload,
          ...(params.visibleInTranscript !== undefined
            ? { visibleInTranscript: params.visibleInTranscript }
            : {}),
          communicationProvider: 'discord',
          communicationChannelId:
            thread?.parentChannelId ??
            params.conversation.replyTarget.channelId,
          ...(thread?.channelId
            ? { communicationThreadId: thread.channelId }
            : isDirectMessage
              ? {}
              : params.conversation.replyTarget.threadId
                ? {
                    communicationThreadId:
                      params.conversation.replyTarget.threadId,
                  }
                : {}),
          ...(thread?.messageId
            ? { communicationMessageId: thread.messageId }
            : {}),
          ...(isDirectMessage
            ? {}
            : { communicationGuildId: params.conversation.workspaceId }),
          ...(thread ? { discordTaskThread: true } : {}),
          ...buildFastAgentChildTaskMetadata({
            sessionId: parentSessionId,
            conversation: params.conversation,
          }),
          ...(model
            ? { harnessModelOverrides: { 'opencode-server': model } }
            : {}),
          ...(reasoningEffort ? { reasoningEffort } : {}),
        },
      } satisfies StandardTask;
    },
  });
}

export function createFastAgentCommunicationTaskLauncher(params: {
  userId: string;
  conversation: Extract<
    FastAgentConversation,
    { surface: 'teams' | 'telegram' | 'agentmail' }
  >;
  serviceUrl?: string;
  /** Set when the conversation is a custom automation run. */
  automation?: FastAutomationLaunchContext | null;
  /** Enables Telegram's single-message live task status for Fast delegation. */
  telegramLiveTaskProvider?: TelegramLiveTaskStreamProvider;
}): LaunchFastAgentTask {
  const { payload: automationPayload, ...automationLaunchOptions } =
    params.automation
      ? buildFastAutomationLaunchOptions({
          userId: params.userId,
          automation: params.automation,
        })
      : { payload: {} };
  return createFastAgentTaskLauncher({
    userId: params.userId,
    surface: params.conversation.surface,
    taskUrlCampaign: 'fast-delegation',
    ...(params.telegramLiveTaskProvider &&
    params.conversation.surface === 'telegram'
      ? {
          rendersTaskLink: true,
          afterKickoff: (taskRun, context) =>
            startTelegramLiveTaskStream({
              provider: params.telegramLiveTaskProvider!,
              taskRun,
              taskUrl: context.taskUrl,
              channelId: params.conversation.replyTarget.channelId,
              ...(params.conversation.replyTarget.threadId
                ? { threadId: params.conversation.replyTarget.threadId }
                : {}),
            }),
          onQueueFailure: (taskRun) =>
            settleTelegramLiveTaskStreamForRun({
              taskId: taskRun.taskId,
              payload: { liveTaskStream: true },
              status: RunStatus.Canceled,
            }),
        }
      : {}),
    ...automationLaunchOptions,
    buildTask: ({
      prompt,
      environmentId,
      model,
      reasoningEffort,
      parentSessionId,
    }) => ({
      type: TaskPayloadKind.StandardTask,
      payload: {
        ...resolveFastAgentLaunchWorkspace(environmentId),
        description: prompt,
        ...automationPayload,
        communicationProvider: params.conversation.surface,
        ...(params.telegramLiveTaskProvider &&
        params.conversation.surface === 'telegram'
          ? { liveTaskStream: true }
          : {}),
        communicationChannelId: params.conversation.replyTarget.channelId,
        ...(params.conversation.surface === 'agentmail'
          ? { communicationThreadId: params.conversation.conversationId }
          : params.conversation.replyTarget.threadId
            ? {
                communicationThreadId: params.conversation.replyTarget.threadId,
                communicationMessageId:
                  params.conversation.replyTarget.threadId,
              }
            : {}),
        ...(params.serviceUrl
          ? { communicationServiceUrl: params.serviceUrl }
          : {}),
        ...buildFastAgentChildTaskMetadata({
          sessionId: parentSessionId,
          conversation: params.conversation,
        }),
        ...(model
          ? { harnessModelOverrides: { 'opencode-server': model } }
          : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
      },
    }),
  });
}

async function postDiscordFastParentMessageWithFooter(params: {
  provider: NonNullable<
    Awaited<
      ReturnType<
        typeof createDiscordCommunicationProviderFromRuntimeCredentials
      >
    >
  >;
  conversation: Extract<FastAgentConversation, { surface: 'discord' }>;
  sessionId: string;
  footerText: string;
  textWithFooter: string;
  post: () => Promise<{ messageId: string; lastTextMessageId?: string }>;
}): Promise<{ messageId: string }> {
  const channelId = params.conversation.replyTarget.channelId;
  const footerStateThreadId =
    params.conversation.replyTarget.threadId ?? 'root';

  return deliverManagedThreadReplyFooter({
    provider: 'discord',
    providerLabel: 'Discord',
    channelId,
    footerStateThreadId,
    lockKey: `discord:thread_reply_footer_lock:${channelId}:${footerStateThreadId}`,
    logRef: `session ${params.sessionId}`,
    logContext: 'fastAgentParentEvent',
    postReplyWithFooter: async () => {
      const result = await params.post();
      return {
        messageId: result.lastTextMessageId ?? result.messageId,
        textWithoutFooter: getDiscordFooterlessFinalChunk({
          textWithFooter: params.textWithFooter,
          footerText: params.footerText,
        }),
        refresh: {
          footerText: params.footerText,
          channelId: params.conversation.replyTarget.threadId ?? channelId,
        },
      };
    },
    clearPreviousFooter: async (previousFooterRecord) => {
      await params.provider.editMessage({
        channelId: params.conversation.replyTarget.threadId ?? channelId,
        messageId: previousFooterRecord.messageId,
        text: previousFooterRecord.textWithoutFooter,
      });
    },
  });
}

async function createDiscordFastAgentParentTurn(
  params: FastAgentParentTurnParams,
): Promise<FastAgentParentTurn> {
  const [parent, provider] = await Promise.all([
    loadFastAgentCommunicationParent(
      params,
      'discord',
      'Fast parent session or Discord credentials were not found.',
    ),
    createDiscordCommunicationProviderFromRuntimeCredentials(),
  ]);
  if (!provider) {
    throw new FastAgentParentEventDeliveryError(
      'Fast parent session or Discord credentials were not found.',
      { replyPosted: false, permanent: true },
    );
  }

  const { session, conversation, actorUserId } = parent;
  const automation = await resolveFastAutomationLaunchContext({
    event: params.event,
    conversation,
  });
  const activity = createFastAgentTypingActivity({
    sendTyping: () => provider.triggerTyping(conversation.replyTarget),
    intervalMs: 8_000,
  });
  const adapter: FastAgentTurnAdapter = {
    activity,
    launchTask: createFastAgentDiscordTaskLauncher({
      provider,
      userId: actorUserId,
      conversation,
      automation,
      ...(params.event.type === 'human_follow_up'
        ? {
            delegatedTaskInitiator: params.event.delegatedTaskInitiator,
            visibleInTranscript: params.event.delegatedTaskVisibleInTranscript,
          }
        : {}),
    }),
    postReply: async ({
      message,
      imageArtifactIds = [],
      suggestions = [],
      kickoff,
    }) => {
      const images = await buildSelectedImages({
        artifactIds: imageArtifactIds,
        event: params.event,
        sessionId: params.parent.sessionId,
      });
      const action =
        params.event.type === 'pull_request_feedback' &&
        params.event.suggestedActionQuestion &&
        params.event.suggestedActionPrompt &&
        params.event.pullRequest.repository &&
        params.event.pullRequest.number
          ? {
              nonce: buildPrReviewActionNonce(params.event),
              taskId: params.event.taskId,
              followUpPrompt: params.event.suggestedActionPrompt,
              repository: params.event.pullRequest.repository,
              prNumber: params.event.pullRequest.number,
              prUrl: params.event.pullRequest.url,
            }
          : null;

      if (params.event.type === 'automation_triggered' && !kickoff) {
        const reportMessage = appendFastAutomationSuggestionInstruction(
          message,
          'discord',
          suggestions.length > 0,
        );
        let reportMessageId = params.event.rootMessageId;
        if (params.event.rootMessageId) {
          await provider.editMessage({
            channelId:
              conversation.replyTarget.threadId ??
              conversation.replyTarget.channelId,
            messageId: params.event.rootMessageId,
            text: reportMessage,
          });
        } else {
          const posted = await provider.postMessage({
            ...conversation.replyTarget,
            idempotencyKey: buildEventClientMessageSeed(params.event),
            text: reportMessage,
            textFormat: 'markdown',
            images,
          });
          reportMessageId = posted.messageId;
        }
        if (!reportMessageId) {
          throw new Error(
            'Discord did not return a Fast automation report message id.',
          );
        }
        activity.reassert();
        await recordFastAgentConversationMessageBestEffort({
          sessionId: session.id,
          conversation,
          messageId: reportMessageId,
        });
        if (suggestions.length > 0) {
          await postFastAutomationSuggestionsToDiscord({
            originSessionId: await requireFastSuggestionOriginSessionId(
              session.id,
            ),
            provider,
            channelId: conversation.replyTarget.channelId,
            ...(conversation.replyTarget.threadId
              ? { threadId: conversation.replyTarget.threadId }
              : {}),
            eventId: params.event.eventId,
            createdByUserId: actorUserId,
            suggestions,
          });
          activity.reassert();
        }
        params.onReplyPosted();
        return;
      }

      if (action) {
        await setPendingPrReviewAction({
          nonce: action.nonce,
          provider: 'discord',
          taskId: action.taskId,
          repository: action.repository,
          prNumber: action.prNumber,
          prUrl: action.prUrl,
          channelId: conversation.replyTarget.channelId,
          threadId: conversation.replyTarget.threadId ?? null,
          followUpPrompt: action.followUpPrompt,
        });
      }

      const footerText = buildFastSessionReplyFooterText({
        provider: 'discord',
        sessionId: params.parent.sessionId,
        ...params.footerContext,
      });
      const settleReport =
        isFastAutomationReportEvent(params.event) && !kickoff
          ? params.event
          : null;
      const reportMessage = settleReport
        ? appendFastAutomationSuggestionInstruction(
            message,
            'discord',
            suggestions.length > 0,
          )
        : message;
      const quote = params.pendingReplyQuote?.peek(buildMarkdownReplyQuote);
      const bodyText = quote ? `${quote}\n\n${reportMessage}` : reportMessage;
      const textWithFooter = `${bodyText}\n\n${footerText}`;
      const posted = await postDiscordFastParentMessageWithFooter({
        provider,
        conversation,
        sessionId: params.parent.sessionId,
        footerText,
        textWithFooter,
        post: () =>
          provider.postMessage({
            ...conversation.replyTarget,
            idempotencyKey: buildEventClientMessageSeed(params.event),
            text: textWithFooter,
            textFormat: 'markdown',
            images,
            ...(action
              ? {
                  buttons: [
                    [
                      {
                        text: PR_REVIEW_ACTION_LABELS.yes,
                        callbackData: buildPrReviewActionCallbackData(
                          'yes',
                          action.nonce,
                        ),
                      },
                      {
                        text: PR_REVIEW_ACTION_LABELS.auto,
                        callbackData: buildPrReviewActionCallbackData(
                          'auto',
                          action.nonce,
                        ),
                      },
                      {
                        text: PR_REVIEW_ACTION_LABELS.dismiss,
                        callbackData: buildPrReviewActionCallbackData(
                          'dismiss',
                          action.nonce,
                        ),
                      },
                    ],
                  ],
                }
              : {}),
          }),
      });
      params.pendingReplyQuote?.markDelivered();
      activity.reassert();
      await recordFastAgentConversationMessageBestEffort({
        sessionId: session.id,
        conversation,
        messageId: posted.messageId,
      });
      if (settleReport && suggestions.length > 0) {
        await postFastAutomationSuggestionsToDiscord({
          originSessionId: await requireFastSuggestionOriginSessionId(
            session.id,
          ),
          provider,
          channelId: conversation.replyTarget.channelId,
          ...(conversation.replyTarget.threadId
            ? { threadId: conversation.replyTarget.threadId }
            : {}),
          eventId: buildFastAutomationSuggestionEventId(settleReport),
          createdByUserId: actorUserId,
          suggestions,
        });
        activity.reassert();
      }
      if (action) {
        const { superseded } =
          await attachPendingPrReviewActionMessageWithRetirement(
            action.nonce,
            posted.messageId,
          );
        if (superseded.length > 0) {
          await retirePrReviewActionMessagesBestEffort(superseded);
        }
      }
      params.onReplyPosted();
      // The handle lets the turn edit this message later (a retry notice
      // becoming the answer), including from a run the queue resumes.
      return { messageId: posted.messageId };
    },
  };
  // A resumed turn edits the retry notice its predecessor posted; an
  // oversized replacement falls back to a fresh reply through this adapter.
  const replaceReply = createDiscordFastReplyReplacer({
    provider,
    conversation,
    channelId: conversation.replyTarget.channelId,
    threadId: conversation.replyTarget.threadId,
    sessionId: session.id,
    footerContext: params.footerContext,
    resolveImages: (artifactIds) =>
      resolveFastAgentSessionImages({ artifactIds, sessionId: session.id }),
    postReplacement: (text, artifactIds) =>
      adapter.postReply({
        purpose: 'closeout',
        message: text,
        ...(artifactIds?.length ? { imageArtifactIds: artifactIds } : {}),
      }),
  });
  adapter.replaceReply = async (handle, reply) => {
    const result = await replaceReply(handle, reply);
    activity.reassert();
    return result;
  };
  return { userId: actorUserId, conversation, adapter };
}

async function createTeamsFastAgentParentTurn(
  params: FastAgentParentTurnParams,
): Promise<FastAgentParentTurn> {
  const [parent, provider] = await Promise.all([
    loadFastAgentCommunicationParent(
      params,
      'teams',
      'Fast parent session or Teams routing credentials were not found.',
    ),
    createTeamsCommunicationProviderFromRuntimeCredentials(),
  ]);
  if (!provider) {
    throw new FastAgentParentEventDeliveryError(
      'Fast parent session or Teams routing credentials were not found.',
      { replyPosted: false, permanent: true },
    );
  }
  const { session, conversation, actorUserId } = parent;
  const route = await findTeamsConversationRoute(
    conversation.replyTarget.channelId,
    conversation.workspaceId,
  );
  const persistedDirectMessageServiceUrl = conversation.replyTarget.threadId
    ? undefined
    : conversation.replyTarget.serviceUrl;
  const serviceUrl = route?.serviceUrl ?? persistedDirectMessageServiceUrl;
  if (!serviceUrl) {
    throw new FastAgentParentEventDeliveryError(
      'Fast Teams parent routing was not found.',
      { replyPosted: false, permanent: true },
    );
  }
  return {
    userId: actorUserId,
    conversation,
    adapter: {
      launchTask: createFastAgentCommunicationTaskLauncher({
        userId: actorUserId,
        conversation,
        serviceUrl,
        automation: await resolveFastAutomationLaunchContext({
          event: params.event,
          conversation,
        }),
      }),
      replaceReply: createTeamsFastReplyReplacer({
        provider,
        conversation,
        channelId: conversation.replyTarget.channelId,
        serviceUrl,
        sessionId: session.id,
        footerContext: params.footerContext,
      }),
      postReply: async ({
        message,
        imageArtifactIds = [],
        suggestions = [],
        kickoff,
      }) => {
        const images = await buildSelectedImages({
          artifactIds: imageArtifactIds,
          event: params.event,
          sessionId: params.parent.sessionId,
        });
        const reportMessage =
          isFastAutomationReportEvent(params.event) && !kickoff
            ? appendFastAutomationSuggestionInstruction(
                message,
                'teams',
                suggestions.length > 0,
              )
            : message;
        const quote = params.pendingReplyQuote?.peek(buildMarkdownReplyQuote);
        const bodyText = quote ? `${quote}\n\n${reportMessage}` : reportMessage;
        const footerText = buildFastSessionReplyFooterText({
          provider: 'teams',
          sessionId: params.parent.sessionId,
          ...params.footerContext,
        });
        if (
          params.event.type === 'automation_triggered' &&
          params.event.rootMessageId &&
          !kickoff
        ) {
          await postTextThreadReplyWithFooter({
            provider,
            messageId: params.event.rootMessageId,
            footerText,
            input: {
              channelId: conversation.replyTarget.channelId,
              threadId: conversation.replyTarget.threadId,
              serviceUrl,
              text: reportMessage,
              textFormat: 'markdown',
              images,
            },
          });
          await recordFastAgentConversationMessageBestEffort({
            sessionId: session.id,
            conversation,
            messageId: params.event.rootMessageId,
          });
          if (suggestions.length > 0) {
            await postFastAutomationSuggestionsToTeams({
              originSessionId: await requireFastSuggestionOriginSessionId(
                session.id,
              ),
              provider,
              channelId: conversation.replyTarget.channelId,
              serviceUrl,
              ...(conversation.replyTarget.threadId
                ? { threadId: conversation.replyTarget.threadId }
                : {}),
              eventId: params.event.eventId,
              createdByUserId: actorUserId,
              suggestions,
            });
          }
          params.onReplyPosted();
          return { messageId: params.event.rootMessageId };
        }
        const posted = await postTextThreadReplyWithFooter({
          provider,
          footerText,
          input: {
            channelId: conversation.replyTarget.channelId,
            serviceUrl,
            ...(conversation.replyTarget.threadId
              ? {
                  threadId: conversation.replyTarget.threadId,
                  replyToMessageId: conversation.replyTarget.threadId,
                }
              : {}),
            text: bodyText,
            textFormat: 'markdown',
            images,
          },
        });
        params.pendingReplyQuote?.markDelivered();
        if (
          isFastAutomationReportEvent(params.event) &&
          !kickoff &&
          suggestions.length > 0
        ) {
          await postFastAutomationSuggestionsToTeams({
            originSessionId: await requireFastSuggestionOriginSessionId(
              session.id,
            ),
            provider,
            channelId: conversation.replyTarget.channelId,
            serviceUrl,
            ...(conversation.replyTarget.threadId
              ? { threadId: conversation.replyTarget.threadId }
              : {}),
            eventId: buildFastAutomationSuggestionEventId(params.event),
            createdByUserId: actorUserId,
            suggestions,
          });
        }
        await recordFastAgentConversationMessageBestEffort({
          sessionId: session.id,
          conversation,
          messageId: posted.messageId,
        });
        params.onReplyPosted();
        return { messageId: posted.messageId };
      },
    },
  };
}

async function createAgentMailFastAgentParentTurn(
  params: FastAgentParentTurnParams,
): Promise<FastAgentParentTurn> {
  const [parent, provider] = await Promise.all([
    loadFastAgentCommunicationParent(
      params,
      'agentmail',
      'Fast parent session or AgentMail credentials were not found.',
    ),
    createAgentMailCommunicationProviderFromRuntimeCredentials(),
  ]);
  if (!provider) {
    throw new FastAgentParentEventDeliveryError(
      'Fast parent session or AgentMail credentials were not found.',
      { replyPosted: false, permanent: true },
    );
  }
  const { session, conversation, actorUserId } = parent;
  const automation = await resolveFastAutomationLaunchContext({
    event: params.event,
    conversation,
  });
  return {
    userId: actorUserId,
    conversation,
    adapter: {
      launchTask: createFastAgentCommunicationTaskLauncher({
        userId: actorUserId,
        conversation,
        automation,
      }),
      // Email is a low-frequency surface: one coalesced reply per event, no
      // suggestion buttons or reactions. The adapter resolves the reply
      // anchor and recipient from the durable conversation row; threadId
      // carries the internal conversation id.
      postReply: async ({ message, kickoff }) => {
        const quote = params.pendingReplyQuote?.peek(buildMarkdownReplyQuote);
        const bodyText = quote ? `${quote}\n\n${message}` : message;
        const buttons =
          automation && isFastAutomationReportEvent(params.event) && !kickoff
            ? buildAutomationResultLinkButtonRows({
                configureUrl: buildCustomAutomationSettingsUrl(
                  automation.automationId,
                ),
                additionalActions: [
                  {
                    actionId: 'late_bound_automation_view_session',
                    text: 'Follow',
                    url: buildFastSessionUrl(
                      'agentmail',
                      params.parent.sessionId,
                    ),
                  },
                ],
              })
            : undefined;
        const posted = await provider
          .postMessage({
            channelId: conversation.replyTarget.channelId,
            threadId: conversation.conversationId,
            text: `${bodyText}\n\n${buildFastSessionReplyFooterText({ provider: 'agentmail', sessionId: params.parent.sessionId, ...params.footerContext })}`,
            textFormat: 'markdown',
            ...(buttons ? { buttons } : {}),
            // Durable parent events retry after crashes that may land AFTER the
            // provider accepted the email; the event's stable identity makes
            // the replay a no-op instead of a duplicate result email.
            idempotencyKey: `agentmail:${conversation.conversationId}:parent-event:${createHash('sha256').update(buildEventClientMessageSeed(params.event)).update('\0').update(bodyText).digest('hex').slice(0, 24)}`,
          })
          .catch((error: unknown) => {
            // A revoked recipient identity does not recover on retry.
            if (error instanceof AgentMailRecipientUnavailableError) {
              throw new FastAgentParentEventDeliveryError(error.message, {
                replyPosted: false,
                permanent: true,
              });
            }
            throw error;
          });
        params.pendingReplyQuote?.markDelivered();
        await recordFastAgentConversationMessageBestEffort({
          sessionId: session.id,
          conversation,
          messageId: posted.lastTextMessageId ?? posted.messageId,
        });
        params.onReplyPosted();
        return { messageId: posted.messageId };
      },
    },
  };
}

async function createTelegramFastAgentParentTurn(
  params: FastAgentParentTurnParams,
): Promise<FastAgentParentTurn> {
  const [parent, provider] = await Promise.all([
    loadFastAgentCommunicationParent(
      params,
      'telegram',
      'Fast parent session or Telegram credentials were not found.',
    ),
    createTelegramCommunicationProviderFromRuntimeCredentials(),
  ]);
  if (!provider) {
    throw new FastAgentParentEventDeliveryError(
      'Fast parent session or Telegram credentials were not found.',
      { replyPosted: false, permanent: true },
    );
  }
  const { session, conversation, actorUserId } = parent;
  let activity = createFastAgentTelegramActivity({
    provider,
    replyTarget: conversation.replyTarget,
  });
  const threadId = conversation.replyTarget.threadId;
  if (
    threadId &&
    (await isFastAgentManagedTelegramTopic({
      sessionId: session.id,
      workspaceId: conversation.workspaceId,
      channelId: conversation.replyTarget.channelId,
      threadId,
    }))
  ) {
    activity = addFastAgentTelegramTopicTitleSync({
      activity,
      provider,
      sessionId: session.id,
      channelId: conversation.replyTarget.channelId,
      threadId,
      resolveSession: () =>
        fastAgentConversationRepository.findById({ id: session.id }),
    });
  }
  const replaceReply = createTelegramFastReplyReplacer({
    provider,
    conversation,
    channelId: conversation.replyTarget.channelId,
    sessionId: session.id,
    footerContext: params.footerContext,
  });
  const automation = await resolveFastAutomationLaunchContext({
    event: params.event,
    conversation,
  });
  const launchTask = createFastAgentCommunicationTaskLauncher({
    userId: actorUserId,
    conversation,
    telegramLiveTaskProvider: provider,
    automation,
  });
  return {
    userId: actorUserId,
    conversation,
    adapter: {
      activity,
      launchTask: async (input) => {
        return runWithFastAgentTelegramActivityReassertion(activity, () =>
          launchTask(input),
        );
      },
      replaceReply: async (handle, reply) => {
        const result = await replaceReply(handle, reply);
        activity.reassert();
        return result;
      },
      postReply: async ({
        message,
        imageArtifactIds = [],
        suggestions = [],
        kickoff,
      }) => {
        const images = await buildSelectedImages({
          artifactIds: imageArtifactIds,
          event: params.event,
          sessionId: params.parent.sessionId,
        });
        const reportMessage =
          isFastAutomationReportEvent(params.event) && !kickoff
            ? appendFastAutomationSuggestionInstruction(
                message,
                'telegram',
                suggestions.length > 0,
              )
            : message;
        const displayedMessage =
          automation && (kickoff || isFastAutomationReportEvent(params.event))
            ? buildTelegramAutomationMessage({
                automationName: automation.automationName,
                message: reportMessage,
              })
            : reportMessage;
        const quote = params.pendingReplyQuote?.peek(buildMarkdownReplyQuote);
        const bodyText = quote
          ? `${quote}\n\n${displayedMessage}`
          : displayedMessage;
        const action =
          params.event.type === 'pull_request_feedback' &&
          params.event.suggestedActionQuestion &&
          params.event.suggestedActionPrompt &&
          params.event.pullRequest.repository &&
          params.event.pullRequest.number
            ? {
                nonce: buildPrReviewActionNonce(params.event),
                taskId: params.event.taskId,
                followUpPrompt: params.event.suggestedActionPrompt,
                repository: params.event.pullRequest.repository,
                prNumber: params.event.pullRequest.number,
                prUrl: params.event.pullRequest.url,
              }
            : null;

        if (action) {
          await setPendingPrReviewAction({
            nonce: action.nonce,
            provider: 'telegram',
            taskId: action.taskId,
            repository: action.repository,
            prNumber: action.prNumber,
            prUrl: action.prUrl,
            channelId: conversation.replyTarget.channelId,
            threadId: conversation.replyTarget.threadId ?? null,
            followUpPrompt: action.followUpPrompt,
          });
        }
        const posted = await postTextThreadReplyWithFooter({
          provider,
          input: {
            channelId: conversation.replyTarget.channelId,
            ...(conversation.replyTarget.threadId
              ? { threadId: conversation.replyTarget.threadId }
              : {}),
            text: bodyText,
            textFormat: 'markdown',
            images,
            ...(action
              ? {
                  buttons: [
                    [
                      {
                        text: PR_REVIEW_ACTION_LABELS.yes,
                        callbackData: buildPrReviewActionCallbackData(
                          'yes',
                          action.nonce,
                        ),
                      },
                    ],
                    [
                      {
                        text: PR_REVIEW_ACTION_LABELS.auto,
                        callbackData: buildPrReviewActionCallbackData(
                          'auto',
                          action.nonce,
                        ),
                      },
                      {
                        text: PR_REVIEW_ACTION_LABELS.dismiss,
                        callbackData: buildPrReviewActionCallbackData(
                          'dismiss',
                          action.nonce,
                        ),
                      },
                    ],
                  ],
                }
              : {}),
          },
          footerText: buildFastSessionReplyFooterText({
            provider: 'telegram',
            sessionId: params.parent.sessionId,
            ...params.footerContext,
          }),
        });
        params.pendingReplyQuote?.markDelivered();
        activity.reassert();
        await recordFastAgentConversationMessageBestEffort({
          sessionId: session.id,
          conversation,
          messageId: posted.lastTextMessageId ?? posted.messageId,
        });
        if (action) {
          const messageId = posted.lastTextMessageId ?? posted.messageId;
          try {
            const { superseded } =
              await attachPendingPrReviewActionMessageWithRetirement(
                action.nonce,
                messageId,
              );
            if (superseded.length > 0) {
              await retirePrReviewActionMessagesBestEffort(superseded);
            }
          } catch (error) {
            await retirePrReviewActionMessagesBestEffort([
              {
                provider: 'telegram',
                channelId: conversation.replyTarget.channelId,
                threadId: conversation.replyTarget.threadId ?? null,
                messageId,
              },
            ]);
            throw error;
          }
        }
        if (
          isFastAutomationReportEvent(params.event) &&
          !kickoff &&
          suggestions.length > 0
        ) {
          await postFastAutomationSuggestionsToTelegram({
            originSessionId: await requireFastSuggestionOriginSessionId(
              session.id,
            ),
            provider,
            channelId: conversation.replyTarget.channelId,
            ...(conversation.replyTarget.threadId
              ? { threadId: conversation.replyTarget.threadId }
              : {}),
            eventId: buildFastAutomationSuggestionEventId(params.event),
            createdByUserId: actorUserId,
            suggestions,
          });
          activity.reassert();
        }
        params.onReplyPosted();
        return { messageId: posted.messageId };
      },
    },
  };
}

/**
 * A Linear agent session has no thread to post into: child outcomes land in
 * the session as agent responses, the same way the Session's own replies do.
 */
async function createLinearFastAgentParentTurn(params: {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
  actorUserId?: string;
  onReplyPosted: () => void;
}): Promise<FastAgentParentTurn> {
  const fallbackConversation = params.parent.conversation;
  if (fallbackConversation.surface !== 'linear') {
    throw new Error('Expected a Linear Fast parent conversation.');
  }
  const [session, linear] = await Promise.all([
    fastAgentConversationRepository.findById({
      id: params.parent.sessionId,
      fallbackConversation,
    }),
    resolveLinearFastSessionClient(fallbackConversation.workspaceId),
  ]);
  if (!session || session.conversation.surface !== 'linear' || !linear) {
    throw new FastAgentParentEventDeliveryError(
      'Fast parent session or Linear credentials were not found.',
      { replyPosted: false, permanent: true },
    );
  }
  const actorUserId = requireFastAgentActorUserId(session, params.actorUserId);
  const conversation = session.conversation;
  const agentSessionId = conversation.replyTarget.channelId;
  return {
    userId: actorUserId,
    conversation,
    adapter: {
      launchTask: createFastAgentLinearTaskLauncher({
        userId: actorUserId,
        conversation,
        resolveIssue: () => linear.getAgentSessionIssue(agentSessionId),
      }),
      postReply: async ({ message }) => {
        const result = await linear.emitResponse(agentSessionId, message);
        if (!result.success) {
          throw new Error(
            result.error ?? 'Linear did not accept the agent response.',
          );
        }
        params.onReplyPosted();
        return { messageId: buildLinearFastReplyMessageId() };
      },
    },
  };
}

/**
 * A pull request or issue discussion: child outcomes post as comments the
 * same way the Session's own replies do.
 */
async function createSourceControlFastAgentParentTurn(params: {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
  actorUserId?: string;
  onReplyPosted: () => void;
}): Promise<FastAgentParentTurn> {
  const fallbackConversation = params.parent.conversation;
  if (!isFastAgentSourceControlConversation(fallbackConversation)) {
    throw new Error('Expected a source-control Fast parent conversation.');
  }
  const session = await fastAgentConversationRepository.findById({
    id: params.parent.sessionId,
    fallbackConversation,
  });
  const conversation = session?.conversation;
  if (
    !session ||
    !conversation ||
    !isFastAgentSourceControlConversation(conversation)
  ) {
    throw new FastAgentParentEventDeliveryError(
      'Fast source-control parent session was not found.',
      { replyPosted: false, permanent: true },
    );
  }
  const delivery = await buildSourceControlFastDelivery(conversation);
  if (!delivery) {
    throw new FastAgentParentEventDeliveryError(
      'The repository for this Fast parent session is not connected.',
      { replyPosted: false, permanent: true },
    );
  }
  const actorUserId = requireFastAgentActorUserId(session, params.actorUserId);
  return {
    userId: actorUserId,
    conversation,
    adapter: buildSourceControlFastAdapter({
      conversation,
      delivery,
      userId: actorUserId,
      sessionId: session.id,
      // Mentions reach this turn through the durable queue, so the quote of
      // the answered comment has to come from the queued event itself.
      quote:
        params.event.type === 'human_follow_up'
          ? buildSourceControlReplyQuote({ text: params.event.question })
          : null,
      continuesThreadComment: params.event.type !== 'human_follow_up',
      onReplyPosted: params.onReplyPosted,
    }),
  };
}

/**
 * Attribution line for the home surface when a human turn arrived on a
 * source-control discussion: who wrote it and where, quoted the way a web
 * reply is quoted into a Slack thread.
 */
function buildSourceControlOriginAttribution(
  event: FastAgentHumanFollowUpEvent,
  target: FastAgentSourceControlReplyTarget,
): string {
  const label = `${target.repositoryFullName}#${target.number}`;
  const where = target.url ? `[${label}](${target.url})` : label;
  const who = event.senderDisplayName?.trim() || 'Someone';
  const quoted = event.question
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  return `> **${who}** on ${where}:\n${quoted}`;
}

/**
 * A human turn that arrived on a source-control discussion this Session owns
 * through a task (a mention on the pull request a Slack Session's task opened)
 * answers in both places: the Session's home surface as usual, and the
 * discussion the message came from. Delegated work targets the discussion's
 * branch while staying attached to this Session.
 */
async function withSourceControlReplyTarget(
  turn: FastAgentParentTurn,
  params: {
    parent: FastAgentParent;
    event: FastAgentHumanFollowUpEvent;
    onReplyPosted: () => void;
  },
): Promise<FastAgentParentTurn> {
  const target = params.event.sourceControlReplyTarget;
  if (!target) {
    return turn;
  }
  const discussion: SourceControlFastDiscussion = {
    provider: target.provider,
    host: target.host,
    repositoryFullName: target.repositoryFullName,
    kind: target.kind,
    number: target.number,
    ...(target.reviewCommentId
      ? { reviewCommentId: target.reviewCommentId }
      : {}),
    ...(target.replyCommentId ? { replyCommentId: target.replyCommentId } : {}),
  };
  const conversation = buildSourceControlFastConversation(discussion);
  // The Session's own discussion: the home adapter already posts there.
  if (
    isFastAgentSourceControlConversation(turn.conversation) &&
    turn.conversation.workspaceId === conversation.workspaceId &&
    turn.conversation.conversationId === conversation.conversationId
  ) {
    return turn;
  }
  const delivery = await buildSourceControlFastDelivery(conversation);
  if (!delivery) {
    console.warn(
      `[Fast Agent] The repository for ${target.repositoryFullName} is not connected; answering only on the Session's home surface.`,
    );
    return turn;
  }
  const discussionAdapter = buildSourceControlFastAdapter({
    conversation,
    delivery,
    userId: turn.userId,
    sessionId: params.parent.sessionId,
    parentConversation: turn.conversation,
    quote: buildSourceControlReplyQuote({ text: params.event.question }),
    onReplyPosted: params.onReplyPosted,
  });
  const attribution = buildSourceControlOriginAttribution(params.event, target);
  let attributionPending = true;
  const discussionLabel = `${target.repositoryFullName}#${target.number}`;
  const postOnDiscussion = async (
    message: string,
  ): Promise<FastAgentReplyHandle | null> => {
    try {
      return await discussionAdapter.postReply({ message });
    } catch (error) {
      console.warn(
        `[Fast Agent] Failed to post the Session's reply on ${discussionLabel}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  };
  const replaceOnDiscussion = async (
    handle: FastAgentReplyHandle | null,
    message: string,
  ): Promise<FastAgentReplyHandle | null> => {
    if (handle && discussionAdapter.replaceReply) {
      try {
        return await discussionAdapter.replaceReply(handle, { message });
      } catch (error) {
        console.warn(
          `[Fast Agent] Failed to replace the Session's reply on ${discussionLabel}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return handle;
      }
    }
    return postOnDiscussion(message);
  };
  // Web and automation homes keep only the transcript, so there is nothing
  // on the home surface to replace; the discussion still needs the update.
  const homeHoldsNoMessages =
    turn.conversation.surface === 'web' ||
    turn.conversation.surface === 'automation';

  return {
    ...turn,
    adapter: {
      ...turn.adapter,
      launchTask: discussionAdapter.launchTask,
      postReply: async (reply) => {
        const homeReply =
          attributionPending && !homeHoldsNoMessages
            ? { ...reply, message: `${attribution}\n\n${reply.message}` }
            : reply;
        attributionPending = false;
        const [homeHandle, discussionHandle] = await Promise.all([
          turn.adapter.postReply(homeReply),
          postOnDiscussion(reply.message),
        ]);
        return encodeRoutedReplyHandle({
          home: homeHandle ?? null,
          discussion: discussionHandle,
        });
      },
      // Replacement is offered whenever either side can honor it. A home that
      // holds messages but cannot edit them (Linear) still receives the
      // replacement as a fresh reply, the same outcome it has without a
      // routed target, while the discussion comment is edited in place.
      ...(turn.adapter.replaceReply ||
      discussionAdapter.replaceReply ||
      homeHoldsNoMessages
        ? {
            replaceReply: async (handle, reply) => {
              const parts = decodeRoutedReplyHandle(handle);
              const [homeHandle, discussionHandle] = await Promise.all([
                parts.home && turn.adapter.replaceReply
                  ? turn.adapter.replaceReply(parts.home, reply)
                  : homeHoldsNoMessages
                    ? Promise.resolve(undefined)
                    : turn.adapter.postReply(reply),
                replaceOnDiscussion(parts.discussion, reply.message),
              ]);
              return encodeRoutedReplyHandle({
                home: homeHandle ?? parts.home,
                discussion: discussionHandle,
              });
            },
          }
        : {}),
    },
  };
}

/**
 * Separates the home and discussion message ids inside one reply handle. The
 * service persists only `messageId` for a retry notice and hands that string
 * back on a resumed turn, so both sides have to travel in it for the
 * replacement to reach the pull request after a process change. The marker
 * cannot occur in a Slack ts, a Discord snowflake, or a provider comment id.
 */
const ROUTED_REPLY_HANDLE_MARKER = '|scm:';

function encodeRoutedReplyHandle({
  home,
  discussion,
}: {
  home: FastAgentReplyHandle | null;
  discussion: FastAgentReplyHandle | null;
}): FastAgentReplyHandle | undefined {
  if (home && discussion) {
    return {
      messageId: `${home.messageId}${ROUTED_REPLY_HANDLE_MARKER}${discussion.messageId}`,
    };
  }
  if (discussion) {
    return {
      messageId: `${ROUTED_REPLY_HANDLE_MARKER}${discussion.messageId}`,
    };
  }
  return home ?? undefined;
}

function decodeRoutedReplyHandle(handle: FastAgentReplyHandle): {
  home: FastAgentReplyHandle | null;
  discussion: FastAgentReplyHandle | null;
} {
  const markerIndex = handle.messageId.indexOf(ROUTED_REPLY_HANDLE_MARKER);
  if (markerIndex < 0) {
    return { home: handle, discussion: null };
  }
  const homeMessageId = handle.messageId.slice(0, markerIndex);
  const discussionMessageId = handle.messageId.slice(
    markerIndex + ROUTED_REPLY_HANDLE_MARKER.length,
  );
  return {
    home: homeMessageId ? { messageId: homeMessageId } : null,
    discussion: discussionMessageId ? { messageId: discussionMessageId } : null,
  };
}

async function createFastAgentParentTurn(params: {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
  actorUserId?: string;
  onReplyPosted: () => void;
}): Promise<FastAgentParentTurn> {
  const deliveryConversation =
    params.event.type === 'human_follow_up'
      ? params.event.deliveryConversation
      : undefined;
  const turn = await createFastAgentHomeParentTurn({
    ...params,
    ...(deliveryConversation ? { deliveryConversation } : {}),
  });
  const canonicalTurn = deliveryConversation
    ? { ...turn, canonicalConversation: params.parent.conversation }
    : turn;
  return params.event.type === 'human_follow_up'
    ? withSourceControlReplyTarget(canonicalTurn, {
        ...params,
        event: params.event,
      })
    : canonicalTurn;
}

async function createFastAgentHomeParentTurn(params: {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
  actorUserId?: string;
  onReplyPosted: () => void;
  deliveryConversation?: FastAgentConversation;
}): Promise<FastAgentParentTurn> {
  const conversation =
    params.deliveryConversation ?? params.parent.conversation;
  if (conversation.surface === 'automation') {
    return createAutomationFastAgentParentTurn(params);
  }
  if (conversation.surface === 'web') {
    return createWebFastAgentParentTurn(params);
  }
  if (conversation.surface === 'linear') {
    return createLinearFastAgentParentTurn(params);
  }
  if (isFastAgentSourceControlConversation(conversation)) {
    return createSourceControlFastAgentParentTurn(params);
  }

  const pullRequest =
    params.event.type === 'pull_request_opened' ||
    params.event.type === 'pull_request_feedback' ||
    params.event.type === 'pull_request_conflict_detected'
      ? params.event.pullRequest
      : null;
  const pullRequests =
    params.event.type === 'task_settled' ? params.event.pullRequests : [];
  const footerContext = await resolveFastSessionReplyFooterContext({
    sessionId: params.parent.sessionId,
    pullRequest,
    pullRequests,
  });
  const pendingReplyQuote = createPendingFastAgentReplyQuote(
    params.event.type === 'human_follow_up' && params.event.webFollowUp
      ? {
          senderDisplayName: params.event.senderDisplayName ?? null,
          text: stripLeadingIntegrationSavedBlock(params.event.question),
        }
      : null,
  );
  const turnParams = { ...params, footerContext, pendingReplyQuote };

  switch (conversation.surface) {
    case 'slack':
      return createSlackFastAgentParentTurn(turnParams);
    case 'discord':
      return createDiscordFastAgentParentTurn(turnParams);
    case 'teams':
      return createTeamsFastAgentParentTurn(turnParams);
    case 'telegram':
      return createTelegramFastAgentParentTurn(turnParams);
    case 'agentmail':
      return createAgentMailFastAgentParentTurn(turnParams);
  }
}

type FastAgentParentEventDeliveryParams = {
  parent: FastAgentParent;
  event: FastAgentParentEvent;
  retryTaskStart?: () => Promise<
    { success: true; runId: number } | { success: false; error: string }
  >;
  /** Cap the turn-lock wait so callers holding an HTTP request can fail fast
   * and lean on their own retry instead of blocking. */
  lockWaitMs?: number;
  /** The queue is re-running an inline-admitted human turn that was
   * interrupted before it finished. */
  resumedAfterInterruption?: boolean;
  /** The queue is re-running an inline-admitted human turn whose previous
   * execution parked it for a durable inference retry. */
  resumedAfterInferenceRetry?: boolean;
  /** The inline-admitted row the resumed run executes and settles, with the
   * automatic retries earlier executions already consumed. */
  durableAdmission?: { eventId: string; inferenceRetries?: number };
  /** Queue wakeups a resumed run uses when it hands the row back again:
   * immediately after an interruption, or at a scheduled retry time. */
  requestDurableResume?: () => Promise<void>;
  requestDurableRetry?: (retryAt: Date) => Promise<void>;
  /** Schedule the next setup state turn after a server-only preset completion. */
  onSetupIntegrationDiscoveryCompleted?: () => Promise<void>;
};

/** Give a structured child event to the Fast orchestrator for presentation. */
function buildFastAutomationFailureReport(
  event: Extract<FastAgentParentEvent, { type: 'task_settled' }>,
  surface: FastAgentConversation['surface'],
): string {
  const subject = event.title ? `"${event.title}"` : 'The delegated task';
  const detail = event.error ? `: ${event.error}` : '.';
  // The Slack card carries the task link itself.
  return surface === 'slack'
    ? `${subject} failed${detail}`
    : `${subject} failed${detail}\n${event.taskUrl}`;
}

async function withUnsharedTaskUpdates(
  event: Extract<FastAgentParentEvent, { type: 'task_settled' }>,
): Promise<FastAgentParentEvent> {
  const unsharedTaskUpdates = await listUnsharedTaskUpdates(event.runId);
  return unsharedTaskUpdates.length ? { ...event, unsharedTaskUpdates } : event;
}

async function resolveDelegatedTaskActor(
  parent: FastAgentParent,
  event: { actingUserId?: string },
): Promise<{
  userId?: string;
  denialReason?: 'no_acting_user' | 'actor_owner_mismatch';
}> {
  if (!event.actingUserId) return { denialReason: 'no_acting_user' };
  const session = await getSessionForFastConversation(db, parent.sessionId);
  if (
    !session ||
    session.ownerKind !== 'user' ||
    session.ownerUserId !== event.actingUserId
  ) {
    return { denialReason: 'actor_owner_mismatch' };
  }
  const actor = await db.query.users.findFirst({
    where: and(eq(users.id, event.actingUserId), isNull(users.deletedAt)),
    columns: { id: true },
  });
  return actor ? { userId: actor.id } : { denialReason: 'no_acting_user' };
}

/**
 * A scheduled or manual custom automation run acts for the user who created
 * the automation, so it may use that user's integration keys, provided the
 * run's Session is owned by the same active user. Webhook-triggered runs carry
 * caller-supplied payloads and stay without a credential actor.
 */
async function resolveAutomationCredentialActor(
  parent: FastAgentParent,
  event: Extract<FastAgentParentEvent, { type: 'automation_triggered' }>,
): Promise<{
  userId?: string;
  denialReason?: 'no_acting_user' | 'actor_owner_mismatch';
}> {
  if (event.trigger === 'webhook') return { denialReason: 'no_acting_user' };
  const automation = await getCustomAutomationById(event.automationId);
  if (!automation?.createdByUserId) return { denialReason: 'no_acting_user' };
  return resolveDelegatedTaskActor(parent, {
    actingUserId: automation.createdByUserId,
  });
}

export async function deliverFastAgentParentEvent(
  params: FastAgentParentEventDeliveryParams,
): Promise<'delivered' | 'skipped'> {
  const conversation = params.parent.conversation;
  const releaseTurnLock = await acquireFastAgentTurnLock({
    conversation,
    ...(params.lockWaitMs !== undefined
      ? { maxWaitMs: params.lockWaitMs }
      : {}),
  });
  if (!releaseTurnLock) {
    throw new FastAgentParentEventDeliveryError(
      'Fast parent turn lock did not become available.',
      { replyPosted: false },
    );
  }
  try {
    return await deliverFastAgentParentEventWithLock(params, releaseTurnLock);
  } finally {
    await releaseTurnLock();
  }
}

/**
 * Process one already-admitted event while a queue drainer owns the parent
 * conversation. The caller owns lock release and may invoke this repeatedly
 * to preserve durable queue order without letting another turn interleave.
 */
/**
 * Whether a scheduled wakeup may still speak. The row is authoritative: a
 * cancelled or failed wakeup must not run, and an archived Session must stay
 * quiet even if its cancel-on-archive step failed. A row that is already
 * `completed` is fine, because the claim that completes a one-shot or final
 * run happens before delivery.
 */
async function isScheduledWakeupDeliverable(params: {
  wakeupId: string;
  conversationId: string;
  allowCancelled?: boolean;
}): Promise<boolean> {
  const [wakeup, session] = await Promise.all([
    getSessionWakeupById(params.wakeupId),
    getSessionForFastConversation(db, params.conversationId),
  ]);
  return Boolean(
    wakeup &&
    (params.allowCancelled || wakeup.status !== 'cancelled') &&
    wakeup.status !== 'failed' &&
    !session?.archivedAt,
  );
}

type ScheduledWakeupReplyGuard = {
  signal: AbortSignal;
  onWakeupCancelled: (wakeupId: string) => void;
  guardPostReply: (
    postReply: FastAgentTurnAdapter['postReply'],
  ) => FastAgentTurnAdapter['postReply'];
};

/**
 * Wrap a wakeup turn's reply path so the wakeup is re-checked immediately
 * before anything user-visible goes out. If it was cancelled or its Session
 * archived while the model was working, the post is dropped and the turn's
 * signal is aborted so no further tool calls run. The next drain of the
 * event sees the same state and settles it as skipped.
 */
function createScheduledWakeupReplyGuard(params: {
  wakeupId: string;
  conversationId: string;
  upstream: AbortSignal;
}): ScheduledWakeupReplyGuard {
  const controller = new AbortController();
  let cancelledByTurn = false;
  const abortFromUpstream = () => controller.abort(params.upstream.reason);
  if (params.upstream.aborted) {
    abortFromUpstream();
  } else {
    params.upstream.addEventListener('abort', abortFromUpstream, {
      once: true,
    });
  }
  return {
    signal: controller.signal,
    onWakeupCancelled: (wakeupId) => {
      if (wakeupId === params.wakeupId) cancelledByTurn = true;
    },
    guardPostReply: (postReply) => async (reply) => {
      const terminalSelfCancellationReply =
        cancelledByTurn &&
        (reply.purpose === 'closeout' || reply.purpose === 'clarification');
      if (
        !controller.signal.aborted &&
        (await isScheduledWakeupDeliverable({
          ...params,
          allowCancelled: terminalSelfCancellationReply,
        }))
      ) {
        return postReply(reply);
      }
      if (!controller.signal.aborted) {
        console.warn(
          `[SessionWakeups] Dropped a reply for wakeup ${params.wakeupId}: it was cancelled or its Session archived while the turn was running.`,
        );
        controller.abort(
          new Error(
            'Scheduled wakeup was cancelled or its session archived while the turn was running.',
          ),
        );
      }
      return undefined;
    },
  };
}

export async function deliverFastAgentParentEventWithLock(
  params: FastAgentParentEventDeliveryParams,
  turnLock: FastAgentTurnLockHandle,
): Promise<'delivered' | 'skipped'> {
  let replyPosted = false;
  // A wakeup turn revalidates at reply time as well as at start: a cancel or
  // archive that lands while the model is generating must still win, so the
  // guard suppresses the post and cancels the rest of the turn.
  const wakeupGuard =
    params.event.type === 'scheduled_wakeup'
      ? createScheduledWakeupReplyGuard({
          wakeupId: params.event.wakeupId,
          conversationId: params.parent.sessionId,
          upstream: turnLock.signal,
        })
      : null;
  const turnSignal = wakeupGuard?.signal ?? turnLock.signal;

  try {
    if (params.event.type === 'pull_request_opened') {
      const currentRun = await db.query.taskRuns.findFirst({
        where: eq(taskRuns.id, params.event.runId),
        columns: { status: true },
      });
      if (!currentRun || EXITED_RUN_STATUSES.has(currentRun.status)) {
        return 'skipped';
      }
    }
    if (
      params.event.type === 'automation_triggered' &&
      params.event.correlatedWebhook
    ) {
      try {
        await db.transaction((tx) =>
          assertFastConversationAcceptsWebhook(tx, params.parent.sessionId),
        );
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === WEBHOOK_SESSION_STOPPED_ERROR
        )
          return 'skipped';
        throw error;
      }
    }
    // A wakeup can be cancelled (or its Session archived) after its
    // occurrence was admitted here but before this turn runs. The row is
    // authoritative: a cancelled or failed wakeup must not speak. A row that
    // is already `completed` is fine, because the claim that completes a
    // one-shot or final run happens before delivery.
    if (
      params.event.type === 'scheduled_wakeup' &&
      !(await isScheduledWakeupDeliverable({
        wakeupId: params.event.wakeupId,
        conversationId: params.parent.sessionId,
      }))
    ) {
      return 'skipped';
    }

    let taskCommunicationTriage: TaskCommunicationTriageHint | undefined;
    if (
      params.event.type === 'child_message' ||
      params.event.type === 'task_activity'
    ) {
      const gate = await gateDelegatedTaskCommunication({
        parent: params.parent,
        surface: params.parent.conversation.surface,
        requesterUserId: params.event.actingUserId ?? null,
        telemetryUserId: params.event.actingUserId ?? params.parent.sessionId,
        event: params.event,
      });
      if (gate.kind === 'skip') {
        return 'skipped';
      }
      taskCommunicationTriage = gate.hint;
    }
    const promptEvent: FastAgentParentEvent =
      params.event.type === 'task_settled'
        ? await withUnsharedTaskUpdates(params.event)
        : params.event;
    // A web settle must normally speak so the user sees an outcome; when
    // triage already relayed the task's closeout, it speaks only for news.
    const settleCloseoutAlreadyRelayed =
      params.event.type === 'task_settled' &&
      (params.event.status === RunStatus.Completed ||
        params.event.status === RunStatus.Idle) &&
      (await wasTaskCloseoutRelayed(params.event.runId));

    const humanFollowUp =
      params.event.type === 'human_follow_up' ? params.event : null;
    const delegatedTaskActor =
      params.event.type === 'child_message' ||
      params.event.type === 'task_activity' ||
      params.event.type === 'task_settled'
        ? await resolveDelegatedTaskActor(params.parent, params.event)
        : params.event.type === 'automation_triggered'
          ? await resolveAutomationCredentialActor(params.parent, params.event)
          : undefined;
    let parentTurn = await createFastAgentParentTurn({
      parent: params.parent,
      event: params.event,
      ...(humanFollowUp
        ? { actorUserId: humanFollowUp.userId }
        : params.event.type === 'scheduled_wakeup'
          ? { actorUserId: params.event.createdByUserId }
          : {}),
      onReplyPosted: () => {
        replyPosted = true;
      },
    });
    const prepareAutomationDestinationRoot = async (
      launchEvent: Extract<
        FastAgentParentEvent,
        { type: 'automation_triggered' }
      >,
    ) => {
      const conversation = await prepareFastAutomationDestinationRoot({
        event: launchEvent,
        sessionId: params.parent.sessionId,
        userId: parentTurn.userId,
        conversation: parentTurn.conversation,
      });
      parentTurn.conversation = conversation;
      return conversation;
    };
    if (
      params.event.type === 'automation_triggered' &&
      Boolean(params.event.launchCriteria?.trim() || params.event.runWhen)
    ) {
      const launchEvent = params.event;
      const baseAdapter = parentTurn.adapter;
      parentTurn = {
        ...parentTurn,
        adapter: {
          ...baseAdapter,
          evaluateAutomationLaunchCriteria: async ({
            findingsReport,
            rawToolResults,
          }) => {
            const dedupeKey = `fast-launch-gate:${launchEvent.eventId}`;
            const decideFromSaved = (
              result: Awaited<
                ReturnType<typeof getAutomationResultByDedupeKey>
              >,
            ) => ({
              decision:
                result?.launchCriteriaOutcome?.launchCriteria === 'skipped' ||
                result?.launchCriteriaOutcome?.runWhen === 'skipped'
                  ? ('stop' as const)
                  : ('continue' as const),
            });

            try {
              const existing = await getAutomationResultByDedupeKey(dedupeKey);
              if (existing) return decideFromSaved(existing);
            } catch (error) {
              console.warn(
                `[FastAutomation] Could not read prior launch decision for ${launchEvent.automationId}; continuing: ${error instanceof Error ? error.message : String(error)}`,
              );
              return { decision: 'continue' as const };
            }

            const recentResults = await listRecentCustomAutomationResults(
              launchEvent.automationId,
              5,
            ).catch((error) => {
              console.warn(
                `[FastAutomation] Could not load recent results for ${launchEvent.automationId}; continuing without them: ${error instanceof Error ? error.message : String(error)}`,
              );
              return [];
            });
            const evaluation = await evaluateCustomAutomationLaunchGate({
              automationId: launchEvent.automationId,
              automationPrompt: launchEvent.prompt,
              launchCriteria: launchEvent.launchCriteria ?? null,
              runWhen: launchEvent.runWhen ?? null,
              findingsReport,
              rawToolResults,
              recentResults,
              userId: parentTurn.userId,
            });

            try {
              const sourceSession = await getSessionForFastConversation(
                db,
                params.parent.sessionId,
              );
              const recorded = await recordCustomAutomationResult({
                automationId: launchEvent.automationId,
                userId: parentTurn.userId,
                ...(sourceSession ? { sourceSessionId: sourceSession.id } : {}),
                content: findingsReport.slice(0, 12_000),
                resultKind: 'outcome',
                dedupeKey,
                visibility: 'private',
                launchCriteriaSnapshot: {
                  ...(launchEvent.launchCriteria?.trim()
                    ? { launchCriteria: launchEvent.launchCriteria }
                    : {}),
                  ...(launchEvent.runWhen
                    ? { runWhen: launchEvent.runWhen }
                    : {}),
                },
                ...(evaluation.launchCriteriaAnswers ||
                evaluation.runWhenAnswers
                  ? {
                      launchCriteriaAnswers: {
                        ...(evaluation.launchCriteriaAnswers
                          ? evaluation.launchCriteriaAnswers
                          : {}),
                        ...(evaluation.runWhenAnswers
                          ? { runWhen: evaluation.runWhenAnswers }
                          : {}),
                      },
                    }
                  : {}),
                launchCriteriaOutcome: {
                  ...(evaluation.launchCriteriaOutcome
                    ? { launchCriteria: evaluation.launchCriteriaOutcome }
                    : {}),
                  ...(evaluation.runWhenOutcome
                    ? { runWhen: evaluation.runWhenOutcome }
                    : {}),
                },
              });
              const saved =
                recorded ?? (await getAutomationResultByDedupeKey(dedupeKey));
              if (!saved) throw new Error('Launch decision was not saved.');
              return decideFromSaved(saved);
            } catch (error) {
              console.warn(
                `[FastAutomation] Could not persist launch decision for ${launchEvent.automationId}; continuing: ${error instanceof Error ? error.message : String(error)}`,
              );
              return { decision: 'continue' as const };
            }
          },
          prepareAutomationLaunch: () =>
            prepareAutomationDestinationRoot(launchEvent),
        },
      };
    }
    if (
      params.event.type === 'automation_triggered' &&
      !parentTurn.adapter.prepareAutomationLaunch
    ) {
      const launchEvent = params.event;
      const baseAdapter = parentTurn.adapter;
      parentTurn = {
        ...parentTurn,
        adapter: {
          ...baseAdapter,
          prepareAutomationLaunch: () =>
            prepareAutomationDestinationRoot(launchEvent),
        },
      };
    }
    if (isFastAutomationReportEvent(params.event)) {
      const reportEvent = params.event;
      const automationId =
        reportEvent.type === 'automation_triggered'
          ? reportEvent.automationId
          : reportEvent.customAutomationId!;
      const baseAdapter = parentTurn.adapter;
      parentTurn = {
        ...parentTurn,
        adapter: {
          ...baseAdapter,
          launchTask: async (input) => {
            if (
              reportEvent.type === 'automation_triggered' &&
              reportEvent.targetKind &&
              !reportEvent.rootMessageId
            ) {
              await baseAdapter.prepareAutomationLaunch?.();
            }
            return baseAdapter.launchTask(input);
          },
          postReply: async (reply) => {
            if (reply.kickoff) return;
            if (
              reportEvent.type === 'automation_triggered' &&
              reportEvent.targetKind &&
              !reportEvent.rootMessageId &&
              (reply.purpose === 'closeout' ||
                reply.purpose === 'clarification')
            ) {
              await baseAdapter.prepareAutomationLaunch?.();
            }
            const posted = await baseAdapter.postReply(reply);
            if (
              reply.purpose !== 'closeout' &&
              reply.purpose !== 'clarification'
            ) {
              return posted;
            }

            const dedupeKey = `fast:${buildFastAutomationSuggestionEventId(reportEvent)}`;
            const sourceSession = await getSessionForFastConversation(
              db,
              params.parent.sessionId,
            );
            const result = await recordCustomAutomationResult({
              automationId,
              userId: parentTurn.userId,
              ...(reportEvent.type === 'task_settled'
                ? {
                    sourceTaskId: reportEvent.taskId,
                    sourceRunId: reportEvent.runId,
                  }
                : {}),
              ...(sourceSession ? { sourceSessionId: sourceSession.id } : {}),
              content: reply.message,
              resultKind:
                reply.purpose === 'clarification' ? 'input_request' : 'outcome',
              dedupeKey,
              visibility: await resolveCustomAutomationResultVisibility(
                automationId,
              ).catch(() => 'private' as const),
            }).catch(() => undefined);
            if (result) await enqueueAutomationResultPreparation(result.id);
            return posted;
          },
        },
      };
    }
    // A failed automation run always reaches its destination. The model
    // judges what a result is worth, but a broken automation must not stay
    // silent, so this closeout is fixed text rather than a model turn.
    if (
      params.event.type === 'task_settled' &&
      params.event.customAutomationId &&
      params.event.status === 'failed' &&
      parentTurn.conversation.surface !== 'automation'
    ) {
      await parentTurn.adapter.postReply({
        purpose: 'closeout',
        message: buildFastAutomationFailureReport(
          params.event,
          parentTurn.conversation.surface,
        ),
      });
      return 'delivered';
    }
    // The same base URL must reach both the config resolver and the broker:
    // the broker only injects its auth header on deployment-proxy URLs whose
    // origin matches its own apiBaseUrl, so a mismatched pair silently drops
    // every deployment MCP server from parent-event turns.
    const apiBaseUrl = resolveApiBaseUrl() ?? undefined;
    const voiceMode =
      params.event.type === 'scheduled_wakeup'
        ? await isFastAgentVoiceCallActive(params.parent.sessionId)
        : humanFollowUp?.voiceMode;
    // Only the own-task check reads this; other turns see triage per event.
    const taskCommunicationTriageEnabled =
      params.event.type === 'scheduled_wakeup' &&
      (await isTaskCommunicationTriageEnabled());
    await answerFastAgentQuestion({
      ...(humanFollowUp && parentTurn.conversation.surface === 'discord'
        ? {
            delegatedTaskInitiator: humanFollowUp.delegatedTaskInitiator,
            delegatedTaskVisibleInTranscript:
              humanFollowUp.delegatedTaskVisibleInTranscript,
          }
        : {}),
      question:
        humanFollowUp?.question ??
        `<platform_event>${JSON.stringify(promptEvent)}</platform_event>`,
      ...(humanFollowUp?.images ? { images: humanFollowUp.images } : {}),
      ...(humanFollowUp?.allowSilentAmbientReply === true &&
      !humanFollowUp.input &&
      !humanFollowUp.turnSource
        ? { allowSilentAmbientReply: true }
        : {}),
      ...(typeof humanFollowUp?.directedAtRoomote === 'boolean'
        ? { directedAtRoomote: humanFollowUp.directedAtRoomote }
        : {}),
      ...(humanFollowUp?.peerDirectedTurn === true
        ? { peerDirectedTurn: true }
        : {}),
      ...(humanFollowUp?.attachmentTexts
        ? { attachmentTexts: humanFollowUp.attachmentTexts }
        : {}),
      userId: humanFollowUp?.userId ?? parentTurn.userId,
      conversation: parentTurn.conversation,
      ...(parentTurn.canonicalConversation
        ? { canonicalConversation: parentTurn.canonicalConversation }
        : {}),
      currentMessageId:
        humanFollowUp?.currentMessageId ??
        buildEventClientMessageSeed(params.event),
      apiBaseUrl,
      signal: turnSignal,
      turnLockSignal: turnLock.signal,
      ...(humanFollowUp?.senderDisplayName
        ? { senderDisplayName: humanFollowUp.senderDisplayName }
        : {}),
      ...(humanFollowUp?.senderExternalId
        ? { senderExternalId: humanFollowUp.senderExternalId }
        : {}),
      ...(humanFollowUp?.agentContext
        ? { currentMessageAgentContext: humanFollowUp.agentContext }
        : {}),
      ...(humanFollowUp?.activeTasks?.length
        ? {
            activeTasks: humanFollowUp.activeTasks.map((task) => ({
              taskId: task.taskId,
              ...(task.title ? { title: task.title } : {}),
              ...(task.status ? { status: task.status as RunStatus } : {}),
            })),
          }
        : {}),
      // A durable human row can carry a reaction or a platform event that
      // was admitted through the human path; a resumed run keeps that
      // framing rather than reading the event text as a typed message.
      turnSource:
        humanFollowUp?.turnSource ??
        (humanFollowUp ? 'human' : 'platform_event'),
      ...(humanFollowUp?.input ? { input: humanFollowUp.input } : {}),
      ...(humanFollowUp?.setupSession ? { setupSession: true } : {}),
      ...(voiceMode ? { voiceMode: true } : {}),
      ...(humanFollowUp?.setupContext
        ? { setupSnapshot: humanFollowUp.setupContext.setupSnapshot }
        : {}),
      ...(humanFollowUp
        ? { currentDurableHumanFollowUpEventId: humanFollowUp.eventId }
        : {}),
      ...(params.resumedAfterInterruption
        ? { resumedAfterInterruption: true }
        : {}),
      ...(params.resumedAfterInferenceRetry
        ? { resumedAfterInferenceRetry: true }
        : {}),
      ...(params.durableAdmission
        ? { durableAdmission: params.durableAdmission }
        : {}),
      platformEventHandling:
        params.event.type === 'pull_request_feedback' ||
        params.event.type === 'pull_request_conflict_detected' ||
        params.event.type === 'task_turn_provider_error' ||
        params.event.type === 'task_model_fallback'
          ? 'present_only'
          : 'default',
      platformEventVisibility:
        humanFollowUp?.platformEventVisibility ??
        (params.event.type === 'pull_request_feedback' ||
        params.event.type === 'pull_request_conflict_detected' ||
        params.event.type === 'task_turn_provider_error' ||
        params.event.type === 'task_model_fallback' ||
        (params.event.type === 'task_settled' &&
          params.parent.conversation.surface === 'web' &&
          !settleCloseoutAlreadyRelayed) ||
        (params.event.type === 'scheduled_wakeup' &&
          params.event.reportPolicy === 'always')
          ? 'required'
          : 'optional'),
      platformEventKind:
        humanFollowUp?.platformEventKind ??
        (params.event.type === 'automation_triggered'
          ? 'automation'
          : params.event.type === 'scheduled_wakeup'
            ? 'scheduled_wakeup'
            : 'delegated_task'),
      automationLaunchCriteriaRequired:
        params.event.type === 'automation_triggered' &&
        Boolean(params.event.launchCriteria?.trim() || params.event.runWhen),
      automationLaunchRootRequired:
        params.event.type === 'automation_triggered' &&
        params.event.targetKind === 'telegram_user',
      ...(params.event.type === 'child_message' && params.event.admittedAtMs
        ? { platformEventTimestampMs: params.event.admittedAtMs }
        : {}),
      automationReport:
        params.event.type === 'task_settled' &&
        Boolean(params.event.customAutomationId),
      ...(taskCommunicationTriage ? { taskCommunicationTriage } : {}),
      ...(taskCommunicationTriageEnabled
        ? { taskCommunicationTriageEnabled: true }
        : {}),
      ...(delegatedTaskActor?.userId
        ? {
            serviceCredentialPlatformActorUserId: delegatedTaskActor.userId,
          }
        : {}),
      ...(delegatedTaskActor?.denialReason
        ? {
            serviceCredentialPlatformDenialReason:
              delegatedTaskActor.denialReason,
          }
        : {}),
      ...(params.event.type === 'child_message' &&
      params.event.imageArtifactIds?.length
        ? { defaultImageArtifactIds: params.event.imageArtifactIds }
        : {}),
      ...(params.event.type === 'child_message' && params.event.charts?.length
        ? { defaultCharts: params.event.charts }
        : {}),
      ...(params.event.type === 'pull_request_feedback' &&
      params.event.reviewActionDeliveryId &&
      params.event.suggestedActionQuestion
        ? {
            platformEventTranscriptPayload: {
              prReviewAction: {
                deliveryId: params.event.reviewActionDeliveryId,
                question: params.event.suggestedActionQuestion,
                status: 'pending',
              },
            },
          }
        : {}),
      adapter: {
        createArtifact: buildFastAgentArtifactCreator(params.parent.sessionId),
        ...parentTurn.adapter,
        launchTask: parentTurn.adapter.launchTask,
        ...(humanFollowUp?.setupContext
          ? buildFastAgentSetupAdapter(humanFollowUp.setupContext, {
              setupSession: humanFollowUp.setupSession === true,
              ...(params.onSetupIntegrationDiscoveryCompleted
                ? {
                    onIntegrationDiscoveryCompleted:
                      params.onSetupIntegrationDiscoveryCompleted,
                  }
                : {}),
            })
          : {}),
        ...(wakeupGuard
          ? {
              onWakeupCancelled: wakeupGuard.onWakeupCancelled,
              postReply: wakeupGuard.guardPostReply(
                parentTurn.adapter.postReply,
              ),
            }
          : {}),
        resolveMcpServerConfigs: () =>
          resolveUserMcpServerConfigs({
            userId: parentTurn.userId,
            apiBaseUrl,
            includeRoomoteMemberTools: true,
          }),
        ...(params.retryTaskStart
          ? { retryTaskStart: params.retryTaskStart }
          : {}),
        ...(params.requestDurableResume
          ? { requestDurableResume: params.requestDurableResume }
          : {}),
        ...(params.requestDurableRetry
          ? { requestDurableRetry: params.requestDurableRetry }
          : {}),
      },
    });
    if (
      taskCommunicationTriage &&
      replyPosted &&
      params.event.type === 'child_message' &&
      params.event.purpose === 'closeout'
    ) {
      await markTaskCloseoutRelayed(params.event.runId);
    }
    return 'delivered';
  } catch (error) {
    if (error instanceof FastAgentParentEventDeliveryError) {
      throw error;
    }
    throw new FastAgentParentEventDeliveryError(
      error instanceof Error ? error.message : String(error),
      { cause: error, replyPosted },
    );
  }
}
