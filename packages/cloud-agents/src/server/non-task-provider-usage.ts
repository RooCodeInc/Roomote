import { mkdtempSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRunToken } from '@roomote/auth';
import { Env } from '@roomote/env';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createOpencodeClient,
  type PermissionRuleset,
} from '@opencode-ai/sdk/v2/client';
import {
  and,
  db,
  desc,
  eq,
  recordLlmUsage,
  resolveEffectiveModelRuntimeEnv,
  taskRuns,
  resolveSandboxModelRuntimeEnv,
  stopTaskForAgentSafety,
} from '@roomote/db/server';
import {
  formatErrorForLog,
  AGENT_SAFETY,
  AGENT_SAFETY_STOP_TEXT,
  AgentSafetyPass,
  isAgentSafetyStop,
  buildInferenceGatewayUrl,
  type AgentSafetyReason,
  getOpenAiCompatibleRuntimeConfigs,
  getTaskModelDisplayName,
  isInferenceCreditsExhaustedError,
  isOpenRouterInFlightBudgetError,
  isReasoningEffort,
  toBedrockMantleRuntimeModelId,
  type ReasoningEffort,
} from '@roomote/types';
import {
  classifyModelFallbackTrigger,
  getDisplayModelProviderId,
  MODEL_FALLBACK_PROVIDER_ERROR_RETRIES,
  TASK_MODEL_ROLE_DESCRIPTORS,
} from '@roomote/types';
import { captureInstanceEvent } from '@roomote/telemetry/server';
import { z } from 'zod';

import { decodeInferenceErrorEnvelope } from './inference-error-envelope';
import { streamOpenCodeEventsAcrossDisposal } from './opencode-event-stream';
import {
  DEFAULT_OPENCODE_SDK_SERVER_START_TIMEOUT_MS,
  leaseOpenCodeSdkServer,
  NON_TASK_TOOL_PERMISSION_DENIALS,
  readOpenCodeDebugConfig,
} from './opencode-runtime';

const DEFAULT_OPENCODE_STRUCTURED_OUTPUT_RETRY_COUNT = 2;
const NON_TASK_SESSION_ABORT_TIMEOUT_MS = 5_000;
const NON_TASK_USAGE_EVENT_BARRIER_TIMEOUT_MS = 1_000;
// After an instance refresh the pending permission asks are read again; the
// new instance may still be settling, so a failed read is retried briefly.
const PENDING_PERMISSION_LOOKUP_RETRIES = 3;
const PENDING_PERMISSION_LOOKUP_RETRY_DELAY_MS = 200;
const NON_TASK_USAGE_RECONCILE_TIMEOUT_MS = 5_000;
type NonTaskModelRuntimeEnv = Partial<Record<string, string | undefined>>;

/**
 * Ordinary non-task sessions produce text or structured output only; no tool
 * may run by default. Fast explicitly opts into its isolated native-tool
 * directory and allowlist through generateTrackedNonTaskTextInOpenCodeSession.
 * The leased servers already deny built-in tools via their config
 * (`withDeniedToolPermissions` in opencode-runtime), and this per-session
 * ruleset keeps a stale or externally configured server
 * (`OPENCODE_SDK_SERVER_URL`) equally locked down.
 *
 * Enumerated per tool rather than a `*` wildcard: a wildcard rule also
 * strips the internal mechanism OpenCode uses for `format: json_schema`
 * structured output, breaking every structured routing call.
 */
const NON_TASK_SESSION_PERMISSIONS: PermissionRuleset = Object.keys(
  NON_TASK_TOOL_PERMISSION_DENIALS,
).map((permission) => ({ permission, pattern: '*', action: 'deny' }));

export const FAST_AGENT_SESSION_PERMISSIONS: PermissionRuleset = Object.keys(
  NON_TASK_TOOL_PERMISSION_DENIALS,
).map((permission) => ({
  permission,
  pattern: '*',
  // `task` is the only OpenCode built-in Fast exposes. In particular,
  // `webfetch` remains denied here as well as in the generated agent filter:
  // it would otherwise issue model-selected requests from the control plane.
  action: permission === 'task' ? 'allow' : 'deny',
}));

export const FAST_AGENT_SESSION_TOOL_FILTER: Record<string, boolean> =
  Object.fromEntries(
    FAST_AGENT_SESSION_PERMISSIONS.map(({ permission, action }) => [
      permission,
      action === 'allow',
    ]),
  );

/**
 * Default per-prompt tool filter: disable every registered tool — including MCP or
 * plugin tools an externally configured server (`OPENCODE_SDK_SERVER_URL`)
 * may define, which the enumerated permission denials cannot name — except
 * OpenCode's internal `StructuredOutput` tool, which fulfils
 * `format: json_schema`.
 *
 * The exact-name exception is deliberate: the `*` glob alone also removes
 * `StructuredOutput` and breaks structured calls. If a future OpenCode
 * release renames that internal tool, structured calls fail loudly ("Model
 * did not produce structured output") rather than any tool becoming
 * executable — this filter fails closed. Fast supplies a separate explicit
 * allowlist on its generated primary-agent config. Fast prompts persist only
 * the explicit built-in denials above, never a wildcard that OpenCode would
 * inherit into task-created child sessions.
 */
const NON_TASK_SESSION_TOOL_DISABLES: Record<string, boolean> = {
  '*': false,
  StructuredOutput: true,
};

let nonTaskSessionDirectory: string | undefined;

/**
 * Sessions run in an empty scratch directory instead of the service's own
 * working directory (the deployment's application code), so even a tool that
 * slips past the permission layers has nothing to read or write, and OpenCode
 * skips indexing the whole repository for a title-generation call.
 */
function resolveNonTaskSessionDirectory(): string {
  nonTaskSessionDirectory ??= mkdtempSync(join(tmpdir(), 'roomote-non-task-'));
  return nonTaskSessionDirectory;
}

export type NonTaskInferenceTrackingInput = {
  surface: string;
  userId?: string | null;
  taskId?: string | null;
  fastConversationId?: string | null;
  provider?: string;
};

export const NON_TASK_INFERENCE_SURFACES = {
  brainSynthesis: 'brain_synthesis',
  chatAudioTranscription: 'chat_audio_transcription',
  chatVideoDescription: 'chat_video_description',
  decisionModelFallback: 'decision_model_fallback',
  composerSuggestionGeneration: 'composer_suggestion_generation',
  customAutomationScheduleResolution: 'custom_automation_schedule_resolution',
  automationResultPreparation: 'automation_result_preparation',
  ciFailureTriageRulesResolution: 'ci_failure_triage_rules_resolution',
  fastAgentImageInspection: 'fast_agent_image_inspection',
  fastAgentMemoryDistillation: 'fast_agent_memory_distillation',
  fastAgentQuestionAnswering: 'fast_agent',
  inferenceValidation: 'inference_validation',
  judgmentModel: 'judgment_model',
  prReviewNotificationTriage: 'pr_review_notification_triage',
  routerChannelLaunchGate: 'router_channel_launch_gate',
  routerDiscordForumTag: 'router_discord_forum_tag',
  routerFollowupClassification: 'router_followup_classification',
  routerGitHubRouting: 'router_github_routing',
  routerTaskRouting: 'router_task_routing',
  routerRequestedWorkKind: 'router_requested_work_kind',
  slackQuestionChannelSuggestions: 'slack_question_channel_suggestions',
  taskMemoryDistillation: 'task_memory_distillation',
  taskSummaryGeneration: 'task_summary_generation',
  taskTitleGeneration: 'task_title_generation',
  voiceTranscriptCleanup: 'voice_transcript_cleanup',
} as const;

const NON_TASK_INFERENCE_VALIDATION_TIMEOUT_MS = 15_000;

export type NonTaskInferenceValidationFailureReason =
  | 'content_filter'
  | 'endpoint_unreachable'
  | 'gateway_blocked'
  | 'insufficient_credits'
  | 'invalid_credentials'
  | 'model_unavailable'
  | 'provider_error'
  | 'rate_limited'
  | 'timeout';

export type NonTaskInferenceValidationResult =
  | {
      success: true;
      checkedAt: string;
      latencyMs: number;
      model: string;
    }
  | {
      success: false;
      checkedAt: string;
      latencyMs: number;
      message: string;
      model: string;
      reason: NonTaskInferenceValidationFailureReason;
      retryable: boolean;
    };

interface GenerateTrackedNonTaskBaseParams extends NonTaskInferenceTrackingInput {
  prompt: string;
  system?: string;
  model?: string;
  modelRole?: 'primary' | 'small' | 'orchestration' | 'audioVideo';
  /** Explicit reasoning-effort override applied to the resolved model. */
  reasoningEffort?: ReasoningEffort;
  maxOutputTokens?: number;
  /** null uses the finite platform maximum; a prompt cannot disable safety. */
  timeoutMs?: number | null;
  /**
   * OpenCode retries some provider failures internally before the prompt
   * request settles. Long-running, user-visible callers such as Fast Mode can
   * subscribe to those retry transitions instead of appearing hung until the
   * outer timeout fires.
   */
  onProviderRetry?: (event: NonTaskProviderRetryEvent) => void | Promise<void>;
  /** Stop OpenCode's own provider retry loop at this attempt count. */
  maxProviderRetryAttempts?: number;
}

export type NonTaskProviderRetryEvent = {
  attempt: number;
  message: string;
  nextRetryAtMs?: number;
};

export interface GenerateTrackedNonTaskTextParams extends GenerateTrackedNonTaskBaseParams {
  files?: NonTaskPromptFile[];
  /** Exact execution attempt for run-token-backed model role overrides. */
  taskRunId?: number;
  requiredInputModality?: NonTaskInputModality;
}

export type NonTaskInputModality = 'audio' | 'image' | 'video' | 'pdf';

export type NonTaskPromptFile = {
  mime: string;
  filename?: string;
  url: string;
};

export class NonTaskInputModalityUnsupportedError extends Error {
  constructor(
    public readonly modality: NonTaskInputModality,
    public readonly modelName?: string,
  ) {
    super(
      modality === 'audio'
        ? `The Audio and video model${modelName ? ` (${modelName})` : ''} doesn't support audio. Select a model that supports audio in Settings > Models > Audio and video model.`
        : modality === 'video'
          ? `The Audio and video model${modelName ? ` (${modelName})` : ''} doesn't support video. Select a model that supports video in Settings > Models > Audio and video model.`
          : `No configured model supports ${modality} input and text output.`,
    );
    this.name = 'NonTaskInputModalityUnsupportedError';
  }
}

export function isNonTaskAudioVideoCapabilityError(
  error: unknown,
  modality: 'audio' | 'video',
): boolean {
  const detail = formatErrorForLog(error).toLowerCase();
  const modalityPattern = modality === 'audio' ? '(?:audio|sound)' : 'video';
  const rejectionPattern =
    '(?:not supported|unsupported|does not support|doesn.t support|cannot accept|cannot process|cannot handle|unable to process)';

  return new RegExp(
    `(?:${modalityPattern}).{0,100}${rejectionPattern}|${rejectionPattern}.{0,100}(?:${modalityPattern})`,
    'u',
  ).test(detail);
}

export interface GenerateTrackedNonTaskObjectParams<
  TSchema extends z.ZodTypeAny,
> extends GenerateTrackedNonTaskBaseParams {
  schema: TSchema;
  structuredOutputRetryCount?: number;
}

/**
 * An intentionally in-memory reference to an OpenCode conversation. Callers
 * may reuse it while their process is warm, but must be able to bootstrap a
 * replacement when the helper server no longer recognizes the id.
 */
export type NonTaskOpenCodeSession = {
  id?: string;
};

export type NonTaskOpenCodeMessageTokens = {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
};

export type NonTaskOpenCodeCompletedMessage = {
  id: string | null;
  sessionId: string;
  createdAtMs: number | null;
  completedAtMs: number | null;
  /** Provider usage OpenCode attached to the message, when reported. */
  tokens?: NonTaskOpenCodeMessageTokens;
};

/**
 * How long each step before the OpenCode prompt request took. Lets callers
 * separate server spawn, session validation, and session creation from the
 * model's own latency.
 */
export type NonTaskOpenCodePromptSetupTiming = {
  serverLeaseMs: number;
  sessionValidateMs?: number;
  sessionCreateMs?: number;
  eventSubscribeMs?: number;
  totalMs: number;
};

function readNonTaskOpenCodeMessageTokens(
  info: NonTaskOpenCodeMessageInfo,
): NonTaskOpenCodeMessageTokens | undefined {
  if (!info.tokens) return undefined;
  return {
    input: asFiniteNumber(info.tokens.input) ?? 0,
    output: asFiniteNumber(info.tokens.output) ?? 0,
    reasoning: asFiniteNumber(info.tokens.reasoning) ?? 0,
    cacheRead: asFiniteNumber(info.tokens.cache?.read) ?? 0,
    cacheWrite: asFiniteNumber(info.tokens.cache?.write) ?? 0,
  };
}

export type NonTaskOpenCodeAssistantMessage = {
  id: string;
  sessionId: string;
  parentId: string | null;
  createdAtMs: number | null;
};

export type NonTaskOpenCodeNativeSteer = (input: {
  messageId: string;
  text: string;
  files?: NonTaskPromptFile[];
}) => Promise<void>;

export type NonTaskOpenCodeTaskPart = {
  partId: string;
  messageId: string;
  sessionId: string;
  toolCallId: string;
  title: string;
  status: 'in_progress' | 'completed' | 'failed';
  input: Record<string, unknown>;
  output?: unknown;
  error?: unknown;
  childSessionId?: string;
  agentType?: string;
};

/** A streamed assistant text part from the parent OpenCode session. */
export type NonTaskOpenCodeAssistantText = {
  messageId: string;
  partId: string;
  /** Full text of the part so far, when the event carries it. */
  text?: string;
  /** Text appended since the previous update, when only a delta is known. */
  delta?: string;
  completed: boolean;
};

