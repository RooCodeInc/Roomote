import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  evaluateJudgeFileCriteria,
  evaluateRepositoryJudgement,
} from '@roomote/cloud-agents/server/judge-file';
import { resolveJudgmentBackend } from '@roomote/cloud-agents/server/typesafe-judgment';
import { applyTaskModelSelectionToRun } from '@roomote/cloud-agents/server';
import { captureInstanceEvent } from '@roomote/telemetry/server';
import { redactSecrets } from '@roomote/communication/redact-secrets';
import {
  db,
  eq,
  isDeploymentExperimentEnabled,
  slackInstallations,
  recordVulnerabilityAssessment,
  stopTaskForAgentSafety,
  taskRuns,
} from '@roomote/db/server';

import {
  RunStatus,
  JUDGE_MAX_CRITERIA_PER_REQUEST,
  runEventSources,
  runEventTypes,
  communicationProviderSchema,
  getCommunicationChannelFromTaskPayload,
  getCommunicationProviderFromTaskPayload,
  getCommunicationThreadIdFromTaskPayload,
  computeProviderLaunchModes,
  computeProviderUsageLifecycleActions,
  environmentSetupStates,
  doneRunStatuses,
  dataVisualizationInputsSchema,
  queuedCommunicationMessageSchema,
  ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL,
  LLM_USAGE_COST_SOURCES,
  type AcpPersistedEnvelope,
  ACP_ENVELOPE_EVENT_TYPES,
  MODEL_FALLBACK_NOTICE_PAYLOAD_KEY,
  getDisplayModelProviderId,
  TASK_MODEL_ROLES,
  type TaskModelRole,
} from '@roomote/types';
import {
  getCommunicationMessages,
  peekTaskFollowUps,
  queueCommunicationMessage,
  removeTaskFollowUp,
} from '@roomote/communication/messages';
import {
  clearPendingCommunicationRequestUserInput,
  getCommunicationRequestUserInputAnswers,
  getCommunicationRequestUserInputConversationId,
  getPendingCommunicationRequestUserInput,
  queueCommunicationRequestUserInputAnswer,
  setPendingCommunicationRequestUserInput,
} from '@roomote/communication/request-user-input';
import {
  activateSlackRunReplyTarget,
  clearActiveSlackRunReplyTarget,
  clearPendingSlackRequestUserInput,
  getActiveSlackRunReplyTarget,
  getSlackThreadFooterText,
  getSlackStartedMessageData,
  getSlackMessages,
  getSlackRequestUserInputAnswers,
  queueSlackMessage,
  queueSlackRequestUserInputAnswer,
  setPendingSlackRequestUserInput,
} from '@roomote/slack';
import {
  agentSessionEventPayloadSchema,
  clearPendingLinearRequestUserInput,
  getLinearMessages,
  getLinearRequestUserInputAnswers,
  queueLinearMessage,
  queueLinearRequestUserInputAnswer,
  setPendingLinearRequestUserInput,
} from '@roomote/linear';
import { publishCommunicationRequestUserInput } from '../lib/communication-request-user-input';
import { publishFastAgentRequestUserInput } from '../lib/task-runs/publish-fast-agent-request-user-input';
import { reportToParentSession } from '../lib/task-runs/report-to-parent-session';
import { renderSlackLiveTaskCardForRun } from '../lib/task-runs/slack-live-task-stream';
import { notifyDirectWebTaskAttention } from '../lib/session-attention-notification';
import {
  authenticatedProcedure,
  isRunToken,
  runScoped,
  userOnlyProcedure,
  router,
} from '../trpc';

import {
  findTaskRun,
  findTaskRunRuntimeState,
  clearCommunicationAckReaction,
  updateTaskRun,
  updateTaskRunRuntimeState,
  touchTaskRunHeartbeat,
  dequeueTaskRun,
  dequeueResumeTaskRun,
  finishRun,
  revertPrCommit,
  createSnapshot,
  refreshGitHubTokenWithMetadata,
  fetchSnapshotEnv,
  recordTaskRunEvent,
  findToolConfigSourceRun,
  stampTaskRunMilestone,
  taskRunMilestoneFields,
  updateTaskRunEnvironmentSetup,
  recordTaskMessageEnvelope,
  recordTaskInferenceUsage,
  recordComputeProviderUsage,
  getMessageSources,
  setTaskHarnessSessionId,
  enqueueSlackPrInactivityCheck,
  getResolvedRuntimeEnvVars,
  getResolvedGitAuthor,
  findTaskRunByRunTokenClaims,
  claimShowWidgetFallbackDelivery,
  releaseShowWidgetFallbackDelivery,
  claimMissingChatCloseoutFallbackDelivery,
  releaseMissingChatCloseoutFallbackDelivery,
} from '../lib/task-runs';
import {
  findSlackConversationSubjectByUserId,
  recordSlackConversationMessageBestEffort,
} from '../lib/slack-conversation-log';

const parentSessionReportSchema = z.object({
  runId: z.number(),
  taskId: z.string().min(1),
  deliverySignature: z.string().regex(/^[a-f0-9]{64}$/),
  purpose: z.enum(['ack', 'progress', 'closeout', 'clarification']),
  message: z.string().trim().min(1),
  imageArtifactIds: z.array(z.string().min(1)).optional(),
  charts: dataVisualizationInputsSchema.optional(),
});