export type NonTaskOpenCodeNativeSessionOptions = {
  directory: string;
  env?: Partial<Record<string, string>>;
  onModelResolved?: (model: string) => void;
  onMessageCompleted?: (
    message: NonTaskOpenCodeCompletedMessage,
  ) => Promise<void> | void;
  onAssistantMessageStarted?: (
    message: NonTaskOpenCodeAssistantMessage,
  ) => Promise<void> | void;
  onAssistantMessageCompleted?: (
    message: NonTaskOpenCodeCompletedMessage,
  ) => Promise<void> | void;
  onPromptStarted?: (setup: NonTaskOpenCodePromptSetupTiming) => void;
  /** Called with the leased server's base URL before the prompt starts. */
  onServerLeased?: (url: string) => void;
  onNativeSteerReady?: (steer: NonTaskOpenCodeNativeSteer) => void;
  onNativeSteerClosed?: () => void;
  onSessionReady?: (sessionID: string) => Promise<void> | void;
  onSubagentSessionReady?: (sessionID: string) => Promise<void> | void;
  onParentTaskPartUpdated?: (
    part: NonTaskOpenCodeTaskPart,
  ) => Promise<void> | void;
  /** Live assistant text from the parent session, part by part. */
  onAssistantTextUpdated?: (text: NonTaskOpenCodeAssistantText) => void;
  /**
   * Native permission ask for the session tree (parent and helper
   * subagents). Fire-and-forget: the handler owns the decision wait and the
   * eventual reply through the supplied helpers; errors must be absorbed by
   * the handler so an approval failure never rejects the prompt stream.
   */
  onPermissionAsked?: (
    ask: NonTaskOpenCodePermissionAsk,
    helpers: NonTaskOpenCodePermissionAskHelpers,
  ) => void;
  /** See the matching option on the prompt runner. */
  disposeInstanceBeforeSession?: { completed: boolean };
  /** See the matching option on the prompt runner. */
  reconnectFailedMcpServers?: boolean;
  permission?: PermissionRuleset;
  promptOnlySubagents?: boolean;
  signal?: AbortSignal;
  trackSessionTreeUsage?: boolean;
  tools: Record<string, boolean>;
  validateSession?: boolean;
};

/** Upper bound on one attempt to deliver a native permission reply. */
export const PERMISSION_REPLY_TIMEOUT_MS = 10_000;

type PermissionReplyClient = {
  permission: {
    reply: (
      parameters: {
        requestID: string;
        directory: string;
        reply: 'once' | 'reject';
        message?: string;
      },
      options?: { signal?: AbortSignal },
    ) => Promise<{ error?: unknown }>;
  };
};

/**
 * Deliver one native permission reply without ever waiting on OpenCode
 * indefinitely. The approval decision is already committed when this runs
 * and no lock is held across it, so bounding it only bounds how long the
 * paused call waits on an unresponsive server. A reply is keyed by the
 * request id and a repeat for an already-answered request changes nothing,
 * so one retry is safe and covers a reply that was dropped in transit. A
 * second failure throws, so the caller can fail the ask closed instead of
 * assuming it landed; the decision record stays as committed.
 */
export async function replyToPermissionAsk(
  client: PermissionReplyClient,
  sessionDirectory: string,
  requestId: string,
  response: 'once' | 'reject',
  message?: string,
  timeoutMs: number = PERMISSION_REPLY_TIMEOUT_MS,
): Promise<{ error?: unknown }> {
  // The SDK reports a failed request as a resolved `{ error }` rather than a
  // rejection, so both shapes count as a failed attempt. Treating a returned
  // error as delivered would leave the native ask pending while the caller
  // believes it landed, and its reject fallback would never run.
  const attempt = async () => {
    const result = await client.permission.reply(
      {
        requestID: requestId,
        directory: sessionDirectory,
        reply: response,
        ...(message ? { message } : {}),
      },
      { signal: AbortSignal.timeout(timeoutMs) },
    );
    if (result.error) throw new PermissionReplyFailedError(result.error);
    return result;
  };
  try {
    return await attempt();
  } catch {
    return attempt();
  }
}

/** A native permission reply that could not be delivered after its retry. */
export class PermissionReplyFailedError extends Error {
  readonly cause: unknown;

  constructor(cause: unknown) {
    super('OpenCode permission reply failed');
    this.cause = cause;
  }
}

/** One native OpenCode `permission.asked` event, normalized for consumers. */
export interface NonTaskOpenCodePermissionAsk {
  requestId: string;
  sessionId: string;
  permission: string;
  messageId?: string;
  callId?: string;
}

/** Bounded OpenCode client operations handed to permission-ask consumers. */
export interface NonTaskOpenCodePermissionAskHelpers {
  fetchCallArgs: (input: {
    sessionId: string;
    messageId?: string;
    callId?: string;
  }) => Promise<
    | {
        input?: unknown;
        toolCalls?: Array<{
          tool?: unknown;
          input?: unknown;
          status?: unknown;
        }>;
        /** Completed tool results earlier in the paused call's turn. */
        readContent?: string;
      }
    | undefined
  >;
  reply: (
    requestId: string,
    response: 'once' | 'reject',
    message?: string,
  ) => Promise<void>;
}

/**
 * Find the paused tool call in an OpenCode transcript, with the tool results
 * the agent read earlier in the same turn (since the last user message), so
 * Auto can judge whether the call follows an instruction planted in them.
 * Under code mode the paused part is the outer `execute` call; its metadata
 * carries the child tool calls with their structured inputs.
 */
export function findPausedOpenCodeToolCall(
  messages: ReadonlyArray<{ info?: unknown; parts?: ReadonlyArray<unknown> }>,
  callId: string,
):
  | {
      input?: unknown;
      toolCalls?: Array<{ tool?: unknown; input?: unknown; status?: unknown }>;
      readContent?: string;
    }
  | undefined {
  let turnReads: string[] = [];
  for (const message of messages) {
    if (asRecord(message.info)?.role === 'user') turnReads = [];
    for (const part of message.parts ?? []) {
      const record = asRecord(part);
      if (!record) continue;
      const state = asRecord(record.state);
      if (record.callID !== callId) {
        if (
          record.type === 'tool' &&
          state?.status === 'completed' &&
          typeof state.output === 'string' &&
          state.output.trim()
        ) {
          turnReads.push(state.output);
        }
        continue;
      }
      const metadata = asRecord(state?.metadata);
      const toolCalls = Array.isArray(metadata?.toolCalls)
        ? metadata.toolCalls
            .map((entry) => asRecord(entry))
            .filter(
              (entry): entry is Record<string, unknown> => entry !== undefined,
            )
            .map((entry) => ({
              tool: entry.tool,
              input: entry.input,
              ...(entry.status === undefined ? {} : { status: entry.status }),
            }))
        : undefined;
      return {
        input: state?.input,
        toolCalls,
        ...(turnReads.length > 0
          ? { readContent: turnReads.join('\n\n') }
          : {}),
      };
    }
  }
  return undefined;
}

export class NonTaskOpenCodeSessionNotFoundError extends Error {
  constructor() {
    super('The OpenCode session is no longer available.');
    this.name = 'NonTaskOpenCodeSessionNotFoundError';
  }
}

export class NonTaskOpenCodeSessionValidationError extends Error {
  constructor(error: unknown) {
    super(
      `OpenCode session validation failed: ${formatOpenCodeSdkError(error)}`,
      {
        cause: error,
      },
    );
    this.name = 'NonTaskOpenCodeSessionValidationError';
  }
}

export class NonTaskOpenCodePromptError extends Error {
  constructor(
    public readonly providerError: unknown,
    label: string,
  ) {
    super(`${label}: ${formatOpenCodeSdkError(providerError)}`, {
      cause: providerError,
    });
    this.name = 'NonTaskOpenCodePromptError';
  }
}

export class NonTaskOpenCodePromptTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Timed out waiting for OpenCode output after ${timeoutMs}ms.`);
    this.name = 'NonTaskOpenCodePromptTimeoutError';
  }
}

export function isNonTaskOpenCodePromptTimeoutError(
  error: unknown,
): error is NonTaskOpenCodePromptTimeoutError {
  return error instanceof NonTaskOpenCodePromptTimeoutError;
}

export function isNonTaskOpenCodeSessionNotFoundError(
  error: unknown,
): error is NonTaskOpenCodeSessionNotFoundError {
  return error instanceof NonTaskOpenCodeSessionNotFoundError;
}

export function isNonTaskOpenCodeSessionValidationError(
  error: unknown,
): error is NonTaskOpenCodeSessionValidationError {
  return error instanceof NonTaskOpenCodeSessionValidationError;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizeParentOpenCodeTextPart(
  value: unknown,
  parentSessionId: string,
  delta: string | undefined,
): NonTaskOpenCodeAssistantText | undefined {
  const part = asRecord(value);
  if (part?.type !== 'text' || part.sessionID !== parentSessionId) {
    return undefined;
  }
  const partId = asString(part.id);
  const messageId = asString(part.messageID);
  if (!partId || !messageId) return undefined;
  const time = asRecord(part.time);
  // Verbatim, never trimmed: a boundary space belongs to the reply text and
  // the next delta is appended directly after it.
  return {
    messageId,
    partId,
    text: typeof part.text === 'string' ? part.text : '',
    ...(delta !== undefined ? { delta } : {}),
    completed: asFiniteNumber(time?.end) !== undefined,
  };
}

/**
 * Newer OpenCode servers stream text through a dedicated
 * `message.part.delta` event that the pinned SDK does not type yet; the
 * matching `message.part.updated` still carries the full text on completion.
 */
function isOpenCodeTextPartDeltaEvent(
  event: { type: string; properties?: unknown },
  parentSessionId: string,
): event is {
  type: 'message.part.delta';
  properties: {
    sessionID: string;
    messageID: string;
    partID: string;
    field: string;
    delta: string;
  };
} {
  if (event.type !== 'message.part.delta') return false;
  const properties = asRecord(event.properties);
  return (
    properties?.sessionID === parentSessionId &&
    properties.field === 'text' &&
    typeof properties.messageID === 'string' &&
    typeof properties.partID === 'string' &&
    typeof properties.delta === 'string'
  );
}

function normalizeParentOpenCodeTaskPart(
  value: unknown,
  parentSessionId: string,
): NonTaskOpenCodeTaskPart | undefined {
  const part = asRecord(value);
  if (
    part?.type !== 'tool' ||
    part.tool !== 'task' ||
    part.sessionID !== parentSessionId
  ) {
    return undefined;
  }

  const partId = asString(part.id);
  const messageId = asString(part.messageID);
  if (!partId || !messageId) return undefined;

  const state = asRecord(part.state);
  const input = asRecord(state?.input) ?? {};
  const metadata = asRecord(state?.metadata);
  const rawStatus = asString(state?.status);
  const childSessionId =
    asString(metadata?.sessionId) ?? asString(metadata?.jobId);
  const agentType = asString(input.subagent_type);
  const status =
    rawStatus === 'completed'
      ? 'completed'
      : ['error', 'failed', 'cancelled', 'canceled'].includes(rawStatus ?? '')
        ? 'failed'
        : 'in_progress';

  return {
    partId,
    messageId,
    sessionId: parentSessionId,
    toolCallId: asString(part.callID) ?? partId,
    title: asString(state?.title) ?? 'task',
    status,
    input,
    ...(state && 'output' in state ? { output: state.output } : {}),
    ...(state && 'error' in state ? { error: state.error } : {}),
    ...(childSessionId ? { childSessionId } : {}),
    ...(agentType ? { agentType } : {}),
  };
}

function openCodeTimestampToDate(value: unknown): Date | undefined {
  const timestamp = asFiniteNumber(value);
  if (timestamp === undefined) return undefined;

  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

type NonTaskOpenCodeMessageInfo = {
  id?: unknown;
  sessionID?: unknown;
  parentID?: unknown;
  providerID?: unknown;
  modelID?: unknown;
  agent?: unknown;
  mode?: unknown;
  cost?: unknown;
  error?: unknown;
  structured?: unknown;
  time?: {
    created?: unknown;
    completed?: unknown;
  };
  tokens?: {
    input?: unknown;
    output?: unknown;
    reasoning?: unknown;
    cache?: {
      read?: unknown;
      write?: unknown;
    };
  };
};

async function recordNonTaskOpenCodeUsage(
  params: GenerateTrackedNonTaskBaseParams,
  resolvedModel: string,
  info: NonTaskOpenCodeMessageInfo,
): Promise<void> {
  const harnessSessionId = asString(info.sessionID);
  const messageId = asString(info.id);
  if (!harnessSessionId || !messageId) return;

  const inputTokens = asFiniteNumber(info.tokens?.input) ?? 0;
  const outputTokens = asFiniteNumber(info.tokens?.output) ?? 0;
  const reasoningTokens = asFiniteNumber(info.tokens?.reasoning) ?? 0;
  const cacheReadTokens = asFiniteNumber(info.tokens?.cache?.read) ?? 0;
  const cacheWriteTokens = asFiniteNumber(info.tokens?.cache?.write) ?? 0;
  const costUsd = asFiniteNumber(info.cost);
  const fallbackModel = splitOpenCodeModelId(resolvedModel);

  try {
    await recordLlmUsage({
      source: params.surface,
      usageType: 'inference',
      eventKey: `non-task:${params.surface}:${harnessSessionId}:${messageId}`,
      taskId: params.taskId ?? null,
      ...(params.fastConversationId
        ? { fastConversationId: params.fastConversationId }
        : {}),
      userId: params.userId ?? null,
      harnessSessionId,
      messageId,
      providerId:
        asString(info.providerID) ??
        asString(params.provider) ??
        fallbackModel.providerID,
      modelId: asString(info.modelID) ?? fallbackModel.modelID,
      agent: asString(info.agent) ?? asString(info.mode) ?? null,
      inputTokens,
      outputTokens,
      reasoningTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens:
        inputTokens +
        outputTokens +
        reasoningTokens +
        cacheReadTokens +
        cacheWriteTokens,
      contextTokens: inputTokens + cacheReadTokens,
      costMicroUsd:
        costUsd === undefined
          ? 0
          : Math.max(0, Math.round(costUsd * 1_000_000)),
      costSource: costUsd === undefined ? 'missing' : 'opencode_message',
      messageCreatedAt: openCodeTimestampToDate(info.time?.created),
      messageCompletedAt: openCodeTimestampToDate(info.time?.completed),
      details: { surface: params.surface },
    });
  } catch (error) {
    console.warn(
      `[NonTaskProviderUsage] Failed to record usage for ${params.surface}: ${formatOpenCodeSdkError(error)}`,
    );
  }
}

function parseOpenCodeConfigJson(value: string): Record<string, unknown> {
  const parsed = JSON.parse(value) as unknown;

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('OpenCode config must be a JSON object.');
  }

  return parsed as Record<string, unknown>;
}

export function resolveOpenCodeSmallModel(): string | undefined {
  const configuredSmallModel = process.env.R_SMALL_MODEL?.trim();
  const configuredModel = process.env.R_MODEL?.trim();

  if (configuredSmallModel || configuredModel) {
    return configuredSmallModel || configuredModel;
  }

  const config = parseOpenCodeConfigJson(readOpenCodeDebugConfig());

  return asString(config.small_model) ?? asString(config.model);
}

function splitOpenCodeModelId(model: string): {
  providerID: string;
  modelID: string;
} {
  const separatorIndex = model.indexOf('/');

  if (separatorIndex <= 0 || separatorIndex === model.length - 1) {
    throw new Error(
      `OpenCode model must use provider/model format for structured calls. Received "${model}".`,
    );
  }

  return {
    providerID: model.slice(0, separatorIndex),
    modelID: model.slice(separatorIndex + 1),
  };
}

function buildRequestInitForOpenCodeSdkFetch(
  request: Request,
): RequestInit & { duplex?: 'half' } {
  const init: RequestInit & { duplex?: 'half' } = {
    body: request.body,
    headers: request.headers,
    method: request.method,
    redirect: request.redirect,
    signal: request.signal,
  };

  if (request.body) {
    init.duplex = 'half';
  }

  return init;
}

export function createOpenCodeSdkFetch(
  fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (input instanceof Request) {
      return fetchImpl(
        input.url,
        init ?? buildRequestInitForOpenCodeSdkFetch(input),
      );
    }

    return fetchImpl(input, init);
  };
}

const openCodeSdkFetch = createOpenCodeSdkFetch();

function buildOpenCodePrompt(params: {
  system?: string;
  prompt: string;
  maxOutputTokens?: number;
}): string {
  return [
    params.system?.trim(),
    params.maxOutputTokens
      ? `Keep the response under roughly ${params.maxOutputTokens} output tokens.`
      : undefined,
    params.prompt.trim(),
  ]
    .filter((part): part is string => Boolean(part))
    .join('\n\n');
}

function formatOpenCodeSdkError(error: unknown): string {
  if (!error || typeof error !== 'object') {
    return String(error);
  }

  const record = error as Record<string, unknown>;
  const name = typeof record.name === 'string' ? record.name : undefined;
  const data = record.data;

  if (data && typeof data === 'object') {
    const dataRecord = data as Record<string, unknown>;
    const message =
      typeof dataRecord.message === 'string' ? dataRecord.message : undefined;

    if (message) {
      return name ? `${name}: ${message}` : message;
    }
  }

  const message = typeof record.message === 'string' ? record.message : null;

  if (message) {
    return name ? `${name}: ${message}` : message;
  }

  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function isOpenCodeSessionMissing(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const record = error as Record<string, unknown>;
  const data =
    record.data && typeof record.data === 'object'
      ? (record.data as Record<string, unknown>)
      : undefined;
  const statusCode =
    typeof data?.statusCode === 'number'
      ? data.statusCode
      : typeof record.status === 'number'
        ? record.status
        : undefined;

  return statusCode === 404 || record.name === 'NotFoundError';
}

function isOpenCodeSessionInvalid(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as Record<string, unknown>;
  const data =
    record.data && typeof record.data === 'object'
      ? (record.data as Record<string, unknown>)
      : undefined;
  const statusCode =
    typeof data?.statusCode === 'number'
      ? data.statusCode
      : typeof record.status === 'number'
        ? record.status
        : undefined;
  if (statusCode !== 400 && statusCode !== 422) return false;
  const detail = formatOpenCodeSdkError(error).toLowerCase();
  return (
    detail.includes('session') &&
    ['invalid', 'malformed', 'corrupt'].some((term) => detail.includes(term))
  );
}

async function resolveNonTaskModelRuntime(
  model?: string,
  modelRole: 'primary' | 'small' | 'orchestration' | 'audioVideo' = 'small',
  reasoningEffort?: ReasoningEffort,
): Promise<{
  model: string;
  catalogModelId: string;
  visionModel: string | undefined;
  audioVideoModel: string | undefined;
  resolvedModelRuntimeEnv: NonTaskModelRuntimeEnv;
  reasoningEffort?: ReasoningEffort;
}> {
  const requestedModel = model?.trim();
  let resolvedModelRuntimeEnv: NonTaskModelRuntimeEnv = {};

  try {
    // Provider credentials resolve from the role models, so an explicit
    // model rides in as the primary role: otherwise a provider no role model
    // uses never gets its Settings-stored key and fails with
    // ProviderAuthError before a request is made.
    resolvedModelRuntimeEnv = await resolveEffectiveModelRuntimeEnv(
      requestedModel
        ? {
            runtimeEnv: {
              ...process.env,
              R_MODEL: requestedModel,
              ...(reasoningEffort
                ? { R_MODEL_REASONING_EFFORT: reasoningEffort }
                : {}),
            },
          }
        : {},
    );
  } catch (error) {
    if (!requestedModel) {
      throw error;
    }

    console.warn(
      `[NonTaskProviderUsage] Could not resolve deployment model env for explicit model ${requestedModel}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const resolvedModel =
    requestedModel ||
    (modelRole === 'orchestration'
      ? resolvedModelRuntimeEnv.R_ORCHESTRATION_MODEL ||
        resolvedModelRuntimeEnv.R_MODEL
      : modelRole === 'primary'
        ? resolvedModelRuntimeEnv.R_MODEL
        : modelRole === 'audioVideo'
          ? resolvedModelRuntimeEnv.R_AUDIO_VIDEO_MODEL ||
            resolvedModelRuntimeEnv.R_MODEL
          : resolvedModelRuntimeEnv.R_SMALL_MODEL ||
            resolvedModelRuntimeEnv.R_MODEL) ||
    (modelRole === 'primary' ||
    modelRole === 'orchestration' ||
    modelRole === 'audioVideo'
      ? asString(parseOpenCodeConfigJson(readOpenCodeDebugConfig()).model)
      : resolveOpenCodeSmallModel());

  if (!resolvedModel) {
    throw new Error(
      'Model configuration is required for non-task model calls. Set R_MODEL to a provider/model ID.',
    );
  }

  let selectedRuntimeEnv = resolvedModelRuntimeEnv;

  if (
    requestedModel ||
    (modelRole === 'orchestration' &&
      (resolvedModelRuntimeEnv.R_ORCHESTRATION_MODEL ||
        resolvedModelRuntimeEnv.R_ORCHESTRATION_MODEL_REASONING_EFFORT))
  ) {
    selectedRuntimeEnv = {
      ...resolvedModelRuntimeEnv,
      R_MODEL: resolvedModel,
      ...(reasoningEffort ? { R_MODEL_REASONING_EFFORT: reasoningEffort } : {}),
    };

    if (modelRole === 'orchestration') {
      const orchestrationReasoningEffort =
        resolvedModelRuntimeEnv.R_ORCHESTRATION_MODEL_REASONING_EFFORT;

      if (orchestrationReasoningEffort) {
        selectedRuntimeEnv.R_MODEL_REASONING_EFFORT =
          orchestrationReasoningEffort;
      } else {
        selectedRuntimeEnv.R_MODEL_REASONING_EFFORT = undefined;
      }
    }
  }

  return {
    // The prompt must address the same runtime provider id the helper
    // server's config registered (Bedrock Mantle GPT ids run under
    // `bedrock-mantle-openai`), mirroring the task worker's rewrite.
    model: toBedrockMantleRuntimeModelId(resolvedModel),
    catalogModelId: resolvedModel,
    // Keep the deployment coding fallback before an orchestration or explicit
    // session model temporarily takes over R_MODEL in selectedRuntimeEnv.
    visionModel:
      resolvedModelRuntimeEnv.R_VISION_MODEL ?? resolvedModelRuntimeEnv.R_MODEL,
    audioVideoModel:
      resolvedModelRuntimeEnv.R_AUDIO_VIDEO_MODEL ??
      resolvedModelRuntimeEnv.R_MODEL ??
      asString(parseOpenCodeConfigJson(readOpenCodeDebugConfig()).model),
    // An explicit model rides into the server lease env as the primary role
    // model so the config builder registers its provider — the deployment's
    // role models may not include it, and an unregistered Bedrock (or
    // OpenAI-compatible) id fails with ProviderModelNotFoundError before any
    // request is made. The lease cache keys on env, so distinct explicit
    // models get their own servers instead of colliding.
    resolvedModelRuntimeEnv: selectedRuntimeEnv,
    reasoningEffort,
  };
}

/**
 * Resolve the deployment helper model once through the same role path used by
 * ordinary non-task calls. `catalogModelId` stays in the task-model namespace
 * so callers can look up metadata even when OpenCode rewrites its runtime id.
 */
export async function resolveNonTaskHelperModel(): Promise<{
  model: string;
  catalogModelId: string;
  reasoningEffort?: ReasoningEffort;
}> {
  const runtime = await resolveNonTaskModelRuntime(undefined, 'small');
  const reasoningEffort =
    runtime.resolvedModelRuntimeEnv.R_SMALL_MODEL_REASONING_EFFORT;

  return {
    model: runtime.model,
    catalogModelId: runtime.catalogModelId,
    ...(isReasoningEffort(reasoningEffort) ? { reasoningEffort } : {}),
  };
}

/**
 * Options passed to `client.session.prompt` on top of the shared session/model
 * wiring the helper supplies (`sessionID`, `directory`, `model`). Callers
 * provide the request-specific fields: `system`, `parts`, and, for structured
 * calls, `format`.
 */
type NonTaskSdkPromptOptions = {
  system?: string;
  format?: {
    type: 'json_schema';
    schema: Record<string, unknown>;
    retryCount: number;
  };
  tools?: Record<string, boolean>;
  parts: Array<
    | { type: 'text'; text: string }
    | {
        type: 'file';
        mime: string;
        filename?: string;
        url: string;
      }
  >;
};

/**
 * Returns the first candidate model whose OpenCode provider catalog entry
 * accepts `modality` input and produces text output, or undefined when none
 * does. Leases (or reuses) the helper server for `env` for the lookup.
 */
async function findModelSupportingInputModality(input: {
  env: NonTaskModelRuntimeEnv;
  modality: NonTaskInputModality;
  candidates: Array<string | undefined>;
  defaultFirstCandidateOnUnknown?: boolean;
  /**
   * When no candidate has positive modality metadata, fall back to the first
   * candidate whose metadata is merely unknown instead of declaring the
   * modality unsupported. Catalog metadata is absent for newly released
   * models and defaulted to text-only for custom OpenAI-compatible providers,
   * so absence is not proof the model rejects the input; the inference call
   * itself remains the authority. An explicit `false` from a cataloged
   * provider still counts as known-unsupported.
   */
  allowUnknownModalityFallback?: boolean;
  timeoutMs?: number | null;
}): Promise<string | undefined> {
  const candidates = input.candidates
    .map((candidate) =>
      candidate ? toBedrockMantleRuntimeModelId(candidate) : candidate,
    )
    .filter(
      (candidate, index, values): candidate is string =>
        Boolean(candidate) && values.indexOf(candidate) === index,
    );
  if (candidates.length === 0) {
    return undefined;
  }
  const generatedOpenAiCompatibleProviderIds = new Set(
    getOpenAiCompatibleRuntimeConfigs(candidates, input.env).keys(),
  );
  const timeoutMs = input.timeoutMs === undefined ? 120_000 : input.timeoutMs;
  const server = await leaseOpenCodeSdkServer({
    env: input.env,
    startTimeoutMs:
      timeoutMs === null
        ? DEFAULT_OPENCODE_SDK_SERVER_START_TIMEOUT_MS
        : Math.min(timeoutMs, DEFAULT_OPENCODE_SDK_SERVER_START_TIMEOUT_MS),
  });

  try {
    const client = createOpencodeClient({
      baseUrl: server.url,
      fetch: openCodeSdkFetch,
    });
    const directory = resolveNonTaskSessionDirectory();
    const result = await client.config.providers({ directory });

    if (result.error || !result.data) {
      throw new Error(
        `OpenCode provider capability lookup failed: ${formatOpenCodeSdkError(result.error)}`,
      );
    }

    let unknownModalityCandidate: string | undefined;

    for (const [index, candidate] of candidates.entries()) {
      const { providerID, modelID } = splitOpenCodeModelId(candidate);
      const provider = result.data.providers.find(
        (item) => item.id === providerID,
      );
      const model = provider?.models[modelID];
      const inputCapability = model?.capabilities.input[input.modality];

      if (
        // Custom and newly released models often omit modality metadata. Let
        // the session model try the input unless the catalog explicitly says
        // no; helper candidates still require positive support metadata.
        (index === 0 &&
          input.defaultFirstCandidateOnUnknown &&
          (inputCapability !== false ||
            generatedOpenAiCompatibleProviderIds.has(providerID))) ||
        (inputCapability === true && model?.capabilities.output.text)
      ) {
        return candidate;
      }

      if (
        input.allowUnknownModalityFallback &&
        unknownModalityCandidate === undefined &&
        (inputCapability !== false ||
          generatedOpenAiCompatibleProviderIds.has(providerID)) &&
        // The helper contract is modality input plus text output. Unknown
        // output metadata is tolerated like unknown input metadata, but a
        // model explicitly marked as not producing text is known-unsupported
        // regardless of provider — an explicit declaration on a custom
        // OpenAI-compatible provider is user config, not defaulted metadata.
        model?.capabilities.output.text !== false
      ) {
        unknownModalityCandidate = candidate;
      }
    }

    return unknownModalityCandidate;
  } finally {
    server.release();
  }
}