const runtimePersistedEnvelopeSchema = z
  .object({
    ts: z.number(),
    eventType: z
      .string()
      .regex(
        /^roomote_runtime\./,
        'eventType must start with "roomote_runtime."',
      ),
    role: z.enum(['user', 'assistant', 'system', 'tool']).nullable(),
    protocol: z.literal(ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL),
    contentBlocks: z.array(z.unknown()),
    metadata: z.record(z.string(), z.unknown()).nullable(),
    payload: z.record(z.string(), z.unknown()),
    logicalEventId: z.string().optional(),
    visibleInTranscript: z.boolean().optional(),
  })
  .transform((envelope) => envelope as AcpPersistedEnvelope);

const acpRequestUserInputQuestionOptionSchema = z.object({
  label: z.string(),
  description: z.string(),
});

const acpRequestUserInputQuestionSchema = z.object({
  id: z.string(),
  header: z.string(),
  question: z.string(),
  isOther: z.boolean(),
  isSecret: z.boolean(),
  options: z.array(acpRequestUserInputQuestionOptionSchema).optional(),
});

const acpRequestUserInputAnswersSchema = z.record(
  z.string(),
  z.object({
    answers: z.array(z.string()),
  }),
);

const workerReleaseMetadataSchema = z.object({
  workerReleaseTag: z.string().optional(),
  workerVersion: z.string().optional(),
  workerCommit: z.string().optional(),
});

const judgeFileCriterionInputSchema = z
  .object({
    id: z.string().min(1),
    rule: z.string().min(1),
  })
  .strict();

const judgeFileStateSchema = z
  .object({
    path: z.string().min(1),
    patch: z.string().max(100_000),
    patchTruncated: z.boolean(),
    finalContent: z.string().max(100_000),
    finalContentTruncated: z.boolean(),
  })
  .strict();

const judgeFileCriteriaInputSchema = z
  .object({
    runId: z.number(),
    state: judgeFileStateSchema,
    criteria: z
      .array(judgeFileCriterionInputSchema)
      .min(1)
      .max(JUDGE_MAX_CRITERIA_PER_REQUEST),
  })
  .strict();

const repositoryJudgementRequestSchema = z
  .object({
    kind: z.literal('judge'),
    rule: z.string().min(1).max(23000),
    evidence: z
      .array(
        z
          .object({
            path: z.string().min(1).max(4096),
            kind: z.enum(['patch', 'before', 'after', 'context']),
            line: z.number().int().positive(),
            text: z.string().max(23000),
            oid: z.string().max(64).optional(),
          })
          .strict(),
      )
      .max(2000),
    focusPaths: z.array(z.string().max(4096)).max(2000),
    complete: z.boolean(),
    unresolved: z.array(z.string().max(4096)).max(2000),
  })
  .strict()
  .refine(
    (request) => Buffer.byteLength(JSON.stringify(request)) <= 23000,
    'Judgement evidence exceeds the request budget',
  );

function runTokenOnlyScoped<T extends z.ZodType>(
  schema: T,
  extractRunId: keyof z.infer<T> | ((input: z.infer<T>) => number),
) {
  return authenticatedProcedure
    .input(schema)
    .use(async ({ ctx, input, next }) => {
      if (!isRunToken(ctx.auth)) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'This endpoint is only available to run tokens',
        });
      }

      const targetId =
        typeof extractRunId === 'function'
          ? extractRunId(input as z.output<T>)
          : (input as Record<string, unknown>)[extractRunId as string];

      if (targetId !== ctx.auth.runId) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Cannot access resources from a different run',
        });
      }

      const scopedRun = await findTaskRunByRunTokenClaims(ctx.auth);

      if (!scopedRun) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Cannot access resources from a different run',
        });
      }

      return next({ ctx: { ...ctx, runId: ctx.auth.runId } });
    });
}

const TASK_FALLBACK_ROLES = TASK_MODEL_ROLES.filter(
  (role): role is Exclude<TaskModelRole, 'orchestration'> =>
    role !== 'orchestration',
) as [
  Exclude<TaskModelRole, 'orchestration'>,
  ...Array<Exclude<TaskModelRole, 'orchestration'>>,
];