async function resolveModelForInputModality(
  params: GenerateTrackedNonTaskTextParams,
  runtime: {
    model: string;
    visionModel: string | undefined;
    audioVideoModel: string | undefined;
    resolvedModelRuntimeEnv: NonTaskModelRuntimeEnv;
  },
): Promise<string> {
  const modality = params.requiredInputModality;
  if (!modality) {
    return runtime.model;
  }

  const audioVideoModel =
    modality === 'audio' || modality === 'video'
      ? (params.model ?? runtime.audioVideoModel)
      : undefined;
  const modalityModels =
    modality === 'image' || modality === 'video'
      ? [
          runtime.resolvedModelRuntimeEnv.R_VISION_MODEL,
          runtime.resolvedModelRuntimeEnv.R_SMALL_MODEL,
        ]
      : [
          runtime.resolvedModelRuntimeEnv.R_SMALL_MODEL,
          runtime.resolvedModelRuntimeEnv.R_VISION_MODEL,
        ];
  const model = await findModelSupportingInputModality({
    env: runtime.resolvedModelRuntimeEnv,
    modality,
    candidates: audioVideoModel
      ? [audioVideoModel]
      : [
          params.model,
          ...modalityModels,
          runtime.resolvedModelRuntimeEnv.R_MODEL,
          runtime.model,
        ],
    allowUnknownModalityFallback: true,
    timeoutMs: params.timeoutMs,
  });
  if (!model) {
    throw new NonTaskInputModalityUnsupportedError(
      modality,
      audioVideoModel ? getTaskModelDisplayName(audioVideoModel) : undefined,
    );
  }
  return model;
}

/**
 * Resolves an override only for callers that explicitly supply task context.
 * Automatic communication attachment transcription omits task context and
 * therefore uses deployment audio/video configuration.
 */
async function resolveTaskAudioVideoModelOverride(
  taskId?: string | null,
  taskRunId?: number,
) {
  if (!taskId?.trim()) {
    return undefined;
  }

  const taskRun = taskRunId
    ? await db.query.taskRuns.findFirst({
        where: and(eq(taskRuns.id, taskRunId), eq(taskRuns.taskId, taskId)),
        columns: { payload: true },
      })
    : await db.query.taskRuns.findFirst({
        where: eq(taskRuns.taskId, taskId),
        orderBy: desc(taskRuns.id),
        columns: { payload: true },
      });

  return taskRun?.payload.modelRoleOverrides?.audioVideo;
}

/**
 * How a native (Fast) session should receive input of a given modality.
 *
 * `direct`: the session model accepts the modality itself, so the files ride
 * along as prompt parts. `helper`: the session model cannot read the input;
 * the session keeps running on its own model while a helper inspects the
 * files. Image helpers use the deployment Vision model, then the helper model,
 * then the coding model. Audio and video use only the Audio and video model.
 * The session model is never swapped for the modality. This is the same
 * split tasks use, where a hidden visual subagent reads images for a coding
 * model that cannot.
 */
export type NonTaskInputModalityDelivery =
  | { delivery: 'direct'; model: string }
  | {
      delivery: 'helper';
      model: string;
      helperModel: string;
      helperReasoningEffort?: ReasoningEffort;
    };

export async function resolveNonTaskInputModalityDelivery(params: {
  modality: NonTaskInputModality;
  model?: string;
  modelRole?: 'primary' | 'small' | 'orchestration' | 'audioVideo';
  reasoningEffort?: ReasoningEffort;
  /** Exclude a session model that has already rejected this modality. */
  skipSessionModel?: boolean;
  timeoutMs?: number | null;
}): Promise<NonTaskInputModalityDelivery> {
  const runtime = await resolveNonTaskModelRuntime(
    params.model,
    params.modelRole,
  );
  const env = runtime.resolvedModelRuntimeEnv;
  const sessionModel = runtime.model;
  const modality = params.modality;
  const audioVideoModel =
    modality === 'audio' || modality === 'video'
      ? runtime.audioVideoModel
      : undefined;
  const visionModel = runtime.visionModel;
  const helperCandidates = (
    audioVideoModel
      ? [audioVideoModel]
      : [env.R_VISION_MODEL, env.R_SMALL_MODEL, env.R_MODEL]
  )
    .map((candidate) =>
      candidate ? toBedrockMantleRuntimeModelId(candidate) : candidate,
    )
    .filter(
      (candidate): candidate is string =>
        Boolean(candidate) &&
        (candidate !== sessionModel ||
          (Boolean(audioVideoModel) && !params.skipSessionModel)),
    );
  const model = await findModelSupportingInputModality({
    env,
    modality,
    candidates:
      audioVideoModel || params.skipSessionModel
        ? helperCandidates
        : [sessionModel, ...helperCandidates],
    defaultFirstCandidateOnUnknown: audioVideoModel
      ? true
      : !params.skipSessionModel,
    timeoutMs: params.timeoutMs,
  });
  if (!model) {
    throw new NonTaskInputModalityUnsupportedError(
      params.modality,
      audioVideoModel ? getTaskModelDisplayName(audioVideoModel) : undefined,
    );
  }
  if (model === sessionModel) {
    return { delivery: 'direct', model: sessionModel };
  }
  const runtimeModelId = (candidate: string | undefined) =>
    candidate ? toBedrockMantleRuntimeModelId(candidate) : undefined;
  const helperReasoningEffort =
    model === runtimeModelId(audioVideoModel ?? visionModel)
      ? audioVideoModel
        ? env.R_AUDIO_VIDEO_MODEL_REASONING_EFFORT
        : env.R_VISION_MODEL_REASONING_EFFORT
      : model === runtimeModelId(env.R_SMALL_MODEL)
        ? env.R_SMALL_MODEL_REASONING_EFFORT
        : undefined;
  return {
    delivery: 'helper',
    model: sessionModel,
    helperModel: model,
    ...(isReasoningEffort(helperReasoningEffort)
      ? { helperReasoningEffort }
      : {}),
  };
}

export function isNonTaskImageInputUnsupportedError(error: unknown): boolean {
  const detail = [...decodeInferenceErrorEnvelope(error, 'classification')]
    .flatMap((value) => {
      if (typeof value === 'string') return [value];
      return Object.values(value).filter(
        (candidate): candidate is string => typeof candidate === 'string',
      );
    })
    .join(' ')
    .toLowerCase();

  return [
    /(?:image(?:[_ -](?:input|url|content))?|vision|multimodal).{0,80}(?:not supported|unsupported|does not support|doesn't support|cannot be used)/u,
    /(?:does not support|doesn't support|not supported|unsupported).{0,80}(?:image(?:[_ -](?:input|url|content))?|vision|multimodal)/u,
  ].some((pattern) => pattern.test(detail));
}

const MCP_STATUS_TIMEOUT_MS = 45_000;
const MCP_RECONNECT_TIMEOUT_MS = 30_000;

/**
 * Reconnect every MCP server the directory's OpenCode instance reports as
 * failed. Reading the status also bootstraps the instance when it is not
 * cached yet, so a server that fails during that bootstrap is retried here
 * too. Never throws: a server that still cannot connect stays absent from
 * this turn, exactly as before.
 */
async function reconnectFailedOpenCodeMcpServers(
  client: ReturnType<typeof createOpencodeClient>,
  directory: string,
  signal: AbortSignal,
): Promise<void> {
  const readStatuses = async () => {
    try {
      const result = await client.mcp.status(
        { directory },
        {
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(MCP_STATUS_TIMEOUT_MS),
          ]),
        },
      );
      return (result.data ?? null) as Record<
        string,
        { status?: string; error?: string }
      > | null;
    } catch (error) {
      console.warn(
        `[NonTaskProviderUsage] OpenCode MCP status check failed: ${formatOpenCodeSdkError(error)}`,
      );
      return null;
    }
  };

  const statuses = await readStatuses();
  if (!statuses) return;
  const failed = Object.entries(statuses).filter(
    ([, entry]) => entry?.status === 'failed',
  );
  if (failed.length === 0) return;

  // OpenCode answers a connect with success even when the attempt leaves the
  // server failed, so the outcome is read back from the status map instead.
  await Promise.all(
    failed.map(async ([name]) => {
      try {
        await client.mcp.connect(
          { name, directory },
          {
            signal: AbortSignal.any([
              signal,
              AbortSignal.timeout(MCP_RECONNECT_TIMEOUT_MS),
            ]),
          },
        );
      } catch {
        // The status read below reports the server as still failed.
      }
    }),
  );
  const after = await readStatuses();
  const names = failed.map(([name]) => name);
  const reconnected = names.filter(
    (name) => after?.[name]?.status === 'connected',
  );
  const stillFailed = names.filter((name) => !reconnected.includes(name));
  console.warn(
    `[NonTaskProviderUsage] Reconnected failed OpenCode MCP servers. reconnected=${reconnected.join(',') || 'none'} stillFailed=${stillFailed.join(',') || 'none'} errors=${JSON.stringify(Object.fromEntries(failed.map(([name, entry]) => [name, after?.[name]?.error ?? entry.error ?? null])))}`,
  );
}

/**
 * Shared OpenCode SDK plumbing for non-task inference: leases a managed SDK
 * server, wires the abort/timeout controller, creates a session, and issues the
 * prompt. Provider errors from either the event stream or prompt result are
 * normalized before returning, so callers receive the same structured cause
 * regardless of which transport settles first. Successful calls return the raw
 * prompt payload for structured-object extraction or plain-text joining.
 */
async function runNonTaskSdkPrompt(
  params: GenerateTrackedNonTaskBaseParams,
  runtime: {
    model: string;
    resolvedModelRuntimeEnv: NonTaskModelRuntimeEnv;
    reasoningEffort?: ReasoningEffort;
  },
  promptOptions: NonTaskSdkPromptOptions,
  options: {
    directory?: string;
    ephemeral?: boolean;
    env?: Partial<Record<string, string>>;
    onPromptStarted?: (setup: NonTaskOpenCodePromptSetupTiming) => void;
    /** Called with the leased server's base URL before the prompt starts. */
    onServerLeased?: (url: string) => void;
    onNativeSteerReady?: (steer: NonTaskOpenCodeNativeSteer) => void;
    onNativeSteerClosed?: () => void;
    onMessageCompleted?: (
      message: NonTaskOpenCodeCompletedMessage,
    ) => Promise<void> | void;
    onAssistantMessageStarted?: (
      message: NonTaskOpenCodeAssistantMessage,
    ) => Promise<void> | void;
    onAssistantMessageCompleted?: (
      message: NonTaskOpenCodeCompletedMessage,
    ) => Promise<void> | void;
    onSessionReady?: (sessionID: string) => Promise<void> | void;
    onSubagentSessionReady?: (sessionID: string) => Promise<void> | void;
    onParentTaskPartUpdated?: (
      part: NonTaskOpenCodeTaskPart,
    ) => Promise<void> | void;
    onAssistantTextUpdated?: (text: NonTaskOpenCodeAssistantText) => void;
    onPermissionAsked?: (
      ask: NonTaskOpenCodePermissionAsk,
      helpers: NonTaskOpenCodePermissionAskHelpers,
    ) => void;
    /**
     * Dispose the directory's cached OpenCode instance before any session
     * call, so its agent/tool state is rebuilt from the freshly written
     * config. Sessions and transcripts persist on disk; only the in-memory
     * instance cache is dropped. The shared object's `completed` flag is set
     * on success (including "nothing cached to dispose") so the caller can
     * retry the refresh on a later turn when the dispose genuinely failed.
     */
    disposeInstanceBeforeSession?: { completed: boolean };
    /**
     * Reconnect any MCP server the directory's OpenCode instance reports as
     * failed before the prompt. OpenCode never retries a failed MCP client
     * for the lifetime of its instance, so one slow or briefly unreachable
     * server at instance bootstrap would otherwise stay missing from every
     * later turn in that directory. Best-effort: failures are logged and the
     * prompt proceeds.
     */
    reconnectFailedMcpServers?: boolean;
    permission?: PermissionRuleset;
    preserveReasoning?: boolean;
    promptOnlySubagents?: boolean;
    promptErrorLabel?: string;
    session?: NonTaskOpenCodeSession;
    signal?: AbortSignal;
    trackSessionTreeUsage?: boolean;
    useConfiguredServer?: boolean;
    validateSession?: boolean;
  } = {},
): Promise<{
  info: NonTaskOpenCodeMessageInfo;
  parts: Array<{ type?: unknown; text?: unknown }>;
}> {
  const { model, resolvedModelRuntimeEnv } = runtime;
  const reasoningEffort = runtime.reasoningEffort ?? params.reasoningEffort;
  const timeoutMs = Math.min(
    params.timeoutMs === undefined
      ? 120_000
      : (params.timeoutMs ?? AGENT_SAFETY.passTimeoutMs),
    AGENT_SAFETY.passTimeoutMs,
  );
  let taskGatewayEnv: Partial<Record<string, string>> = {};
  if (params.taskId) {
    const run = await db.query.taskRuns.findFirst({
      where: eq(taskRuns.taskId, params.taskId),
      orderBy: desc(taskRuns.id),
      columns: { id: true, actingUserId: true },
    });
    if (!run)
      throw new Error(
        'Task helper requires a persisted run for inference admission',
      );
    const gatewayMarkers = await resolveSandboxModelRuntimeEnv({
      runtimeEnv: { ...resolvedModelRuntimeEnv, R_MODEL: model },
    });
    taskGatewayEnv = {
      ROOMOTE_TASK_INFERENCE_GATEWAY: buildInferenceGatewayUrl(Env.TRPC_URL),
      ROOMOTE_TASK_INFERENCE_TOKEN: await createRunToken({
        runId: run.id,
        userId: run.actingUserId,
        timeoutMs,
      }),
      R_INFERENCE_GATEWAY_CHATGPT:
        gatewayMarkers.R_INFERENCE_GATEWAY_CHATGPT ?? '',
      R_MODEL: model,
      R_SMALL_MODEL: model,
    };
  }
  const promptErrorLabel =
    options.promptErrorLabel ??
    `OpenCode structured prompt failed (model ${model})`;
  const sessionDirectory =
    options.directory ?? resolveNonTaskSessionDirectory();
  const setupStartedAtMs = Date.now();
  const setupTiming: NonTaskOpenCodePromptSetupTiming = {
    serverLeaseMs: 0,
    totalMs: 0,
  };
  const server = await leaseOpenCodeSdkServer({
    env: { ...resolvedModelRuntimeEnv, ...options.env, ...taskGatewayEnv },
    ephemeral: params.taskId ? true : options.ephemeral,
    preserveReasoning: options.preserveReasoning ?? Boolean(reasoningEffort),
    promptOnlySubagents: options.promptOnlySubagents,
    reasoningOverride: reasoningEffort
      ? { model, effort: reasoningEffort }
      : undefined,
    startTimeoutMs:
      timeoutMs === null
        ? DEFAULT_OPENCODE_SDK_SERVER_START_TIMEOUT_MS
        : Math.min(timeoutMs, DEFAULT_OPENCODE_SDK_SERVER_START_TIMEOUT_MS),
    useConfiguredServer: params.taskId ? false : options.useConfiguredServer,
  });
  setupTiming.serverLeaseMs = Date.now() - setupStartedAtMs;
  options.onServerLeased?.(server.url);
  const abortController = new AbortController();
  let safetyPersistence: Promise<void> | undefined;
  const timeout =
    timeoutMs === null
      ? undefined
      : setTimeout(() => {
          if (timeoutMs === AGENT_SAFETY.passTimeoutMs) {
            if (params.taskId)
              safetyPersistence = stopTaskForAgentSafety({
                taskId: params.taskId,
                reason: 'pass_time_limit',
              }).catch(() => undefined);
            abortController.abort(new Error(AGENT_SAFETY_STOP_TEXT));
            return;
          }
          abortController.abort(
            new NonTaskOpenCodePromptTimeoutError(timeoutMs),
          );
        }, timeoutMs);
  const externalSignal = options.signal;
  const abortFromExternalSignal = () => {
    abortController.abort(
      externalSignal?.reason ?? new Error('The prompt was aborted.'),
    );
  };

  if (externalSignal?.aborted) {
    abortFromExternalSignal();
  } else {
    externalSignal?.addEventListener('abort', abortFromExternalSignal, {
      once: true,
    });
  }

  try {
    const client = createOpencodeClient({
      baseUrl: server.url,
      fetch: openCodeSdkFetch,
    });
    if (options.disposeInstanceBeforeSession) {
      try {
        const disposeUrl = new URL(`${server.url}/instance/dispose`);
        disposeUrl.searchParams.set('directory', sessionDirectory);
        const disposeResponse = await fetch(disposeUrl, {
          method: 'POST',
          signal: AbortSignal.timeout(10_000),
        });
        if (disposeResponse.ok) {
          options.disposeInstanceBeforeSession.completed = true;
        } else {
          console.warn(
            `[NonTaskProviderUsage] OpenCode instance dispose returned ${disposeResponse.status}.`,
          );
        }
      } catch (error) {
        console.warn(
          `[NonTaskProviderUsage] OpenCode instance dispose failed: ${formatOpenCodeSdkError(error)}`,
        );
      }
    }
    if (options.reconnectFailedMcpServers) {
      await reconnectFailedOpenCodeMcpServers(
        client,
        sessionDirectory,
        abortController.signal,
      );
    }
    const permissionAskHelpers: NonTaskOpenCodePermissionAskHelpers = {
      // Native asks identify the paused call (messageID/callID) but carry no
      // arguments. Recover them from the asking session's own transcript so
      // the approval surface can show a redacted view of exactly what is
      // about to run. Under code mode the paused part is the outer `execute`
      // call; its metadata carries the child tool calls with their
      // structured inputs, so consumers can still show the real arguments.
      fetchCallArgs: async ({ sessionId: askSessionId, callId }) => {
        if (!callId) return undefined;
        const result = await client.session.messages({
          sessionID: askSessionId,
          directory: sessionDirectory,
        });
        return findPausedOpenCodeToolCall(result.data ?? [], callId);
      },
      reply: async (requestId, response, message) => {
        try {
          await replyToPermissionAsk(
            client,
            sessionDirectory,
            requestId,
            response,
            message,
          );
        } catch (error) {
          console.warn(
            `[NonTaskProviderUsage] OpenCode permission reply failed: ${formatOpenCodeSdkError(
              error instanceof PermissionReplyFailedError ? error.cause : error,
            )}`,
          );
          // Propagate: the approval bridge rejects the ask when a claimed
          // `once` cannot be delivered, so the session is never left paused.
          throw error;
        }
      },
    };
    // One ask is relayed once, however it is learned of: its event, or the
    // pending list read after the event stream had to be reopened.
    const relayedPermissionAskIds = new Set<string>();
    const relayPermissionAsk = (ask: {
      id: string;
      sessionID: string;
      permission: string;
      tool?: { messageID?: string; callID?: string };
    }) => {
      if (relayedPermissionAskIds.has(ask.id)) return;
      relayedPermissionAskIds.add(ask.id);
      try {
        options.onPermissionAsked?.(
          {
            requestId: ask.id,
            sessionId: ask.sessionID,
            permission: ask.permission,
            ...(ask.tool?.messageID ? { messageId: ask.tool.messageID } : {}),
            ...(ask.tool?.callID ? { callId: ask.tool.callID } : {}),
          },
          permissionAskHelpers,
        );
      } catch (error) {
        console.warn(
          `[NonTaskProviderUsage] OpenCode permission ask handler failed: ${formatOpenCodeSdkError(error)}`,
        );
      }
    };
    let sessionId = options.session?.id;
    if (sessionId && options.validateSession) {
      const validateStartedAtMs = Date.now();
      const validationResult = await client.session.messages(
        {
          sessionID: sessionId,
          directory: sessionDirectory,
          limit: 1,
        },
        { signal: abortController.signal },
      );
      if (validationResult.error) {
        if (
          isOpenCodeSessionMissing(validationResult.error) ||
          isOpenCodeSessionInvalid(validationResult.error)
        ) {
          throw new NonTaskOpenCodeSessionNotFoundError();
        }
        throw new NonTaskOpenCodeSessionValidationError(validationResult.error);
      }
      if (!validationResult.data || validationResult.data.length === 0) {
        throw new NonTaskOpenCodeSessionNotFoundError();
      }
      setupTiming.sessionValidateMs = Date.now() - validateStartedAtMs;
    }
    if (!sessionId) {
      const createStartedAtMs = Date.now();
      const sessionResult = await client.session.create(
        {
          directory: sessionDirectory,
          title: `Roomote ${params.surface}`,
          permission: options.permission ?? NON_TASK_SESSION_PERMISSIONS,
        },
        { signal: abortController.signal },
      );

      if (sessionResult.error || !sessionResult.data) {
        throw new Error(
          `OpenCode structured session creation failed (model ${model}): ${formatOpenCodeSdkError(sessionResult.error)}`,
        );
      }

      sessionId = sessionResult.data.id;
      if (options.session) {
        options.session.id = sessionId;
      }
      setupTiming.sessionCreateMs = Date.now() - createStartedAtMs;
    }
    await options.onSessionReady?.(sessionId);

    const trackedSessionIds = new Set([sessionId]);
    const safetyPasses = new Map<string, AgentSafetyPass>();
    const safetyPass = (id: string) => {
      let pass = safetyPasses.get(id);
      if (!pass) {
        pass = new AgentSafetyPass((value) =>
          createHash('sha256').update(value).digest('hex'),
        );
        safetyPasses.set(id, pass);
      }
      return pass;
    };
    safetyPass(sessionId);
    let safetyStopped = false;
    const safetyStop = async (
      reason: AgentSafetyReason,
      stoppedSessionId = sessionId,
    ) => {
      if (safetyStopped) return;
      safetyStopped = true;
      safetyPersistence = params.taskId
        ? stopTaskForAgentSafety({
            taskId: params.taskId,
            reason,
            details: {
              sessionId: stoppedSessionId,
              ...safetyPasses.get(stoppedSessionId)?.snapshot(),
            },
          })
        : Promise.resolve();
      // Reject and abort locally immediately, then persist the durable latch.
      const error = new Error(AGENT_SAFETY_STOP_TEXT);
      rejectSessionError(error);
      abortController.abort(error);
      await safetyPersistence;
    };
    const safetyTimer = setInterval(() => {
      for (const [id, pass] of safetyPasses) {
        if (pass.checkTime()) {
          void safetyStop('pass_time_limit', id).catch(() => undefined);
          break;
        }
      }
    }, 1_000);
    safetyTimer.unref();
    const sessionsCreatedThisTurn = new Set<string>();
    const usageRecordings = new Map<string, Promise<void>>();
    const observedUsageEventKeys = new Set<string>();
    const usageEventWaiters = new Map<string, () => void>();
    const getUsageKey = (info: NonTaskOpenCodeMessageInfo) => {
      const usageSessionId = asString(info.sessionID);
      const usageMessageId = asString(info.id);
      return usageSessionId && usageMessageId
        ? `${usageSessionId}:${usageMessageId}`
        : undefined;
    };
    const recordUsageOnce = (info: NonTaskOpenCodeMessageInfo) => {
      const usageKey = getUsageKey(info);
      if (!usageKey) {
        return recordNonTaskOpenCodeUsage(params, model, info);
      }

      const existing = usageRecordings.get(usageKey);
      if (existing) return existing;

      const recording = recordNonTaskOpenCodeUsage(params, model, info);
      usageRecordings.set(usageKey, recording);
      return recording;
    };
    const markUsageEventObserved = (info: NonTaskOpenCodeMessageInfo) => {
      const usageKey = getUsageKey(info);
      if (!usageKey) return;

      observedUsageEventKeys.add(usageKey);
      usageEventWaiters.get(usageKey)?.();
      usageEventWaiters.delete(usageKey);
    };
    const waitForUsageEvent = (info: NonTaskOpenCodeMessageInfo) => {
      const usageKey = getUsageKey(info);
      if (!usageKey || observedUsageEventKeys.has(usageKey)) {
        return Promise.resolve(true);
      }

      return new Promise<boolean>((resolve) => {
        usageEventWaiters.set(usageKey, () => resolve(true));
      });
    };

    const eventAbortController = new AbortController();
    const abortEventMonitor = () => {
      eventAbortController.abort(abortController.signal.reason);
    };
    if (abortController.signal.aborted) {
      abortEventMonitor();
    } else {
      abortController.signal.addEventListener('abort', abortEventMonitor, {
        once: true,
      });
    }
    let rejectSessionError: (error: unknown) => void = () => undefined;
    const sessionError = new Promise<never>((_resolve, reject) => {
      rejectSessionError = reject;
    });
    let eventMonitor: Promise<void> | undefined;
    const observedAssistantMessageIds = new Set<string>();
    const completedAssistantMessageIds = new Set<string>();
    // Reasoning parts stream deltas under the same `field: "text"`; only
    // parts announced as text parts are reply text.
    const assistantTextPartIds = new Set<string>();
    // The event stream is always watched, even when the caller wants no
    // callbacks: OpenCode retries an account out of credits like a rate
    // limit, and only its retry status reveals that before the prompt
    // settles. Without it a helper call or credential validation would sit
    // through OpenCode's whole backoff, or time out, instead of failing fast.
    try {
      const subscribeStartedAtMs = Date.now();
      const subscribeToEvents = () =>
        client.event.subscribe(
          { directory: sessionDirectory },
          { signal: eventAbortController.signal },
        );
      const subscription = await subscribeToEvents();
      setupTiming.eventSubscribeMs = Date.now() - subscribeStartedAtMs;
      const events = streamOpenCodeEventsAcrossDisposal({
        stream: subscription.stream,
        resubscribe: async () => {
          console.info(
            '[NonTaskProviderUsage] OpenCode instance was disposed mid-prompt; reopening its event stream.',
          );
          return (await subscribeToEvents()).stream;
        },
        // Without a stream nothing can answer an ask, so the prompt stops
        // rather than wait on one.
        onResubscribeFailed: (error) => {
          rejectSessionError(
            new NonTaskOpenCodePromptError(error, promptErrorLabel),
          );
        },
        // An ask raised while no stream was open was never relayed, and the
        // reopened stream will not repeat it. The lookup can fail while the
        // new instance is still settling, so it is retried; if the pending
        // asks cannot be read at all, the prompt fails here rather than wait
        // on an ask nobody will answer.
        onResubscribed: async () => {
          if (!options.onPermissionAsked) return;
          for (let attempt = 0; ; attempt += 1) {
            const pending = await client.permission
              .list(
                { directory: sessionDirectory },
                { signal: eventAbortController.signal },
              )
              .catch((error: unknown) => ({ data: undefined, error }));
            if (eventAbortController.signal.aborted) return;
            if (!pending.error && pending.data) {
              for (const ask of pending.data) relayPermissionAsk(ask);
              return;
            }
            if (attempt >= PENDING_PERMISSION_LOOKUP_RETRIES) {
              rejectSessionError(
                new NonTaskOpenCodePromptError(
                  pending.error ??
                    new Error(
                      'OpenCode pending permission asks could not be read.',
                    ),
                  promptErrorLabel,
                ),
              );
              return;
            }
            await new Promise((resolve) =>
              setTimeout(
                resolve,
                PENDING_PERMISSION_LOOKUP_RETRY_DELAY_MS * (attempt + 1),
              ),
            );
          }
        },
        signal: eventAbortController.signal,
      });
      eventMonitor = (async () => {
        try {
          for await (const event of events) {
            if (
              (event.type === 'session.created' ||
                event.type === 'session.updated') &&
              trackedSessionIds.has(event.properties.info.parentID ?? '')
            ) {
              const childId =
                event.properties.info.id ?? event.properties.sessionID;
              trackedSessionIds.add(childId);
              safetyPass(childId);
              if (event.type === 'session.created') {
                sessionsCreatedThisTurn.add(event.properties.sessionID);
              }
              try {
                await options.onSubagentSessionReady?.(
                  event.properties.sessionID,
                );
              } catch (error) {
                rejectSessionError(error);
                return;
              }
            } else if (
              event.type === 'session.idle' &&
              event.properties.sessionID !== sessionId
            ) {
              safetyPasses.delete(event.properties.sessionID);
            } else if (event.type === 'message.part.updated') {
              const part = event.properties.part;
              if (
                part.type === 'tool' &&
                trackedSessionIds.has(part.sessionID) &&
                ['completed', 'error'].includes(part.state.status)
              ) {
                const state = part.state as {
                  status: string;
                  input?: unknown;
                  output?: unknown;
                  error?: unknown;
                };
                const reason = safetyPass(part.sessionID).completed({
                  id: part.callID,
                  name: part.tool,
                  args: state.input,
                  result: {
                    status: state.status,
                    output: state.output,
                    error: state.error,
                  },
                });
                if (reason) {
                  await safetyStop(reason, part.sessionID);
                  return;
                }
              }
              const taskPart = normalizeParentOpenCodeTaskPart(
                event.properties.part,
                sessionId,
              );
              if (taskPart) {
                try {
                  await options.onParentTaskPartUpdated?.(taskPart);
                } catch (error) {
                  rejectSessionError(error);
                  return;
                }
              }
              const streamedDelta = asRecord(event.properties)?.delta;
              const assistantText = normalizeParentOpenCodeTextPart(
                event.properties.part,
                sessionId,
                // Older servers attach the streamed delta to this event.
                typeof streamedDelta === 'string' ? streamedDelta : undefined,
              );
              // Parts carry no role; the user prompt's own text part must
              // never read as reply text.
              if (
                assistantText &&
                observedAssistantMessageIds.has(assistantText.messageId)
              ) {
                assistantTextPartIds.add(assistantText.partId);
                options.onAssistantTextUpdated?.(assistantText);
              }
            } else if (
              isOpenCodeTextPartDeltaEvent(event, sessionId) &&
              assistantTextPartIds.has(event.properties.partID)
            ) {
              options.onAssistantTextUpdated?.({
                messageId: event.properties.messageID,
                partId: event.properties.partID,
                delta: event.properties.delta,
                completed: false,
              });
            } else if (
              event.type === 'message.updated' &&
              event.properties.info.role === 'assistant' &&
              trackedSessionIds.has(event.properties.info.sessionID)
            ) {
              const info = event.properties.info;
              if (isAgentSafetyStop(info.error)) {
                await safetyStop('task_request_limit');
                return;
              }
              const reason = safetyPass(info.sessionID).step(info.id);
              if (reason) {
                await safetyStop(reason, info.sessionID);
                return;
              }
              const messageId = asString(info.id);
              if (
                info.sessionID === sessionId &&
                messageId &&
                !observedAssistantMessageIds.has(messageId)
              ) {
                observedAssistantMessageIds.add(messageId);
                try {
                  await options.onAssistantMessageStarted?.({
                    id: messageId,
                    sessionId,
                    parentId: asString(info.parentID) ?? null,
                    createdAtMs: asFiniteNumber(info.time.created) ?? null,
                  });
                } catch (error) {
                  rejectSessionError(error);
                  return;
                }
              }
              if (
                info.sessionID === sessionId &&
                messageId &&
                info.time.completed !== undefined &&
                !completedAssistantMessageIds.has(messageId)
              ) {
                completedAssistantMessageIds.add(messageId);
                try {
                  const tokens = readNonTaskOpenCodeMessageTokens(info);
                  await options.onAssistantMessageCompleted?.({
                    id: messageId,
                    sessionId,
                    createdAtMs: asFiniteNumber(info.time.created) ?? null,
                    completedAtMs: asFiniteNumber(info.time.completed) ?? null,
                    ...(tokens ? { tokens } : {}),
                  });
                } catch (error) {
                  rejectSessionError(error);
                  return;
                }
              }
              if (
                options.trackSessionTreeUsage &&
                info.time.completed !== undefined
              ) {
                void recordUsageOnce(info);
                markUsageEventObserved(info);
              }
            } else if (
              event.type === 'session.status' &&
              event.properties.sessionID === sessionId &&
              event.properties.status.type === 'retry'
            ) {
              // OpenCode retries an exhausted account like a rate limit,
              // and its status carries only the provider message. No retry
              // can succeed until the account is topped up, so end the
              // prompt instead of reporting a temporary error.
              if (
                isAgentSafetyStop(event.properties.status.message) ||
                isInferenceCreditsExhaustedError(
                  event.properties.status.message,
                )
              ) {
                rejectSessionError(
                  new NonTaskOpenCodePromptError(
                    {
                      name: 'APIError',
                      data: {
                        message: event.properties.status.message,
                        isRetryable: false,
                      },
                    },
                    promptErrorLabel,
                  ),
                );
                return;
              }
              try {
                await params.onProviderRetry?.({
                  attempt: event.properties.status.attempt,
                  message: event.properties.status.message,
                  ...(Number.isFinite(event.properties.status.next)
                    ? { nextRetryAtMs: event.properties.status.next }
                    : {}),
                });
              } catch (error) {
                // Retry reporting is auxiliary. A transient Slack or Discord
                // post failure must not stop observation of the provider's
                // eventual session error.
                console.warn(
                  `[NonTaskProviderUsage] OpenCode provider retry reporter failed: ${formatOpenCodeSdkError(error)}`,
                );
              }
              if (
                params.maxProviderRetryAttempts !== undefined &&
                event.properties.status.attempt >=
                  params.maxProviderRetryAttempts
              ) {
                rejectSessionError(
                  new NonTaskOpenCodePromptError(
                    {
                      name: 'APIError',
                      data: {
                        message: event.properties.status.message,
                        isRetryable: false,
                      },
                    },
                    promptErrorLabel,
                  ),
                );
                return;
              }
            } else if (event.type === 'permission.asked') {
              // Permission asks are owned by the consumer (decision wait
              // and native reply), never by this monitor: a consumer
              // failure must not reject the prompt stream, and the pause
              // itself is the intended behavior.
              relayPermissionAsk(event.properties);
            } else if (
              event.type === 'session.error' &&
              event.properties.sessionID === sessionId
            ) {
              rejectSessionError(
                new NonTaskOpenCodePromptError(
                  event.properties.error ??
                    new Error('OpenCode session failed without error detail.'),
                  promptErrorLabel,
                ),
              );
              return;
            }
          }
        } catch (error) {
          if (!eventAbortController.signal.aborted) {
            console.warn(
              `[NonTaskProviderUsage] OpenCode event monitor failed: ${formatOpenCodeSdkError(error)}`,
            );
          }
        }
      })();
    } catch (error) {
      if (options.onSubagentSessionReady) {
        throw new Error(
          `OpenCode subagent session discovery is unavailable: ${formatOpenCodeSdkError(error)}`,
        );
      }
      // Retry reporting is additive. Keep the prompt path available if an
      // older externally configured OpenCode server cannot stream events.
      if (!eventAbortController.signal.aborted) {
        console.warn(
          `[NonTaskProviderUsage] Could not subscribe to OpenCode events: ${formatOpenCodeSdkError(error)}`,
        );
      }
    }

    try {
      const turnStartedAtMs = Date.now();
      setupTiming.totalMs = turnStartedAtMs - setupStartedAtMs;
      options.onPromptStarted?.(setupTiming);
      const promptRequest = client.session.prompt(
        {
          sessionID: sessionId,
          directory: sessionDirectory,
          model: splitOpenCodeModelId(model),
          tools: promptOptions.tools ?? NON_TASK_SESSION_TOOL_DISABLES,
          ...promptOptions,
        },
        { signal: abortController.signal },
      );
      // promptAsync has no owned completion contract. Leave native steering
      // unavailable so human follow-ups use the durable whole-turn queue.
      let promptResult: Awaited<typeof promptRequest>;
      let rejectOnAbort: () => void = () => {};
      const promptAborted = new Promise<never>((_resolve, reject) => {
        rejectOnAbort = () => reject(abortController.signal.reason);
        abortController.signal.addEventListener('abort', rejectOnAbort, {
          once: true,
        });
        if (abortController.signal.aborted) rejectOnAbort();
      });
      try {
        // A canceled HTTP stream need not settle the SDK's prompt promise.
        // Still enter the explicit server-side session abort below, so a
        // waiting provider request cannot retain the conversation lock.
        promptResult = await Promise.race([
          promptRequest,
          sessionError,
          promptAborted,
        ]);
      } finally {
        abortController.signal.removeEventListener('abort', rejectOnAbort);
        options.onNativeSteerClosed?.();
      }

      if (promptResult.error || !promptResult.data) {
        if (isOpenCodeSessionMissing(promptResult.error)) {
          throw new NonTaskOpenCodeSessionNotFoundError();
        }

        throw new NonTaskOpenCodePromptError(
          promptResult.error,
          promptErrorLabel,
        );
      }

      if (promptResult.data.info.error) {
        throw new NonTaskOpenCodePromptError(
          promptResult.data.info.error,
          promptErrorLabel,
        );
      }

      await recordUsageOnce(promptResult.data.info);
      if (options.trackSessionTreeUsage) {
        const finalUsageKey = getUsageKey(promptResult.data.info);
        let usageEventBarrierTimeout: NodeJS.Timeout | undefined;
        const finalEventObserved = await Promise.race([
          waitForUsageEvent(promptResult.data.info),
          eventMonitor?.then(() => false) ?? Promise.resolve(false),
          new Promise<boolean>((resolve) => {
            usageEventBarrierTimeout = setTimeout(
              () => resolve(false),
              NON_TASK_USAGE_EVENT_BARRIER_TIMEOUT_MS,
            );
            usageEventBarrierTimeout.unref();
          }),
        ]).finally(() => {
          if (usageEventBarrierTimeout) clearTimeout(usageEventBarrierTimeout);
          if (finalUsageKey) usageEventWaiters.delete(finalUsageKey);
        });
        if (!finalEventObserved) {
          const currentParentId = asString(promptResult.data.info.parentID);
          if (currentParentId === undefined) {
            console.warn(
              `[NonTaskProviderUsage] OpenCode final message for session ${sessionId} has no parent id; intermediate parent usage cannot be reconciled for this turn.`,
            );
          }
          // Reconciliation must stay cancellable and bounded: a wedged
          // OpenCode server would otherwise hold the leased server (and the
          // caller's already-generated answer) behind unsignaled fetches.
          const reconcileAbortController = new AbortController();
          const reconcileTimeout = setTimeout(() => {
            reconcileAbortController.abort(
              new Error('OpenCode usage reconciliation timed out.'),
            );
          }, NON_TASK_USAGE_RECONCILE_TIMEOUT_MS);
          reconcileTimeout.unref();
          const abortReconcile = () => {
            reconcileAbortController.abort(abortController.signal.reason);
          };
          if (abortController.signal.aborted) {
            abortReconcile();
          } else {
            abortController.signal.addEventListener('abort', abortReconcile, {
              once: true,
            });
          }
          try {
            // Child sessions are enumerated from the server rather than from
            // event-stream bookkeeping so a mid-turn stream failure cannot
            // hide subagent usage, and they are bounded to sessions created
            // in the current turn so a warm shared conversation's historical
            // usage is never re-recorded under the current requester.
            const reconcileSessionIds = new Set([
              sessionId,
              ...sessionsCreatedThisTurn,
            ]);
            try {
              const childrenResult = await client.session.children(
                { sessionID: sessionId, directory: sessionDirectory },
                { signal: reconcileAbortController.signal },
              );
              if (childrenResult.error || !childrenResult.data) {
                console.warn(
                  `[NonTaskProviderUsage] Could not list OpenCode child sessions for ${sessionId}: ${formatOpenCodeSdkError(childrenResult.error)}`,
                );
              } else {
                for (const child of childrenResult.data) {
                  const childId = asString(child.id);
                  const childCreatedAtMs = asFiniteNumber(child.time?.created);
                  if (
                    childId &&
                    childCreatedAtMs !== undefined &&
                    childCreatedAtMs >= turnStartedAtMs
                  ) {
                    reconcileSessionIds.add(childId);
                  }
                }
              }
            } catch (error) {
              console.warn(
                `[NonTaskProviderUsage] Could not list OpenCode child sessions for ${sessionId}: ${formatOpenCodeSdkError(error)}`,
              );
            }
            await Promise.all(
              [...reconcileSessionIds].map(async (trackedSessionId) => {
                try {
                  const messagesResult = await client.session.messages(
                    {
                      sessionID: trackedSessionId,
                      directory: sessionDirectory,
                      limit: 100,
                    },
                    { signal: reconcileAbortController.signal },
                  );
                  if (messagesResult.error || !messagesResult.data) {
                    console.warn(
                      `[NonTaskProviderUsage] Could not reconcile OpenCode usage for session ${trackedSessionId}: ${formatOpenCodeSdkError(messagesResult.error)}`,
                    );
                    return;
                  }

                  await Promise.all(
                    messagesResult.data
                      .map((message) => message.info)
                      .filter(
                        (info) =>
                          info.role === 'assistant' &&
                          info.time.completed !== undefined &&
                          (trackedSessionId !== sessionId ||
                            (currentParentId !== undefined &&
                              asString(info.parentID) === currentParentId)),
                      )
                      .map(recordUsageOnce),
                  );
                } catch (error) {
                  console.warn(
                    `[NonTaskProviderUsage] Could not reconcile OpenCode usage for session ${trackedSessionId}: ${formatOpenCodeSdkError(error)}`,
                  );
                }
              }),
            );
          } finally {
            clearTimeout(reconcileTimeout);
            abortController.signal.removeEventListener('abort', abortReconcile);
          }
        }
      }

      try {
        const finalTokens = readNonTaskOpenCodeMessageTokens(
          promptResult.data.info,
        );
        await options.onMessageCompleted?.({
          id: asString(promptResult.data.info.id) ?? null,
          sessionId,
          createdAtMs:
            asFiniteNumber(promptResult.data.info.time?.created) ?? null,
          completedAtMs:
            asFiniteNumber(promptResult.data.info.time?.completed) ?? null,
          ...(finalTokens ? { tokens: finalTokens } : {}),
        });
      } catch (error) {
        console.warn(
          `[NonTaskProviderUsage] OpenCode completion observer failed: ${formatOpenCodeSdkError(error)}`,
        );
      }

      return promptResult.data;
    } catch (error) {
      // Aborting the HTTP request does not guarantee that an OpenCode server
      // stopped its model turn. Explicitly cancel it before the session or a
      // leased server is reused for a bounded retry.
      const sessionAbortController = new AbortController();
      let sessionAbortTimeout: ReturnType<typeof setTimeout> | undefined;
      const sessionAbortDeadline = new Promise<void>((resolve) => {
        sessionAbortTimeout = setTimeout(() => {
          sessionAbortController.abort();
          // An SDK promise can remain pending after its request signal is
          // aborted. Its cleanup must not keep the caller's turn lock alive.
          resolve();
        }, NON_TASK_SESSION_ABORT_TIMEOUT_MS);
        sessionAbortTimeout.unref();
      });
      try {
        await Promise.race([
          Promise.allSettled(
            [...trackedSessionIds].map((id) =>
              client.session.abort(
                { sessionID: id, directory: sessionDirectory },
                { signal: sessionAbortController.signal },
              ),
            ),
          ),
          sessionAbortDeadline,
        ]);
      } finally {
        clearTimeout(sessionAbortTimeout);
      }
      throw error;
    } finally {
      clearInterval(safetyTimer);
      abortController.signal.removeEventListener('abort', abortEventMonitor);
      eventAbortController.abort();
      void eventMonitor?.catch(() => undefined);
      // Usage writes started by the event monitor must settle before the
      // prompt call returns or throws — on either path an in-flight write
      // would otherwise race process shutdown. The loop re-snapshots because
      // the monitor can add entries while earlier ones are being awaited.
      let awaitedUsageRecordings = 0;
      while (awaitedUsageRecordings < usageRecordings.size) {
        const pendingUsageRecordings = [...usageRecordings.values()];
        awaitedUsageRecordings = pendingUsageRecordings.length;
        await Promise.allSettled(pendingUsageRecordings);
      }
    }
  } finally {
    externalSignal?.removeEventListener('abort', abortFromExternalSignal);
    if (timeout) clearTimeout(timeout);
    server.release();
    if (safetyPersistence) {
      let persistenceTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          safetyPersistence.catch(() => undefined),
          new Promise<void>((resolve) => {
            persistenceTimeout = setTimeout(
              resolve,
              NON_TASK_SESSION_ABORT_TIMEOUT_MS,
            );
            persistenceTimeout.unref();
          }),
        ]);
      } finally {
        if (persistenceTimeout) clearTimeout(persistenceTimeout);
      }
    }
  }
}