export const taskRunsRouter = router({
  findToolConfigSourceRun: runScoped(
    z.object({ runId: z.number() }),
    'runId',
  ).query(({ input }) => findToolConfigSourceRun(input.runId)),
  findFirstById: runScoped(z.number(), (id) => id).query(({ input }) =>
    findTaskRun(input),
  ),
  // Narrow snapshot for worker polling loops; avoids fetching large columns
  // (payload, prompt, result) every few seconds per active sandbox.
  findRuntimeStateById: runScoped(z.number(), (id) => id).query(({ input }) =>
    findTaskRunRuntimeState(input),
  ),
  update: runScoped(
    z.object({
      id: z.number(),
      status: z.nativeEnum(RunStatus).optional(),
      taskPhase: z.string().nullish(),
      sleepAt: z.date().nullish(),
      // `taskId` is intentionally NOT writable here. This mutation is
      // reachable with a run-scoped run token (held by the sandbox runtime),
      // and a run's task binding is what attribution, visibility, and PR
      // linkage hang off of. Letting the sandbox re-point its run at a
      // different task would corrupt run->task integrity; runs are bound to a
      // task at enqueue time and never re-parented. No worker code path sends
      // this field.
      // `actingUserId` is intentionally NOT writable here either. This
      // mutation is reachable with a run-scoped run token, which the sandbox
      // runtime holds. `task_runs.actingUserId` feeds actor-scoped credential
      // resolution (resolveActorScopedUserContext -> userApiKeys /
      // mcpConnections), so letting a run token set it would be a confused
      // deputy: a compromised sandbox could point the run at an arbitrary
      // user and read that user's decrypted keys / connections. Acting-user
      // reassignment is reserved for trusted server-side writers (web steer
      // in apps/web sandbox-session, pre-delivery sync in
      // apps/api sendMessageToTask and the webhook queue sites), which write
      // task_runs directly. Both fields sent by a run-token caller are
      // stripped by this schema.
      result: z.record(z.string(), z.unknown()).optional(),
    }),
    'id',
  ).mutation(({ input: { id, ...values } }) => updateTaskRun(id, values)),
  updateRuntimeState: runScoped(
    z.object({
      id: z.number(),
      taskPhase: z.string().nullish(),
      sleepAt: z.date().nullish(),
    }),
    'id',
  ).mutation(({ input: { id, taskPhase, sleepAt } }) =>
    updateTaskRunRuntimeState(id, {
      taskPhase: taskPhase ?? null,
      sleepAt: sleepAt ?? null,
    }),
  ),
  notifyUserAttention: runScoped(
    z.object({
      id: z.number(),
      eventId: z.string().min(1),
      kind: z.enum(['result_ready', 'input_needed']),
      presentationKind: z.enum(['response', 'error', 'input']).optional(),
    }),
    'id',
  ).mutation(({ input: { id, eventId, kind, presentationKind } }) =>
    notifyDirectWebTaskAttention({
      runId: id,
      eventId,
      kind,
      presentationKind:
        presentationKind ?? (kind === 'input_needed' ? 'input' : 'response'),
    }),
  ),
  touchTaskRunHeartbeat: runScoped(
    z.object({
      id: z.number(),
      heartbeatAt: z.date().nullish(),
    }),
    'id',
  ).mutation(({ input: { id, heartbeatAt } }) =>
    touchTaskRunHeartbeat(id, heartbeatAt ?? new Date()),
  ),
  stampMilestone: runScoped(
    z.object({
      runId: z.number(),
      field: z.enum(taskRunMilestoneFields),
      at: z.date().nullish(),
      launchMode: z.enum(computeProviderLaunchModes).optional(),
    }),
    'runId',
  ).mutation(({ input: { runId, field, at, launchMode } }) =>
    stampTaskRunMilestone({
      runId,
      field,
      at: at ?? undefined,
      launchMode,
    }),
  ),
  updateEnvironmentSetup: runScoped(
    z.object({
      runId: z.number(),
      state: z.enum(environmentSetupStates),
      completedAt: z.date().nullish(),
    }),
    'runId',
  ).mutation(({ input: { runId, state, completedAt } }) =>
    updateTaskRunEnvironmentSetup({
      runId,
      state,
      completedAt: completedAt ?? undefined,
    }),
  ),
  dequeue: runScoped(
    z.object({ runId: z.number() }).merge(workerReleaseMetadataSchema),
    'runId',
  ).mutation(({ ctx, input }) => dequeueTaskRun(ctx.auth, input)),
  resume: runScoped(
    z.object({ runId: z.number() }).merge(workerReleaseMetadataSchema),
    'runId',
  ).mutation(({ ctx, input }) => dequeueResumeTaskRun(ctx.auth, input)),
  done: runScoped(
    z.object({
      id: z.number(),
      status: z.enum(doneRunStatuses),
      error: z.string().optional(),
    }),
    'id',
  ).mutation(({ input }) => finishRun(input)),
  recordEvent: runScoped(
    z.object({
      runId: z.number(),
      source: z.enum(runEventSources),
      eventType: z.enum(runEventTypes),
      message: z.string().optional(),
      details: z.record(z.string(), z.unknown()).optional(),
    }),
    'runId',
  ).mutation(({ input }) => recordTaskRunEvent(input)),
  recordMessageEnvelope: runTokenOnlyScoped(
    z.object({
      runId: z.number(),
      taskId: z.string(),
      envelope: runtimePersistedEnvelopeSchema,
    }),
    'runId',
  ).mutation(({ ctx, input }) => {
    // Deployment-principal run tokens carry no human user; leave the
    // attribution unset so the envelope persists without a user id.
    const userId =
      'userId' in ctx.auth ? (ctx.auth.userId ?? undefined) : undefined;

    return recordTaskMessageEnvelope({
      runId: input.runId,
      taskId: input.taskId,
      userId,
      envelope: input.envelope,
    });
  }),
  applyModelFallback: runTokenOnlyScoped(
    z.object({
      runId: z.number(),
      taskId: z.string(),
      sessionId: z.string().optional(),
      role: z.enum(TASK_FALLBACK_ROLES),
      fromModelId: z.string().min(1),
      toModelId: z.string().min(1),
      toReasoningEffort: z
        .enum(['low', 'medium', 'high', 'xhigh', 'max'])
        .nullable(),
      errorSummary: z.string().min(1).max(280),
      trigger: z.enum(['immediate', 'after_retries']),
    }),
    'runId',
  ).mutation(async ({ ctx, input }) => {
    const run = await findTaskRun(input.runId);
    const payload = run?.payload;
    const activeModel =
      input.role === 'coding' || input.role === 'codeReview'
        ? payload?.harnessModelOverrides?.['opencode-server']
        : payload?.modelRoleOverrides?.[input.role]?.model;
    if (activeModel && activeModel !== input.fromModelId) {
      return { status: 'already_applied' as const };
    }

    const selection = await applyTaskModelSelectionToRun({
      runId: input.runId,
      role:
        input.role === 'coding' || input.role === 'codeReview'
          ? 'coding'
          : input.role,
      model: input.toModelId,
      reasoningEffort: input.toReasoningEffort,
      expectedModel: input.fromModelId,
    });
    if (!selection.applied) {
      return { status: 'already_applied' as const };
    }
    const fromProvider =
      getDisplayModelProviderId(input.fromModelId) ?? 'opencode';
    const toProvider = getDisplayModelProviderId(input.toModelId) ?? 'opencode';
    const safeErrorSummary = redactSecrets(input.errorSummary).slice(0, 280);
    const notice = {
      role: input.role,
      trigger: input.trigger,
      fromProvider,
      fromModelId: input.fromModelId,
      errorSummary: safeErrorSummary,
      toProvider,
      toModelId: input.toModelId,
      toReasoningEffort: input.toReasoningEffort,
    };
    const envelope = {
      ts: Date.now(),
      eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
      role: 'assistant',
      protocol: ROOMOTE_RUNTIME_TASK_MESSAGE_PROTOCOL,
      contentBlocks: [{ type: 'text', text: 'Switching to fallback model' }],
      metadata: {
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        [MODEL_FALLBACK_NOTICE_PAYLOAD_KEY]: notice,
      },
      payload: {
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        text: 'Switching to fallback model',
        [MODEL_FALLBACK_NOTICE_PAYLOAD_KEY]: notice,
      },
    } as unknown as AcpPersistedEnvelope;
    const userId =
      'userId' in ctx.auth ? (ctx.auth.userId ?? undefined) : undefined;
    await recordTaskMessageEnvelope({
      runId: input.runId,
      taskId: input.taskId,
      userId,
      envelope,
    });
    void captureInstanceEvent('model_fallback_switched', {
      fromProvider,
      fromModel: input.fromModelId,
      toProvider,
      toModel: input.toModelId,
    });
    return { status: 'applied' as const };
  }),
  recordInferenceUsage: runTokenOnlyScoped(
    z.object({
      runId: z.number(),
      harnessSessionId: z.string(),
      messageId: z.string(),
      providerId: z.string().nullable().optional(),
      modelId: z.string().nullable().optional(),
      agent: z.string().nullable().optional(),
      inputTokens: z.number().int().nonnegative().nullable().optional(),
      outputTokens: z.number().int().nonnegative().nullable().optional(),
      reasoningTokens: z.number().int().nonnegative().nullable().optional(),
      cacheReadTokens: z.number().int().nonnegative().nullable().optional(),
      cacheWriteTokens: z.number().int().nonnegative().nullable().optional(),
      totalTokens: z.number().int().nonnegative().nullable().optional(),
      contextTokens: z.number().int().nonnegative().nullable().optional(),
      costMicroUsd: z.number().int().nonnegative().nullable().optional(),
      costSource: z.enum(LLM_USAGE_COST_SOURCES).nullable().optional(),
      messageCreatedAt: z.date().nullable().optional(),
      messageCompletedAt: z.date().nullable().optional(),
      details: z.record(z.string(), z.unknown()).nullable().optional(),
    }),
    'runId',
  ).mutation(({ input }) => recordTaskInferenceUsage(input)),
  claimShowWidgetFallbackDelivery: runTokenOnlyScoped(
    z.object({
      runId: z.number(),
      toolCallId: z.string().trim().min(1).max(500),
    }),
    'runId',
  ).mutation(({ input }) => claimShowWidgetFallbackDelivery(input)),
  releaseShowWidgetFallbackDelivery: runTokenOnlyScoped(
    z.object({
      runId: z.number(),
      toolCallId: z.string().trim().min(1).max(500),
    }),
    'runId',
  ).mutation(({ input }) => releaseShowWidgetFallbackDelivery(input)),
  claimMissingChatCloseoutFallbackDelivery: runTokenOnlyScoped(
    z.object({
      runId: z.number(),
      completionId: z.string().trim().min(1).max(500),
    }),
    'runId',
  ).mutation(({ input }) => claimMissingChatCloseoutFallbackDelivery(input)),
  releaseMissingChatCloseoutFallbackDelivery: runTokenOnlyScoped(
    z.object({
      runId: z.number(),
      completionId: z.string().trim().min(1).max(500),
    }),
    'runId',
  ).mutation(({ input }) => releaseMissingChatCloseoutFallbackDelivery(input)),
  recordComputeProviderUsage: runScoped(
    z.object({
      runId: z.number(),
      lifecycleAction: z.enum(computeProviderUsageLifecycleActions),
      completedAt: z.date().nullable().optional(),
      activeCpuDurationMs: z.number().int().nonnegative().nullable().optional(),
      observedMemoryMibMilliseconds: z
        .number()
        .int()
        .nonnegative()
        .nullable()
        .optional(),
      networkIngressBytes: z.number().int().nonnegative().nullable().optional(),
      networkEgressBytes: z.number().int().nonnegative().nullable().optional(),
      sampledCpuUsageNsTotal: z
        .number()
        .int()
        .nonnegative()
        .nullable()
        .optional(),
      sampledMemoryUsageBytes: z
        .number()
        .int()
        .nonnegative()
        .nullable()
        .optional(),
      sampledMemoryPeakUsageBytes: z
        .number()
        .int()
        .nonnegative()
        .nullable()
        .optional(),
      details: z.record(z.string(), z.unknown()).nullable().optional(),
    }),
    'runId',
  ).mutation(({ input }) => recordComputeProviderUsage(input)),
  getMessageSources: runScoped(z.object({ runId: z.number() }), 'runId').query(
    ({ input }) => getMessageSources(input.runId),
  ),
  // Run-token only: the card is a worker-driven surface, and letting any
  // authenticated caller rewrite a card by run id would let them put
  // arbitrary text on another task's card.
  renderSlackLiveTaskCard: runScoped(
    z.object({
      runId: z.number(),
      status: z.enum(['in_progress', 'complete', 'error']),
      details: z.string().optional(),
      output: z.string().optional(),
    }),
    'runId',
  )
    .use(({ ctx, next }) => {
      if (!isRunToken(ctx.auth)) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'This endpoint is only available to run tokens',
        });
      }
      return next();
    })
    .mutation(({ input }) =>
      renderSlackLiveTaskCardForRun(input.runId, {
        status: input.status,
        ...(input.details ? { details: input.details } : {}),
        ...(input.output ? { output: input.output } : {}),
      }),
    ),
  getResolvedGitAuthor: runScoped(
    z.object({ runId: z.number() }),
    'runId',
  ).query(({ input }) => getResolvedGitAuthor(input.runId)),
  setHarnessSessionId: runScoped(
    z.object({
      runId: z.number(),
      harnessSessionId: z.string(),
    }),
    'runId',
  ).mutation(({ input }) => setTaskHarnessSessionId(input)),
  stopForAgentSafety: runScoped(
    z.object({
      runId: z.number(),
      reason: z.enum([
        'identical_tool_loop',
        'pass_step_limit',
        'pass_tool_limit',
        'pass_time_limit',
        'task_request_limit',
      ]),
      details: z
        .object({
          sessionId: z.string().max(200).optional(),
          steps: z.number().int().nonnegative().optional(),
          completedTools: z.number().int().nonnegative().optional(),
          identicalCompletions: z.number().int().nonnegative().optional(),
          elapsedMs: z.number().nonnegative().optional(),
        })
        .optional(),
    }),
    'runId',
  ).mutation(async ({ input }) => {
    const run = await db.query.taskRuns.findFirst({
      where: eq(taskRuns.id, input.runId),
      columns: { taskId: true },
    });
    if (!run?.taskId) throw new TRPCError({ code: 'NOT_FOUND' });
    await stopTaskForAgentSafety({ taskId: run.taskId, ...input });
  }),
  createSnapshot: runScoped(
    z.object({
      runId: z.number(),
      sandboxId: z.string(),
      snapshotIntentId: z.string().optional(),
      triggerPath: z.string().optional(),
    }),
    'runId',
  ).mutation(async ({ input }) => {
    const enqueued = await createSnapshot(input);
    return { enqueued };
  }),
  enqueueSlackPrInactivityCheck: runScoped(
    z.object({
      runId: z.number(),
      completionText: z.string().optional(),
    }),
    'runId',
  ).mutation(({ input }) => enqueueSlackPrInactivityCheck(input)),
  revertPrCommit: userOnlyProcedure
    .input(
      z.object({
        repo: z
          .string()
          .regex(/^[\w.-]+\/[\w.-]+$/, 'Invalid repository format'),
        prNumber: z.number().int().positive(),
        commitSha: z
          .string()
          .regex(
            /^[0-9a-f]{40}$/,
            'Invalid commit SHA - must be 40 characters',
          ),
      }),
    )
    .mutation(async ({ ctx, input }) => revertPrCommit(ctx.auth, input)),
  getSlackMessages: runScoped(z.object({ runId: z.number() }), 'runId').query(
    async ({ input }) => getSlackMessages(input.runId),
  ),
  getActiveSlackReplyTarget: runScoped(
    z.object({ runId: z.number() }),
    'runId',
  ).query(({ input }) => getActiveSlackRunReplyTarget(input.runId)),
  activateSlackReplyTarget: runScoped(
    z.object({ runId: z.number(), messageTs: z.string().min(1) }),
    'runId',
  ).mutation(({ input }) => activateSlackRunReplyTarget(input)),
  clearActiveSlackReplyTarget: runScoped(
    z.object({ runId: z.number() }),
    'runId',
  ).mutation(({ input }) => clearActiveSlackRunReplyTarget(input.runId)),
  getCommunicationMessages: runScoped(
    z.object({
      runId: z.number(),
      provider: communicationProviderSchema,
    }),
    'runId',
  ).query(async ({ input }) =>
    getCommunicationMessages(input.provider, input.runId),
  ),
  queueSlackMessage: runTokenOnlyScoped(
    z.object({
      runId: z.number(),
      message: z.object({
        text: z.string(),
        user: z.string(),
        userId: z.string().optional(),
        ts: z.string(),
        channel: z.string().optional(),
        threadTs: z.string().optional(),
        images: z.array(z.string()).optional(),
        formattedPrompt: z.string().optional(),
      }),
    }),
    'runId',
  ).mutation(async ({ input }) =>
    queueSlackMessage(input.runId, input.message),
  ),
  queueCommunicationMessage: runTokenOnlyScoped(
    z.object({
      runId: z.number(),
      provider: communicationProviderSchema,
      message: queuedCommunicationMessageSchema,
    }),
    'runId',
  ).mutation(async ({ input }) =>
    queueCommunicationMessage(input.provider, input.runId, input.message),
  ),
  // Sandboxed workers have no Redis access, so they drain API-queued task
  // follow-ups through these procedures instead of reading the list directly.
  peekTaskFollowUps: runTokenOnlyScoped(
    z.object({ runId: z.number() }),
    'runId',
  ).query(({ input }) => peekTaskFollowUps(input.runId)),
  removeTaskFollowUp: runTokenOnlyScoped(
    z.object({ runId: z.number(), raw: z.string() }),
    'runId',
  ).mutation(({ input }) => removeTaskFollowUp(input.runId, input.raw)),
  getSlackStartedMessageData: runScoped(
    z.object({ runId: z.number() }),
    'runId',
  ).query(async ({ input }) => getSlackStartedMessageData(input.runId)),
  getSlackThreadFooterText: runScoped(
    z.object({
      runId: z.number(),
      slackChannelId: z.string(),
      threadTs: z.string(),
      taskUrl: z.string().url(),
    }),
    'runId',
  ).query(async ({ input }) => {
    const taskRun = await findTaskRun(input.runId);

    if (!taskRun) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'Task run not found',
      });
    }

    return getSlackThreadFooterText({
      taskUrl: input.taskUrl,
      taskId: taskRun.taskId,
      prRepo: null,
      prNumber: null,
      channelId: input.slackChannelId,
      threadTs: input.threadTs,
    });
  }),
  recordOutboundSlackConversationMessage: runScoped(
    z.object({
      runId: z.number(),
      slackChannelId: z.string(),
      conversationKind: z.enum(['dm', 'thread']),
      threadTs: z.string().optional(),
      messageTs: z.string(),
      source: z.string(),
      text: z.string().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    }),
    'runId',
  ).mutation(async ({ input }) => {
    const taskRun = await findTaskRun(input.runId);

    if (!taskRun?.actingUserId) {
      return;
    }

    const slackInstallation = await db.query.slackInstallations.findFirst({
      where: eq(slackInstallations.isActive, true),
      columns: {
        teamId: true,
      },
    });

    if (!slackInstallation?.teamId) {
      return;
    }

    const subject = await findSlackConversationSubjectByUserId({
      userId: taskRun.actingUserId,
      slackTeamId: slackInstallation.teamId,
    });

    if (!subject) {
      return;
    }

    await recordSlackConversationMessageBestEffort({
      logContext: 'sdk.taskRuns.recordOutboundSlackConversationMessage',
      ...subject,
      slackChannelId: input.slackChannelId,
      conversationKind: input.conversationKind,
      threadTs: input.threadTs ?? null,
      messageTs: input.messageTs,
      direction: 'outbound',
      authorKind: 'roomote',
      source: input.source,
      text: input.text,
      taskId: taskRun.taskId,
      runId: taskRun.id,
      metadata: input.metadata,
    });
  }),
  setPendingSlackRequestUserInput: runScoped(
    z.object({
      runId: z.number(),
      threadId: z.string(),
      requestId: z.string(),
      taskId: z.string(),
      questions: z.array(acpRequestUserInputQuestionSchema),
      promptMessageTs: z.string().optional(),
    }),
    'runId',
  ).mutation(async ({ input }) =>
    setPendingSlackRequestUserInput(input.threadId, {
      requestId: input.requestId,
      runId: input.runId,
      taskId: input.taskId,
      questions: input.questions,
      promptMessageTs: input.promptMessageTs,
    }),
  ),
  publishFastAgentRequestUserInput: runScoped(
    z.object({
      runId: z.number(),
      requestId: z.string(),
      taskId: z.string(),
      questions: z.array(acpRequestUserInputQuestionSchema),
    }),
    'runId',
  ).mutation(async ({ input }) => publishFastAgentRequestUserInput(input)),
  reportToParentSession: runScoped(parentSessionReportSchema, 'runId').mutation(
    async ({ input }) => reportToParentSession(input),
  ),
  reportVulnerabilityAssessment: runScoped(
    z.object({
      runId: z.number().int().positive(),
      state: z.enum(['not_affected', 'blocked', 'fix_proposed']),
      evidence: z.string().trim().min(20).max(8000),
    }),
    'runId',
  ).mutation(async ({ input }) => {
    const run = await findTaskRun(input.runId);
    if (!run) throw new TRPCError({ code: 'NOT_FOUND' });
    return recordVulnerabilityAssessment({
      taskId: run.taskId,
      state: input.state,
      evidence: input.evidence,
    });
  }),
  // N-1 compatibility for workers that were already running when the
  // coding-task-facing tool was renamed to report_to_parent_session.
  relayFastAgentChildChatReply: runScoped(
    parentSessionReportSchema,
    'runId',
  ).mutation(async ({ input }) => reportToParentSession(input)),
  clearPendingSlackRequestUserInput: runScoped(
    z.object({
      runId: z.number(),
      threadId: z.string(),
      requestId: z.string().optional(),
    }),
    'runId',
  ).mutation(async ({ input }) =>
    clearPendingSlackRequestUserInput(input.threadId, {
      requestId: input.requestId,
      runId: input.runId,
    }),
  ),
  getSlackRequestUserInputAnswers: runScoped(
    z.object({ runId: z.number() }),
    'runId',
  ).query(async ({ input }) => getSlackRequestUserInputAnswers(input.runId)),
  queueSlackRequestUserInputAnswer: runScoped(
    z.object({
      runId: z.number(),
      requestId: z.string(),
      answers: acpRequestUserInputAnswersSchema,
      user: z.string(),
      userId: z.string().optional(),
      ts: z.string(),
    }),
    'runId',
  ).mutation(async ({ input }) =>
    queueSlackRequestUserInputAnswer(input.runId, {
      requestId: input.requestId,
      answers: input.answers,
      user: input.user,
      userId: input.userId,
      ts: input.ts,
    }),
  ),
  getLinearMessages: runScoped(z.object({ runId: z.number() }), 'runId').query(
    async ({ input }) => getLinearMessages(input.runId),
  ),
  queueLinearMessage: runTokenOnlyScoped(
    z.object({
      runId: z.number(),
      sessionId: z.string(),
      payload: agentSessionEventPayloadSchema,
      userId: z.string().optional(),
    }),
    'runId',
  ).mutation(async ({ input }) =>
    queueLinearMessage(
      input.runId,
      input.sessionId,
      input.payload,
      input.userId,
    ),
  ),
  setPendingLinearRequestUserInput: runScoped(
    z.object({
      runId: z.number(),
      sessionId: z.string(),
      requestId: z.string(),
      taskId: z.string(),
      questions: z.array(acpRequestUserInputQuestionSchema),
    }),
    'runId',
  ).mutation(async ({ input }) =>
    setPendingLinearRequestUserInput(input.sessionId, {
      requestId: input.requestId,
      runId: input.runId,
      taskId: input.taskId,
      sessionId: input.sessionId,
      questions: input.questions,
    }),
  ),
  clearPendingLinearRequestUserInput: runScoped(
    z.object({
      runId: z.number(),
      sessionId: z.string(),
      requestId: z.string().optional(),
    }),
    'runId',
  ).mutation(async ({ input }) =>
    clearPendingLinearRequestUserInput(
      input.sessionId,
      input.requestId ? { requestId: input.requestId } : undefined,
    ),
  ),
  getLinearRequestUserInputAnswers: runScoped(
    z.object({ runId: z.number() }),
    'runId',
  ).query(async ({ input }) => getLinearRequestUserInputAnswers(input.runId)),
  queueLinearRequestUserInputAnswer: runScoped(
    z.object({
      runId: z.number(),
      requestId: z.string(),
      answers: acpRequestUserInputAnswersSchema,
      userId: z.string().optional(),
      timestamp: z.number(),
    }),
    'runId',
  ).mutation(async ({ input }) =>
    queueLinearRequestUserInputAnswer(input.runId, {
      requestId: input.requestId,
      answers: input.answers,
      userId: input.userId,
      timestamp: input.timestamp,
    }),
  ),
  publishDiscordRequestUserInput: runScoped(
    z.object({
      runId: z.number(),
      requestId: z.string(),
      taskId: z.string(),
      questions: z.array(acpRequestUserInputQuestionSchema),
    }),
    'runId',
  ).mutation(async ({ input }) => {
    const taskRun = await findTaskRun(input.runId);
    if (!taskRun) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Task run ${input.runId} not found`,
      });
    }

    const provider =
      getCommunicationProviderFromTaskPayload(taskRun.payload) ?? 'discord';
    if (
      provider !== 'discord' &&
      provider !== 'telegram' &&
      provider !== 'teams' &&
      provider !== 'agentmail'
    ) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `request_user_input publish is not supported for provider ${provider}`,
      });
    }

    const channelId = getCommunicationChannelFromTaskPayload(taskRun.payload);
    const threadId = getCommunicationThreadIdFromTaskPayload(taskRun.payload);
    const conversationId = getCommunicationRequestUserInputConversationId({
      channelId,
      threadId,
    });
    const existing = conversationId
      ? await getPendingCommunicationRequestUserInput(provider, conversationId)
      : null;
    // Reuse any pending prompt for this run so mid-flight question enrichment
    // edits one message instead of posting a second shell.
    const existingForRequest =
      existing &&
      existing.runId === input.runId &&
      existing.status === 'pending'
        ? existing
        : null;

    return publishCommunicationRequestUserInput({
      runId: input.runId,
      taskId: input.taskId,
      payload: taskRun.payload,
      request: {
        requestId: input.requestId,
        questions: input.questions,
      },
      existing: existingForRequest,
    });
  }),
  publishCommunicationRequestUserInput: runScoped(
    z.object({
      runId: z.number(),
      requestId: z.string(),
      taskId: z.string(),
      questions: z.array(acpRequestUserInputQuestionSchema),
    }),
    'runId',
  ).mutation(async ({ input }) => {
    // Alias: same implementation resolve provider from the task payload.
    const taskRun = await findTaskRun(input.runId);
    if (!taskRun) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Task run ${input.runId} not found`,
      });
    }

    const provider =
      getCommunicationProviderFromTaskPayload(taskRun.payload) ?? 'discord';
    if (
      provider !== 'discord' &&
      provider !== 'telegram' &&
      provider !== 'teams' &&
      provider !== 'agentmail'
    ) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `request_user_input publish is not supported for provider ${provider}`,
      });
    }

    const channelId = getCommunicationChannelFromTaskPayload(taskRun.payload);
    const threadId = getCommunicationThreadIdFromTaskPayload(taskRun.payload);
    const conversationId = getCommunicationRequestUserInputConversationId({
      channelId,
      threadId,
    });
    const existing = conversationId
      ? await getPendingCommunicationRequestUserInput(provider, conversationId)
      : null;
    const existingForRequest =
      existing &&
      existing.runId === input.runId &&
      existing.status === 'pending'
        ? existing
        : null;

    return publishCommunicationRequestUserInput({
      runId: input.runId,
      taskId: input.taskId,
      payload: taskRun.payload,
      request: {
        requestId: input.requestId,
        questions: input.questions,
      },
      existing: existingForRequest,
    });
  }),
  setPendingCommunicationRequestUserInput: runScoped(
    z.object({
      runId: z.number(),
      provider: communicationProviderSchema,
      conversationId: z.string(),
      requestId: z.string(),
      taskId: z.string(),
      questions: z.array(acpRequestUserInputQuestionSchema),
      promptMessageId: z.string().optional(),
      currentQuestionIndex: z.number().optional(),
    }),
    'runId',
  ).mutation(async ({ input }) =>
    setPendingCommunicationRequestUserInput(
      input.provider,
      input.conversationId,
      {
        requestId: input.requestId,
        runId: input.runId,
        taskId: input.taskId,
        questions: input.questions,
        promptMessageId: input.promptMessageId,
        currentQuestionIndex: input.currentQuestionIndex,
      },
    ),
  ),
  clearPendingCommunicationRequestUserInput: runScoped(
    z.object({
      runId: z.number(),
      provider: communicationProviderSchema,
      conversationId: z.string(),
      requestId: z.string().optional(),
    }),
    'runId',
  ).mutation(async ({ input }) =>
    clearPendingCommunicationRequestUserInput(
      input.provider,
      input.conversationId,
      { requestId: input.requestId, runId: input.runId },
    ),
  ),
  /**
   * Worker onStart hook: drop the Discord intake 👀 reaction once the runtime
   * is live (Slack parity). Soft/no-op for non-Discord runs.
   */
  clearCommunicationAckReaction: runScoped(
    z.object({
      runId: z.number(),
    }),
    'runId',
  ).mutation(async ({ input }) => clearCommunicationAckReaction(input)),
  getCommunicationRequestUserInputAnswers: runScoped(
    z.object({
      runId: z.number(),
      provider: communicationProviderSchema,
    }),
    'runId',
  ).query(async ({ input }) =>
    getCommunicationRequestUserInputAnswers(input.provider, input.runId),
  ),
  queueCommunicationRequestUserInputAnswer: runScoped(
    z.object({
      runId: z.number(),
      provider: communicationProviderSchema,
      requestId: z.string(),
      answers: acpRequestUserInputAnswersSchema,
      userId: z.string().optional(),
      timestamp: z.number(),
    }),
    'runId',
  ).mutation(async ({ input }) =>
    queueCommunicationRequestUserInputAnswer(input.provider, input.runId, {
      requestId: input.requestId,
      answers: input.answers,
      userId: input.userId,
      timestamp: input.timestamp,
    }),
  ),
  fetchSnapshotEnv: runScoped(z.object({ runId: z.number() }), 'runId').query(
    ({ ctx, input }) => fetchSnapshotEnv(ctx.auth, input),
  ),
  getResolvedRuntimeEnvVars: runScoped(
    z.object({ runId: z.number() }),
    'runId',
  ).query(({ ctx, input }) => getResolvedRuntimeEnvVars(ctx.auth, input)),

  isJevgrepEnabled: runScoped(z.object({ runId: z.number() }), 'runId').query(
    async () => {
      if (!(await isDeploymentExperimentEnabled('jevgrep'))) return false;
      const backend = await resolveJudgmentBackend({ bypassCache: true });
      return Boolean(backend && backend.provider !== 'roomote');
    },
  ),

  isRepositoryJudgementEnabled: runTokenOnlyScoped(
    z.object({ runId: z.number() }),
    'runId',
  ).query(async () => {
    if (!(await isDeploymentExperimentEnabled('judgement'))) return false;
    const backend = await resolveJudgmentBackend({ bypassCache: true });
    return Boolean(backend && backend.provider !== 'roomote');
  }),

  evaluateRepositoryJudgement: runTokenOnlyScoped(
    z
      .object({ runId: z.number(), request: repositoryJudgementRequestSchema })
      .strict(),
    'runId',
  ).mutation(async ({ input }) => {
    try {
      const run = await db.query.taskRuns.findFirst({
        where: eq(taskRuns.id, input.runId),
        columns: { taskId: true },
      });
      if (!run?.taskId) throw new TRPCError({ code: 'NOT_FOUND' });
      const answer = await evaluateRepositoryJudgement(
        input.request,
        run.taskId,
      );
      return answer
        ? { kind: 'answered' as const, answer }
        : { kind: 'unavailable' as const };
    } catch {
      return { kind: 'error' as const };
    }
  }),

  // Retained for workers from the previous release.
  evaluateJudgeFileCriteria: runTokenOnlyScoped(
    judgeFileCriteriaInputSchema,
    'runId',
  ).mutation(async ({ input }) => {
    try {
      const run = await db.query.taskRuns.findFirst({
        where: eq(taskRuns.id, input.runId),
        columns: { taskId: true },
      });
      if (!run?.taskId) throw new TRPCError({ code: 'NOT_FOUND' });
      const evaluations = await evaluateJudgeFileCriteria({
        taskId: run.taskId,
        state: input.state,
        criteria: input.criteria,
      });

      return evaluations
        ? { kind: 'answered' as const, evaluations }
        : { kind: 'unavailable' as const };
    } catch {
      // The worker turns this into a privacy-safe visible warning and keeps
      // task completion fail-open, matching other optional judgment surfaces.
      return { kind: 'error' as const };
    }
  }),

  refreshGitHubTokenWithMetadata: runScoped(
    z.object({ runId: z.number() }),
    'runId',
  ).mutation(({ ctx, input }) =>
    refreshGitHubTokenWithMetadata(ctx.auth, input.runId),
  ),
});