export async function generateTrackedNonTaskText(
  params: GenerateTrackedNonTaskTextParams,
): Promise<string> {
  const audioVideoModality =
    params.requiredInputModality === 'audio' ||
    params.requiredInputModality === 'video'
      ? params.requiredInputModality
      : undefined;
  const taskAudioVideoOverride =
    audioVideoModality && !params.model
      ? await resolveTaskAudioVideoModelOverride(
          params.taskId,
          params.taskRunId,
        )
      : undefined;
  const audioVideoModelOverride = params.model ?? taskAudioVideoOverride?.model;
  const modalityParams = audioVideoModelOverride
    ? { ...params, model: audioVideoModelOverride }
    : params;
  const audioVideoReasoningOverride =
    params.reasoningEffort ?? taskAudioVideoOverride?.reasoningEffort;

  let data: Awaited<ReturnType<typeof runNonTaskSdkPrompt>>;
  let selectedAudioVideoModel = audioVideoModelOverride;
  try {
    data = await runControlPlaneWithFallback(
      {
        ...modalityParams,
        model: audioVideoModelOverride,
        reasoningEffort: audioVideoReasoningOverride,
        ...(audioVideoModality ? { modelRole: 'audioVideo' as const } : {}),
      },
      async (runtime, usingFallback) => {
        selectedAudioVideoModel = usingFallback
          ? runtime.catalogModelId
          : (audioVideoModelOverride ?? runtime.audioVideoModel);
        const audioVideoReasoningEffort = usingFallback
          ? runtime.reasoningEffort
          : (audioVideoReasoningOverride ??
            runtime.resolvedModelRuntimeEnv
              .R_AUDIO_VIDEO_MODEL_REASONING_EFFORT);
        const promptParams =
          audioVideoModality &&
          !modalityParams.reasoningEffort &&
          isReasoningEffort(audioVideoReasoningEffort)
            ? { ...modalityParams, reasoningEffort: audioVideoReasoningEffort }
            : modalityParams;
        const model = await resolveModelForInputModality(
          usingFallback && audioVideoModality
            ? { ...promptParams, model: runtime.catalogModelId }
            : promptParams,
          runtime,
        );
        return runNonTaskSdkPrompt(
          promptParams,
          {
            ...runtime,
            model,
            reasoningEffort:
              model === runtime.model ? runtime.reasoningEffort : undefined,
          },
          {
            system: params.system,
            parts: [
              {
                type: 'text',
                text: buildOpenCodePrompt({
                  prompt: params.prompt,
                  maxOutputTokens: params.maxOutputTokens,
                }),
              },
              ...(params.files ?? []).map((file) => ({
                type: 'file' as const,
                mime: file.mime,
                ...(file.filename ? { filename: file.filename } : {}),
                url: file.url,
              })),
            ],
          },
          { promptErrorLabel: 'OpenCode text prompt failed' },
        );
      },
    );
  } catch (error) {
    if (
      audioVideoModality &&
      isNonTaskAudioVideoCapabilityError(error, audioVideoModality)
    ) {
      throw new NonTaskInputModalityUnsupportedError(
        audioVideoModality,
        selectedAudioVideoModel
          ? getTaskModelDisplayName(selectedAudioVideoModel)
          : undefined,
      );
    }
    throw error;
  }

  const text = data.parts
    .filter(
      (part): part is { type: 'text'; text: string } =>
        part.type === 'text' && typeof part.text === 'string',
    )
    .map((part) => part.text)
    .join('')
    .trim();

  if (!text) {
    throw new Error('OpenCode text prompt returned no text output.');
  }

  return text;
}

async function runControlPlaneWithFallback<T>(
  params: GenerateTrackedNonTaskBaseParams,
  execute: (
    runtime: Awaited<ReturnType<typeof resolveNonTaskModelRuntime>>,
    usingFallback: boolean,
  ) => Promise<T>,
): Promise<T> {
  const role = params.modelRole ?? 'small';
  let runtime = await resolveNonTaskModelRuntime(params.model, role);
  const fallbackRole =
    role === 'orchestration'
      ? 'orchestration'
      : role === 'small'
        ? 'helper'
        : role === 'audioVideo'
          ? 'audioVideo'
          : undefined;
  const configuredFallbackDescriptor = fallbackRole
    ? TASK_MODEL_ROLE_DESCRIPTORS[fallbackRole]
    : undefined;
  const fallbackDescriptor =
    configuredFallbackDescriptor &&
    (
      configuredFallbackDescriptor.fallbackRuntime as readonly string[]
    ).includes('control-plane')
      ? configuredFallbackDescriptor
      : undefined;
  const fallbackModel = fallbackDescriptor
    ? runtime.resolvedModelRuntimeEnv[fallbackDescriptor.fallbackModelEnvVar]
    : undefined;
  const fallbackReasoningEffort = fallbackDescriptor
    ? runtime.resolvedModelRuntimeEnv[
        fallbackDescriptor.fallbackReasoningEnvVar
      ]
    : undefined;
  const validFallbackReasoningEffort = isReasoningEffort(
    fallbackReasoningEffort,
  )
    ? fallbackReasoningEffort
    : undefined;

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await execute(runtime, false);
    } catch (error) {
      if (isAgentSafetyStop(error instanceof Error ? error.message : error))
        throw error;
      const trigger = classifyModelFallbackTrigger(error, {
        retriesUsed: attempt - 1,
      });
      if (
        trigger &&
        fallbackModel &&
        fallbackModel !== runtime.catalogModelId
      ) {
        const fromModel = runtime.catalogModelId;
        runtime = await resolveNonTaskModelRuntime(
          fallbackModel,
          'primary',
          validFallbackReasoningEffort,
        );
        const fromProvider = getDisplayModelProviderId(fromModel) ?? 'opencode';
        const toProvider =
          getDisplayModelProviderId(runtime.catalogModelId) ?? 'opencode';
        void captureInstanceEvent('model_fallback_switched', {
          fromProvider,
          fromModel,
          toProvider,
          toModel: runtime.catalogModelId,
        });
        return execute(runtime, true);
      }
      const failure = classifyNonTaskInferenceError(error);
      if (
        !fallbackModel ||
        !failure.retryable ||
        attempt > MODEL_FALLBACK_PROVIDER_ERROR_RETRIES
      ) {
        throw error;
      }
    }
  }
}

export async function generateTrackedNonTaskTextInOpenCodeSession(
  params: GenerateTrackedNonTaskTextParams,
  session: NonTaskOpenCodeSession,
  options: NonTaskOpenCodeNativeSessionOptions,
): Promise<string> {
  const runtime = await resolveNonTaskModelRuntime(
    params.model,
    params.modelRole,
  );
  // A native session always runs on its own model. Callers decide up front,
  // via resolveNonTaskInputModalityDelivery, whether attached files ride along
  // as prompt parts or are inspected by a helper model instead.
  const model = runtime.model;
  options.onModelResolved?.(model);
  const data = await runNonTaskSdkPrompt(
    params,
    { ...runtime, model },
    {
      system: params.system,
      tools: options.tools,
      parts: [
        {
          type: 'text',
          text: buildOpenCodePrompt({
            prompt: params.prompt,
            maxOutputTokens: params.maxOutputTokens,
          }),
        },
        ...(params.files ?? []).map((file) => ({
          type: 'file' as const,
          mime: file.mime,
          ...(file.filename ? { filename: file.filename } : {}),
          url: file.url,
        })),
      ],
    },
    {
      directory: options.directory,
      env: options.env,
      onPromptStarted: options.onPromptStarted,
      onNativeSteerReady: options.onNativeSteerReady,
      onServerLeased: options.onServerLeased,
      onNativeSteerClosed: options.onNativeSteerClosed,
      onAssistantMessageStarted: options.onAssistantMessageStarted,
      onAssistantMessageCompleted: options.onAssistantMessageCompleted,
      onMessageCompleted: options.onMessageCompleted,
      onSessionReady: options.onSessionReady,
      onSubagentSessionReady: options.onSubagentSessionReady,
      onParentTaskPartUpdated: options.onParentTaskPartUpdated,
      onAssistantTextUpdated: options.onAssistantTextUpdated,
      onPermissionAsked: options.onPermissionAsked,
      ...(options.disposeInstanceBeforeSession
        ? { disposeInstanceBeforeSession: options.disposeInstanceBeforeSession }
        : {}),
      ...(options.reconnectFailedMcpServers
        ? { reconnectFailedMcpServers: true }
        : {}),
      permission: options.permission,
      preserveReasoning: true,
      promptOnlySubagents: options.promptOnlySubagents,
      promptErrorLabel: 'OpenCode native Fast prompt failed',
      session,
      signal: options.signal,
      trackSessionTreeUsage: options.trackSessionTreeUsage,
      useConfiguredServer: false,
      validateSession: options.validateSession,
    },
  );

  return data.parts
    .filter(
      (part): part is { type: 'text'; text: string } =>
        part.type === 'text' && typeof part.text === 'string',
    )
    .map((part) => part.text)
    .join('')
    .trim();
}

async function generateTrackedNonTaskObjectWithSdk<
  TSchema extends z.ZodTypeAny,
>(
  params: GenerateTrackedNonTaskObjectParams<TSchema>,
): Promise<{ object: z.output<TSchema> }> {
  const data = await runControlPlaneWithFallback(params, (resolvedRuntime) =>
    runNonTaskSdkPrompt(
      params,
      resolvedRuntime,
      {
        system: params.system,
        format: {
          type: 'json_schema',
          schema: buildNonTaskStructuredOutputJsonSchema(params.schema),
          retryCount:
            params.structuredOutputRetryCount ??
            DEFAULT_OPENCODE_STRUCTURED_OUTPUT_RETRY_COUNT,
        },
        parts: [
          {
            type: 'text',
            text: buildOpenCodePrompt({
              prompt: params.prompt,
              maxOutputTokens: params.maxOutputTokens,
            }),
          },
        ],
      },
      {
        promptErrorLabel: `OpenCode structured prompt failed (model ${resolvedRuntime.model})`,
      },
    ),
  );

  const structured = (data.info as { structured?: unknown }).structured;
  if (structured == null) {
    throw new Error('OpenCode structured prompt returned no structured data.');
  }

  const object = params.schema.parse(structured) as z.output<TSchema>;

  return { object };
}

export function buildNonTaskStructuredOutputJsonSchema(
  schema: z.ZodTypeAny,
): Record<string, unknown> {
  return z.toJSONSchema(schema, {
    reused: 'inline',
    target: 'draft-7',
    io: 'input',
  }) as Record<string, unknown>;
}

export async function generateTrackedNonTaskObject<
  TSchema extends z.ZodTypeAny,
>(
  params: GenerateTrackedNonTaskObjectParams<TSchema>,
): Promise<{ object: z.output<TSchema> }> {
  return generateTrackedNonTaskObjectWithSdk(params);
}

function unwrapNonTaskInferenceError(error: unknown): unknown {
  return error instanceof NonTaskOpenCodePromptError
    ? error.providerError
    : error;
}

function formatNativeErrorCauseDetail(error: unknown): string {
  const detail: string[] = [];
  const seen = new Set<object>();
  let current = error;

  for (let depth = 0; depth <= 4; depth += 1) {
    if (!current || typeof current !== 'object' || seen.has(current)) break;
    seen.add(current);
    const record = current as Record<string, unknown>;
    for (const key of ['message', 'code'] as const) {
      if (typeof record[key] === 'string') detail.push(record[key]);
    }
    current = record.cause;
  }

  return detail.join(' ');
}

function findInferenceErrorStatusCode(error: unknown): number | undefined {
  for (const record of decodeInferenceErrorEnvelope(error, 'classification')) {
    if (typeof record === 'string') continue;
    for (const key of ['statusCode', 'status', 'code'] as const) {
      const candidate = record[key];
      const parsed =
        typeof candidate === 'number'
          ? candidate
          : typeof candidate === 'string' && /^\d{3}$/u.test(candidate.trim())
            ? Number(candidate.trim())
            : undefined;
      if (
        parsed !== undefined &&
        Number.isInteger(parsed) &&
        parsed >= 400 &&
        parsed <= 599
      ) {
        return parsed;
      }
    }
  }

  return undefined;
}

function isInferenceErrorExplicitlyNonRetryable(error: unknown): boolean {
  for (const record of decodeInferenceErrorEnvelope(error, 'classification')) {
    if (typeof record === 'string') continue;
    if (record.isRetryable === false) return true;
  }

  return false;
}

function isContentFilterInferenceError(error: unknown): boolean {
  for (const value of decodeInferenceErrorEnvelope(error, 'content-filter')) {
    if (typeof value === 'string') {
      const normalized = value.toLowerCase();
      if (
        normalized.includes('contentfiltererror') ||
        normalized.includes('content_filter') ||
        (normalized.includes('content filter') &&
          (normalized.includes('blocked') || normalized.includes('filtered')))
      ) {
        return true;
      }
    }
  }

  return false;
}

export function classifyNonTaskInferenceError(
  error: unknown,
): Pick<
  Extract<NonTaskInferenceValidationResult, { success: false }>,
  'message' | 'reason' | 'retryable'
> {
  // OpenCode surfaces provider rejections as `{name, data: {message,
  // statusCode, responseBody}}`. The status code is authoritative when
  // present — provider wording varies too much for substring matching to be
  // the primary signal (Anthropic says "API key is invalid.", which no
  // keyword list reliably catches).
  const inferenceError = unwrapNonTaskInferenceError(error);
  const record =
    inferenceError && typeof inferenceError === 'object'
      ? (inferenceError as Record<string, unknown>)
      : undefined;
  const data =
    record?.data && typeof record.data === 'object'
      ? (record.data as Record<string, unknown>)
      : undefined;
  const statusCode = findInferenceErrorStatusCode(inferenceError);
  const responseBody =
    typeof data?.responseBody === 'string' ? data.responseBody : '';
  const detail =
    `${formatOpenCodeSdkError(inferenceError)} ${formatNativeErrorCauseDetail(inferenceError)} ${responseBody}`.toLowerCase();
  const errorName = typeof record?.name === 'string' ? record.name : '';
  const gatewayBlocked =
    (statusCode === 403 && /^\s*(?:<!doctype|<html)/iu.test(responseBody)) ||
    (detail.includes('forbidden:') &&
      detail.includes('request was blocked by a gateway or proxy'));

  if (isContentFilterInferenceError(inferenceError)) {
    return {
      message:
        'The inference provider blocked the response with its content filter.',
      reason: 'content_filter',
      retryable: false,
    };
  }

  // An account out of credits or quota outranks the provider's own retry
  // flag: ChatGPT and OpenAI send it as a retryable 429, and OpenCode's retry
  // cap turns it into a generic rejection. Neither a retry nor a fresh
  // session can succeed until the account is topped up.
  if (isInferenceCreditsExhaustedError(inferenceError)) {
    return {
      message:
        'The inference provider account does not have enough credits or quota.',
      reason: 'insufficient_credits',
      retryable: false,
    };
  }

  if (isInferenceErrorExplicitlyNonRetryable(inferenceError)) {
    return {
      message: 'The inference provider rejected the request.',
      reason: 'provider_error',
      retryable: false,
    };
  }

  // Failures inside Roomote's own validation helper (the managed OpenCode
  // server) must not read as provider failures — the candidate credentials
  // were never exercised.
  if (
    detail.includes('opencode sdk server') ||
    detail.includes('spawn opencode') ||
    detail.includes('enoent')
  ) {
    return {
      message:
        'Roomote could not run its validation helper. Try again, or check the server logs.',
      reason: 'provider_error',
      retryable: true,
    };
  }

  // OpenCode normalizes HTML 403 responses from provider gateways and WAFs
  // into this error. These are distinct from structured credential failures:
  // the same request can succeed when routed through a healthy edge shortly
  // afterward, so Fast may recover with its bounded outer retry.
  if (gatewayBlocked) {
    return {
      message: 'The inference provider gateway blocked the request.',
      reason: 'gateway_blocked',
      retryable: true,
    };
  }

  if (statusCode === 408) {
    return {
      message: 'The inference provider did not respond in time. Try again.',
      reason: 'timeout',
      retryable: true,
    };
  }

  if (errorName === 'ProviderAuthError') {
    return {
      message: 'The inference provider rejected these credentials.',
      reason: 'invalid_credentials',
      retryable: false,
    };
  }

  if (errorName === 'MessageAbortedError') {
    return {
      message: 'The inference provider did not respond in time. Try again.',
      reason: 'timeout',
      retryable: true,
    };
  }

  if (
    errorName === 'ContextOverflowError' ||
    errorName === 'MessageOutputLengthError' ||
    errorName === 'StructuredOutputError'
  ) {
    return {
      message: 'The inference provider rejected the request.',
      reason: 'provider_error',
      retryable: false,
    };
  }

  if (statusCode === 401 || statusCode === 403) {
    return {
      message: 'The inference provider rejected these credentials.',
      reason: 'invalid_credentials',
      retryable: false,
    };
  }

  if (statusCode === 404) {
    return {
      message: 'The selected model is unavailable with these credentials.',
      reason: 'model_unavailable',
      retryable: false,
    };
  }

  if (statusCode === 429) {
    return {
      message: 'The inference provider is rate limiting requests. Try again.',
      reason: 'rate_limited',
      retryable: true,
    };
  }

  if (
    detail.includes('timed out') ||
    detail.includes('timeout') ||
    detail.includes('aborterror') ||
    detail.includes('aborted')
  ) {
    return {
      message: 'The inference provider did not respond in time. Try again.',
      reason: 'timeout',
      retryable: true,
    };
  }

  if (
    (detail.includes('insufficient_quota') ||
      detail.includes('insufficient quota') ||
      detail.includes('insufficient credit') ||
      detail.includes('payment required') ||
      detail.includes('billing') ||
      /\b402\b/u.test(detail)) &&
    !isOpenRouterInFlightBudgetError(inferenceError)
  ) {
    return {
      message:
        'The inference provider account does not have enough credits or quota.',
      reason: 'insufficient_credits',
      retryable: false,
    };
  }

  if (
    detail.includes('unauthorized') ||
    detail.includes('authentication') ||
    detail.includes('invalid api key') ||
    detail.includes('invalid_api_key') ||
    detail.includes('incorrect api key') ||
    detail.includes('revoked') ||
    /\b401\b/u.test(detail)
  ) {
    return {
      message: 'The inference provider rejected these credentials.',
      reason: 'invalid_credentials',
      retryable: false,
    };
  }

  if (
    detail.includes('providermodelnotfound') ||
    detail.includes('model not found') ||
    detail.includes('unknown model') ||
    detail.includes('unsupported model') ||
    detail.includes('does not have access to model') ||
    /\b404\b/u.test(detail)
  ) {
    return {
      message: 'The selected model is unavailable with these credentials.',
      reason: 'model_unavailable',
      retryable: false,
    };
  }

  if (
    detail.includes('rate limit') ||
    detail.includes('rate_limit') ||
    detail.includes('too many requests') ||
    /\b429\b/u.test(detail)
  ) {
    return {
      message: 'The inference provider is rate limiting requests. Try again.',
      reason: 'rate_limited',
      retryable: true,
    };
  }

  if (
    detail.includes('econnrefused') ||
    detail.includes('econnreset') ||
    detail.includes('enotfound') ||
    detail.includes('fetch failed') ||
    detail.includes('network error') ||
    detail.includes('socket')
  ) {
    return {
      message: 'Roomote could not reach the inference provider endpoint.',
      reason: 'endpoint_unreachable',
      retryable: true,
    };
  }

  // Remaining structured 4xx responses (400, 413, 422, …) are client errors:
  // resending the same request cannot recover them. 408 stays retryable as a
  // timeout; 401/403/404/429 were classified above, and every 402 except
  // OpenRouter's in-flight budget hold by the credits check.
  if (
    statusCode !== undefined &&
    statusCode >= 400 &&
    statusCode < 500 &&
    statusCode !== 408
  ) {
    return {
      message: 'The inference provider rejected the request.',
      reason: 'provider_error',
      retryable: false,
    };
  }

  return {
    message: 'The inference provider rejected the validation request.',
    reason: 'provider_error',
    retryable: true,
  };
}

/**
 * Qualifies candidate inference credentials through the same restricted
 * OpenCode provider wiring used for control-plane model calls. This is
 * deliberately not a Roomote task: it creates no work item or sandbox, runs
 * in the empty non-task directory, and exposes no executable tools.
 *
 * Candidate env values are sent only to a managed helper process. Reusing an
 * operator-supplied OpenCode server would validate that server's credentials
 * instead of the submitted values, so this path explicitly bypasses it.
 */
export async function validateNonTaskInference(params: {
  model: string;
  runtimeEnv: Partial<Record<string, string>>;
  timeoutMs?: number;
}): Promise<NonTaskInferenceValidationResult> {
  const startedAt = Date.now();
  const checkedAt = new Date(startedAt).toISOString();
  const timeoutMs =
    params.timeoutMs ?? NON_TASK_INFERENCE_VALIDATION_TIMEOUT_MS;
  const configuredModel = params.model.trim();
  const model = toBedrockMantleRuntimeModelId(configuredModel);
  const runtime = {
    model,
    resolvedModelRuntimeEnv: {
      ...params.runtimeEnv,
      R_MODEL: configuredModel,
      // Validation must exercise the model-backed provider config the task
      // runtime builds for this model. An operator-supplied OpenCode config
      // predates the provider being connected and would fail the canary with
      // ProviderModelNotFound.
      OPENCODE_CONFIG_CONTENT: '',
    },
  };

  try {
    if (!configuredModel.includes('/')) {
      throw new Error('ProviderModelNotFound: model must use provider/model');
    }

    // The prompt timeout only starts after the helper server lease. The
    // lease is already bounded by its own start timeout, and this deadline
    // aborts the session/prompt phase, keeping the save mutation to roughly
    // one timeoutMs of wall clock — while always awaiting the call to
    // completion. Returning before the call settles (a race) would let a
    // slow-starting validation discover an invalid key after the save
    // already went through.
    const deadlineController = new AbortController();
    const deadlineTimer = setTimeout(() => {
      deadlineController.abort(
        new Error(`Inference validation timed out after ${timeoutMs}ms.`),
      );
    }, timeoutMs);
    deadlineTimer.unref();

    let data;
    try {
      data = await runNonTaskSdkPrompt(
        {
          surface: NON_TASK_INFERENCE_SURFACES.inferenceValidation,
          prompt: 'Return an object with ok set to true.',
          timeoutMs,
        },
        runtime,
        {
          format: {
            type: 'json_schema',
            schema: {
              type: 'object',
              properties: { ok: { const: true, type: 'boolean' } },
              required: ['ok'],
              additionalProperties: false,
            },
            retryCount: 0,
          },
          parts: [
            {
              type: 'text',
              text: 'Return an object with ok set to true.',
            },
          ],
        },
        {
          ephemeral: true,
          promptErrorLabel: `OpenCode inference validation prompt failed (model ${model})`,
          signal: deadlineController.signal,
          useConfiguredServer: false,
        },
      );
    } finally {
      clearTimeout(deadlineTimer);
    }
    const structured = (data.info as { structured?: unknown }).structured;
    if (
      !structured ||
      typeof structured !== 'object' ||
      (structured as { ok?: unknown }).ok !== true
    ) {
      throw new Error('Validation response did not contain the expected data.');
    }

    return {
      success: true,
      checkedAt,
      latencyMs: Date.now() - startedAt,
      model,
    };
  } catch (error) {
    const classified = classifyNonTaskInferenceError(error);

    // The sanitized result hides the provider detail from the UI on purpose;
    // keep the detail in the server log so misclassifications stay
    // diagnosable. Provider rejections can echo the submitted credential
    // ("invalid API key sk-..."), so every candidate env value is redacted
    // from the detail before it reaches the log.
    // Every non-empty value is redacted, even implausibly short ones — a
    // noisier log line is preferable to leaking any real token.
    let detail = formatOpenCodeSdkError(error);
    for (const value of Object.values(params.runtimeEnv)) {
      if (value) {
        detail = detail.split(value).join('[redacted]');
      }
    }
    console.warn(
      `[validateNonTaskInference] ${model} failed (${classified.reason}): ${detail}`,
    );

    return {
      success: false,
      checkedAt,
      latencyMs: Date.now() - startedAt,
      model,
      ...classified,
    };
  }
}
