import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';

import {
  and,
  createCustomAutomation,
  db,
  deleteCustomAutomation,
  eq,
  getDeploymentTaskModelOptions,
  getCustomAutomationById,
  isDeploymentExperimentEnabled,
  listCustomAutomationConditionRuns,
  isNull,
  listCustomAutomations,
  updateCustomAutomation,
  users,
} from '@roomote/db/server';
import {
  CUSTOM_AUTOMATION_DESTINATION_CAPABILITIES,
  listConnectedCommunicationProviders,
  listAvailableAgentMailOutboundIdentities,
  canStartAgentMailConversationWithUser,
  resolveCustomAutomationSchedule,
  resolveDefaultAutomationTarget,
  runCustomAutomationNow,
} from '@roomote/sdk/server';
import {
  ALL_REPOSITORIES,
  AUTOMATION_TARGET_EMAIL_IDENTITY_KEY,
  FAST_EXECUTION,
  REASONING_EFFORT_VALUES,
  AUTOMATION_RESULT_PRIORITIES,
  CUSTOM_AUTOMATION_LAUNCH_CRITERIA_MAX_LENGTH,
  CUSTOM_AUTOMATION_PROMPT_MAX_LENGTH,
  customAutomationRunWhenSchema,
  webhookCorrelationKeySchema,
  getAutomationTargetEmailIdentityId,
  getAutomationTargetKind,
  type BackgroundAutomationProvider,
  type CustomAutomationScheduleMode,
  type OptionalAutomationTarget,
  type ReasoningEffort,
} from '@roomote/types';
import { isBackgroundAutomationUserTargetKind } from '@roomote/types';
import { toActivationAutomationDestinationProvider } from '@roomote/telemetry';
import { captureActivationCustomAutomationChanged } from '@roomote/telemetry/server';

import type { Variables } from '../../types';
import type { McpAuth } from '../mcp/middleware';
import { resolveActingUserIdOrNull } from '../mcp/proxy-utils';

type CustomAutomationVariables = Variables & {
  mcpAuth: McpAuth;
  customAutomationUser: { id: string; role: string };
};

const modelSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^/\s]+\/.+$/u, 'Model must use provider/model format.');

const environmentTargetSchema = z.union([
  z.guid(),
  z.literal(ALL_REPOSITORIES),
  z.literal(FAST_EXECUTION),
]);

const writeSchema = z.object({
  webhookCorrelationKey: webhookCorrelationKeySchema.nullable().optional(),
  name: z.string().trim().min(1).max(100),
  prompt: z.string().trim().min(1).max(CUSTOM_AUTOMATION_PROMPT_MAX_LENGTH),
  enabled: z.boolean().default(true),
  resultPriority: z.enum(AUTOMATION_RESULT_PRIORITIES).default('normal'),
  schedule: z.string().trim().min(1).max(500),
  model: modelSchema.optional(),
  reasoningEffort: z.enum(REASONING_EFFORT_VALUES).nullable().optional(),
  environmentId: environmentTargetSchema,
  targetProvider: z
    .enum(['slack', 'discord', 'teams', 'telegram', 'email'])
    .optional(),
  targetMode: z.enum(['channel', 'direct_message']).optional(),
  targetChannelId: z.string().trim().min(1).max(160).optional(),
  runWhen: customAutomationRunWhenSchema.nullable().optional(),
  launchCriteria: z
    .string()
    .trim()
    .max(CUSTOM_AUTOMATION_LAUNCH_CRITERIA_MAX_LENGTH)
    .nullable()
    .optional(),
});

const updateSchema = z.object({
  webhookCorrelationKey: webhookCorrelationKeySchema.nullable().optional(),
  name: z.string().trim().min(1).max(100).optional(),
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(CUSTOM_AUTOMATION_PROMPT_MAX_LENGTH)
    .optional(),
  enabled: z.boolean().optional(),
  resultPriority: z.enum(AUTOMATION_RESULT_PRIORITIES).optional(),
  schedule: z.string().trim().min(1).max(500).optional(),
  model: modelSchema.nullable().optional(),
  reasoningEffort: z.enum(REASONING_EFFORT_VALUES).nullable().optional(),
  environmentId: environmentTargetSchema.optional(),
  targetProvider: z
    .enum(['slack', 'discord', 'teams', 'telegram', 'email'])
    .nullable()
    .optional(),
  targetMode: z.enum(['channel', 'direct_message']).optional(),
  targetChannelId: z.string().trim().min(1).max(160).optional(),
  runWhen: customAutomationRunWhenSchema.nullable().optional(),
  launchCriteria: z
    .string()
    .trim()
    .max(CUSTOM_AUTOMATION_LAUNCH_CRITERIA_MAX_LENGTH)
    .nullable()
    .optional(),
});

const UNIQUE_VIOLATION_CODE = '23505';
const NAME_UNIQUE_INDEX = 'custom_automations_name_unique_idx';
export const DUPLICATE_AUTOMATION_NAME_ERROR =
  'A custom automation with this name already exists.';

function hasLaunchCriteriaFields(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    ('launchCriteria' in value || 'runWhen' in value)
  );
}

/**
 * Whether the error (or anything in its cause chain — drizzle wraps the
 * driver error in a DrizzleQueryError) is the Postgres unique violation for
 * the custom automation name index specifically. Both signals are required:
 * a 23505 on some other constraint is not a duplicate name and must rethrow
 * to the logged 500 path instead of being mislabeled. The two signals may
 * live on different levels of the cause chain (wrapper message vs. driver
 * error fields), so they are accumulated across the walk.
 */
function isDuplicateNameViolation(error: unknown): boolean {
  let sawUniqueViolationCode = false;
  let sawNameUniqueIndex = false;

  for (
    let current = error, depth = 0;
    current !== null && current !== undefined && depth < 10;
    depth += 1
  ) {
    const candidate = current as {
      code?: unknown;
      constraint?: unknown;
      message?: unknown;
      cause?: unknown;
    };

    if (candidate.code === UNIQUE_VIOLATION_CODE) {
      sawUniqueViolationCode = true;
    }

    if (
      candidate.constraint === NAME_UNIQUE_INDEX ||
      (typeof candidate.message === 'string' &&
        candidate.message.includes(NAME_UNIQUE_INDEX))
    ) {
      sawNameUniqueIndex = true;
    }

    if (sawUniqueViolationCode && sawNameUniqueIndex) {
      return true;
    }

    current = candidate.cause;
  }

  return false;
}

/**
 * Expected validation failures thrown as plain Errors by
 * `createCustomAutomation` / `updateCustomAutomation` (packages/db),
 * `buildTarget`, and schedule validation (packages/sdk). These are safe to
 * echo to the authorized MCP client so the calling agent can self-correct;
 * the web tRPC surface already shows the same messages to users. Anything
 * not matched here is rethrown so the app-level onError handler logs it and
 * returns a generic 500.
 */
const VALIDATION_ERROR_PATTERNS: RegExp[] = [
  /^Name is required\.$/,
  /^Name must be at most \d+ characters\.$/,
  /^Prompt is required\.$/,
  /^Prompt must be at most \d+ characters\.$/,
  /^Invalid schedule mode: /,
  /^Cron expression is required for a cron schedule\.$/,
  /^Cron expression is only valid for a cron schedule\.$/,
  /^Cron expression must be at most \d+ characters\.$/,
  /^Cron expression must be between 1 and \d+ characters\.$/,
  /^Use a standard five-field cron expression\.$/,
  /^Model must be at most \d+ characters\.$/,
  /^Model must use provider\/model format\.$/,
  /^Model ".+" is not enabled for new tasks\.$/,
  /^Model ".+" does not support configurable reasoning effort\.$/,
  /^Reasoning effort requires a model override\.$/,
  /^Environment is required\.$/,
  /^Selected environment was not found\.$/,
  /^Custom automation was not found\.$/,
  /^Automation owner is not configured\.$/,
  /^Report destination must include a provider, target kind, and reference\.$/,
  /^targetChannelId is required when targetProvider is set\.$/,
  /^Email destinations must use direct_message mode\.$/,
  /^Choose an account Email identity\.$/,
  /^Timezone is required\.$/,
  /^Choose a valid IANA timezone\.$/,
];

/**
 * Translate an expected validation failure into a 400 response with the
 * message, or return null when the error is not a known validation failure
 * (callers rethrow those so onError logs them as unexpected 500s).
 */
function knownErrorResponse(
  c: Pick<Context, 'json'>,
  error: unknown,
): Response | null {
  if (isDuplicateNameViolation(error)) {
    return c.json({ error: DUPLICATE_AUTOMATION_NAME_ERROR }, 400);
  }

  if (
    error instanceof Error &&
    VALIDATION_ERROR_PATTERNS.some((pattern) => pattern.test(error.message))
  ) {
    return c.json({ error: error.message }, 400);
  }

  return null;
}

async function resolveUser(auth: McpAuth) {
  let userId: string | null;
  try {
    userId = await resolveActingUserIdOrNull({
      userId: auth.userId ?? null,
      tokenType: auth.authContext.tokenType,
      ...('runId' in auth.authContext ? { runId: auth.authContext.runId } : {}),
    });
  } catch {
    return null;
  }
  if (!userId) return null;

  const user = await db.query.users.findFirst({
    where: and(eq(users.id, userId), isNull(users.deletedAt)),
    columns: { id: true, role: true },
  });
  return user ?? null;
}

function buildTarget(
  input: Pick<
    z.infer<typeof writeSchema>,
    'targetProvider' | 'targetMode' | 'targetChannelId'
  >,
  ownerUserId: string,
): OptionalAutomationTarget {
  if (!input.targetProvider) return {};
  if (input.targetProvider === 'email') {
    if (input.targetMode === 'channel') {
      throw new Error('Email destinations must use direct_message mode.');
    }
    if (!input.targetChannelId) {
      throw new Error('Choose an account Email identity.');
    }
    // Email keeps the direct-message shape (externalRef = owner) and pins the
    // selected identity in metadata.
    return {
      provider: 'email',
      targetKind: getAutomationTargetKind('email', 'direct_message'),
      externalRef: ownerUserId,
      metadata: {
        [AUTOMATION_TARGET_EMAIL_IDENTITY_KEY]: input.targetChannelId,
      },
    };
  }
  const directMessage = input.targetMode === 'direct_message';
  if (!directMessage && !input.targetChannelId) {
    throw new Error('targetChannelId is required when targetProvider is set.');
  }

  return {
    provider: input.targetProvider as BackgroundAutomationProvider,
    targetKind: getAutomationTargetKind(
      input.targetProvider,
      directMessage ? 'direct_message' : 'channel',
    ),
    externalRef: directMessage ? ownerUserId : input.targetChannelId!,
  };
}

async function resolveWriteSchedule(schedule: string, userId: string) {
  if (
    [
      'off',
      'on_demand',
      'every_hour',
      'every_6_hours',
      'daily',
      'weekly',
    ].includes(schedule)
  ) {
    return {
      status: 'resolved' as const,
      scheduleMode: schedule as CustomAutomationScheduleMode,
      cronExpression: null,
      resolution: null,
    };
  }

  const resolution = await resolveCustomAutomationSchedule({
    schedule,
    userId,
  });
  if (resolution.status === 'ambiguous' || !resolution.cronExpression) {
    return {
      status: 'ambiguous' as const,
      clarification: resolution.clarification,
      resolution,
    };
  }
  return {
    status: 'resolved' as const,
    scheduleMode: 'cron' as const,
    cronExpression: resolution.cronExpression,
    resolution,
  };
}

async function isDestinationConnected(
  provider: NonNullable<z.infer<typeof writeSchema>['targetProvider']>,
  ownerUserId: string,
  emailIdentityId?: string,
): Promise<boolean> {
  if (provider === 'email') {
    return Boolean(
      emailIdentityId &&
      (await canStartAgentMailConversationWithUser(
        ownerUserId,
        emailIdentityId,
      )),
    );
  }
  return (await listConnectedCommunicationProviders()).includes(provider);
}

export const customAutomationsRouter = new Hono<{
  Variables: CustomAutomationVariables;
}>();

customAutomationsRouter.use('*', async (c, next) => {
  const user = await resolveUser(c.get('mcpAuth'));
  if (!user) return c.json({ error: 'User access required' }, 403);
  c.set('customAutomationUser', user);
  await next();
});

function actorId(c: {
  get: (key: 'customAutomationUser') => { id: string; role: string };
}): string {
  return c.get('customAutomationUser').id;
}

function canManage(
  c: Context<{ Variables: CustomAutomationVariables }>,
  automation: { createdByUserId: string | null },
) {
  const user = c.get('customAutomationUser');
  return user.role === 'admin' || automation.createdByUserId === user.id;
}

async function assertEnabledModel(
  model: string | null | undefined,
  reasoningEffort?: ReasoningEffort | null,
) {
  if (!model) {
    if (reasoningEffort) {
      throw new Error('Reasoning effort requires a model override.');
    }
    return;
  }

  const { models } = await getDeploymentTaskModelOptions();
  const option = models.find((candidate) => candidate.id === model);
  if (!option) {
    throw new Error(`Model "${model}" is not enabled for new tasks.`);
  }
  if (reasoningEffort && option.metadata?.supportsReasoning === false) {
    throw new Error(
      `Model "${model}" does not support configurable reasoning effort.`,
    );
  }
}

function toApiAutomation<
  T extends {
    allRepositories: boolean;
    environmentId: string | null;
    executionMode: 'sandbox_task' | 'fast';
    webhookSecret: string | null;
  },
>(
  automation: T,
): Omit<T, 'environmentId' | 'webhookSecret'> & {
  environmentId: string | null;
} {
  const publicAutomation = Object.fromEntries(
    Object.entries(automation).filter(
      ([key]) => key !== 'webhookSecret' && key !== 'environmentId',
    ),
  ) as Omit<T, 'environmentId' | 'webhookSecret'>;
  return {
    ...publicAutomation,
    environmentId:
      automation.executionMode === 'fast'
        ? FAST_EXECUTION
        : automation.allRepositories
          ? ALL_REPOSITORIES
          : automation.environmentId,
  };
}

customAutomationsRouter.get('/', async (c) =>
  c.json({
    automations: (await listCustomAutomations())
      .filter((row) => canManage(c, row))
      .map(toApiAutomation),
  }),
);

customAutomationsRouter.get('/experiment', async (c) =>
  c.json({
    launchCriteriaEnabled: await isDeploymentExperimentEnabled(
      'automationLaunchCriteria',
    ),
  }),
);

customAutomationsRouter.get('/models', async (c) =>
  c.json(await getDeploymentTaskModelOptions()),
);

// Identities belong to the automation owner (runs execute as the creator),
// so an admin editing someone else's automation passes its id to list the
// owner's identities rather than their own.
customAutomationsRouter.get('/destinations', async (c) => {
  const automationId = c.req.query('automationId');
  let ownerUserId = actorId(c);
  let existingTarget: OptionalAutomationTarget | null = null;
  if (automationId) {
    const automation = await getCustomAutomationById(automationId);
    if (!automation || !canManage(c, automation)) {
      return c.json({ error: 'Custom automation was not found.' }, 404);
    }
    ownerUserId = automation.createdByUserId ?? ownerUserId;
    existingTarget = automation.target;
  }
  const [emailIdentities, defaultTarget] = await Promise.all([
    listAvailableAgentMailOutboundIdentities(ownerUserId),
    resolveDefaultAutomationTarget({
      ownerUserId,
      capabilities: CUSTOM_AUTOMATION_DESTINATION_CAPABILITIES,
      existingTarget,
      includeSharedChannels: c.get('customAutomationUser').role === 'admin',
    }),
  ]);
  return c.json({
    emailIdentities,
    defaultTarget,
  });
});

customAutomationsRouter.get('/:id', async (c) => {
  const automation = await getCustomAutomationById(c.req.param('id'));
  if (!automation || !canManage(c, automation)) {
    return c.json({ error: 'Custom automation was not found.' }, 404);
  }
  const conditionRuns = await listCustomAutomationConditionRuns(automation.id);
  return c.json({
    automation: {
      id: automation.id,
      name: automation.name,
      prompt: automation.prompt,
      launchCriteria: automation.launchCriteria,
      runWhen: automation.runWhen,
      webhookCorrelationKey: automation.webhookCorrelationKey,
    },
    conditionRuns: conditionRuns.map((run) => {
      const outcomes = run.launchCriteriaOutcome;
      const launchCriteriaOutcome = outcomes?.launchCriteria ?? null;
      const runWhenOutcome = outcomes?.runWhen ?? null;
      const answers = run.launchCriteriaAnswers;
      return {
        id: run.id,
        createdAt: run.createdAt,
        outcome: runWhenOutcome ?? launchCriteriaOutcome,
        runWhen: run.launchCriteriaSnapshot?.runWhen ?? null,
        answers: answers?.runWhen ?? null,
        ...(launchCriteriaOutcome || runWhenOutcome
          ? { findingsExcerpt: run.content.slice(0, 2_000) }
          : { reportExcerpt: run.content.slice(0, 2_000) }),
        launchCriteria: run.launchCriteriaSnapshot?.launchCriteria ?? null,
        launchCriteriaOutcome,
        launchCriteriaAnswers: answers?.criteriaMet
          ? { criteriaMet: answers.criteriaMet }
          : null,
      };
    }),
  });
});

customAutomationsRouter.post('/resolve-schedule', async (c) => {
  const parsed = z
    .object({ schedule: z.string().trim().min(1).max(500) })
    .safeParse(await c.req.json());
  if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
  try {
    return c.json(
      await resolveCustomAutomationSchedule({
        schedule: parsed.data.schedule,
        userId: actorId(c),
      }),
    );
  } catch (error) {
    const known = knownErrorResponse(c, error);
    if (known) return known;
    throw error;
  }
});

customAutomationsRouter.post('/', async (c) => {
  const body: unknown = await c.req.json();
  if (
    hasLaunchCriteriaFields(body) &&
    !(await isDeploymentExperimentEnabled('automationLaunchCriteria'))
  ) {
    return c.json(
      { error: 'Custom automation launch criteria are not enabled.' },
      400,
    );
  }
  const parsed = writeSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
  try {
    await assertEnabledModel(parsed.data.model, parsed.data.reasoningEffort);
    const schedule = await resolveWriteSchedule(
      parsed.data.schedule,
      actorId(c),
    );
    if (schedule.status === 'ambiguous') return c.json(schedule, 409);

    if (parsed.data.targetProvider) {
      if (
        !(await isDestinationConnected(
          parsed.data.targetProvider,
          actorId(c),
          parsed.data.targetChannelId,
        ))
      ) {
        return c.json(
          { error: `${parsed.data.targetProvider} is not connected.` },
          400,
        );
      }
    }

    const automation = await createCustomAutomation({
      webhookCorrelationKey: parsed.data.webhookCorrelationKey,
      name: parsed.data.name,
      prompt: parsed.data.prompt,
      enabled: parsed.data.enabled,
      resultPriority: parsed.data.resultPriority,
      scheduleMode: schedule.scheduleMode,
      cronExpression: schedule.cronExpression,
      model: parsed.data.model ?? null,
      reasoningEffort: parsed.data.reasoningEffort ?? null,
      environmentId: parsed.data.environmentId,
      target: buildTarget(parsed.data, actorId(c)),
      ...(parsed.data.launchCriteria !== undefined
        ? { launchCriteria: parsed.data.launchCriteria }
        : {}),
      ...(parsed.data.runWhen !== undefined
        ? { runWhen: parsed.data.runWhen }
        : {}),
      createdByUserId: actorId(c),
    });
    void captureActivationCustomAutomationChanged(
      'created',
      parsed.data.targetProvider ?? null,
    );
    return c.json(
      {
        automation: toApiAutomation(automation),
        resolution: schedule.resolution,
      },
      201,
    );
  } catch (error) {
    const known = knownErrorResponse(c, error);
    if (known) return known;
    throw error;
  }
});

customAutomationsRouter.patch('/:id', async (c) => {
  const body: unknown = await c.req.json();
  if (
    hasLaunchCriteriaFields(body) &&
    !(await isDeploymentExperimentEnabled('automationLaunchCriteria'))
  ) {
    return c.json(
      { error: 'Custom automation launch criteria are not enabled.' },
      400,
    );
  }
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
  const existing = await getCustomAutomationById(c.req.param('id'));
  if (!existing || !canManage(c, existing)) {
    return c.json({ error: 'Custom automation was not found.' }, 404);
  }
  try {
    const model =
      parsed.data.model === null ? null : (parsed.data.model ?? existing.model);
    const reasoningEffort =
      parsed.data.model === null || parsed.data.reasoningEffort === null
        ? null
        : (parsed.data.reasoningEffort ?? existing.reasoningEffort);
    await assertEnabledModel(model, reasoningEffort);
    const schedule = parsed.data.schedule
      ? await resolveWriteSchedule(parsed.data.schedule, actorId(c))
      : {
          status: 'resolved' as const,
          scheduleMode: existing.scheduleMode as CustomAutomationScheduleMode,
          cronExpression: existing.cronExpression,
          resolution: null,
        };
    if (schedule.status === 'ambiguous') return c.json(schedule, 409);
    const existingTarget = existing.target;
    const clearTarget = parsed.data.targetProvider === null;
    const providerChanged =
      parsed.data.targetProvider !== undefined &&
      parsed.data.targetProvider !== null &&
      parsed.data.targetProvider !== existingTarget.provider;
    const targetProvider =
      parsed.data.targetProvider ??
      (existingTarget.provider === 'slack' ||
      existingTarget.provider === 'discord' ||
      existingTarget.provider === 'teams' ||
      existingTarget.provider === 'telegram' ||
      existingTarget.provider === 'email'
        ? existingTarget.provider
        : undefined);
    // Email is direct-message only, so an omitted mode never falls back to
    // 'channel' the way a provider switch does for chat providers.
    const targetMode =
      parsed.data.targetMode ??
      (targetProvider === 'email' ||
      (!providerChanged &&
        isBackgroundAutomationUserTargetKind(existingTarget.targetKind))
        ? 'direct_message'
        : 'channel');
    // The "channel id" carried over from the stored target: the channel ref
    // for channel destinations, the pinned identity for email.
    const targetChannelId =
      parsed.data.targetChannelId ??
      (providerChanged
        ? undefined
        : targetProvider === 'email'
          ? (getAutomationTargetEmailIdentityId(existingTarget) ?? undefined)
          : targetMode === 'channel' &&
              !isBackgroundAutomationUserTargetKind(existingTarget.targetKind)
            ? existingTarget.externalRef
            : undefined);
    const destinationChanged =
      parsed.data.targetProvider !== undefined ||
      parsed.data.targetMode !== undefined ||
      parsed.data.targetChannelId !== undefined;
    // Destination validation runs once, on the effective destination, and
    // only when the request touches it: a stale destination must not block
    // unrelated edits such as disabling or renaming the automation.
    if (!clearTarget && destinationChanged && targetProvider) {
      if (targetMode === 'channel' && !targetChannelId) {
        throw new Error(
          'targetChannelId is required when targetProvider is set.',
        );
      }
      if (targetProvider === 'email') {
        if (!targetChannelId) {
          throw new Error('Choose an account Email identity.');
        }
        if (!existing.createdByUserId) {
          throw new Error('Automation owner is not configured.');
        }
      }
      if (
        !(await isDestinationConnected(
          targetProvider,
          existing.createdByUserId ?? actorId(c),
          targetChannelId,
        ))
      ) {
        return c.json({ error: `${targetProvider} is not connected.` }, 400);
      }
    }
    const automation = await updateCustomAutomation(c.req.param('id'), {
      webhookCorrelationKey: parsed.data.webhookCorrelationKey,
      name: parsed.data.name ?? existing.name,
      prompt: parsed.data.prompt ?? existing.prompt,
      enabled: parsed.data.enabled ?? existing.enabled,
      resultPriority: parsed.data.resultPriority ?? existing.resultPriority,
      scheduleMode: schedule.scheduleMode,
      cronExpression: schedule.cronExpression,
      // Explicit null clears the override; omitted keeps the existing value.
      model,
      // Explicit null clears the override; omitted keeps the existing value.
      reasoningEffort,
      environmentId:
        parsed.data.environmentId ??
        (existing.executionMode === 'fast'
          ? FAST_EXECUTION
          : existing.allRepositories
            ? ALL_REPOSITORIES
            : (existing.environmentId ?? '')),
      target: clearTarget
        ? {}
        : targetProvider && (targetMode === 'direct_message' || targetChannelId)
          ? buildTarget(
              {
                targetProvider,
                targetMode,
                targetChannelId,
              },
              existing.createdByUserId ?? actorId(c),
            )
          : existingTarget,
      ...(parsed.data.launchCriteria !== undefined
        ? { launchCriteria: parsed.data.launchCriteria }
        : {}),
      ...(parsed.data.runWhen !== undefined
        ? { runWhen: parsed.data.runWhen }
        : {}),
    });
    return c.json({
      automation: toApiAutomation(automation),
      resolution: schedule.resolution,
    });
  } catch (error) {
    const known = knownErrorResponse(c, error);
    if (known) return known;
    throw error;
  }
});

customAutomationsRouter.delete('/:id', async (c) => {
  const existing = await getCustomAutomationById(c.req.param('id'));
  if (!existing || !canManage(c, existing))
    return c.json({ error: 'Custom automation was not found.' }, 404);
  await deleteCustomAutomation(existing.id);
  void captureActivationCustomAutomationChanged(
    'deleted',
    toActivationAutomationDestinationProvider(existing.target.provider),
  );
  return c.json({ deleted: { id: existing.id, name: existing.name } });
});

customAutomationsRouter.post('/:id/run', async (c) => {
  const existing = await getCustomAutomationById(c.req.param('id'));
  if (!existing || !canManage(c, existing)) {
    return c.json({ error: 'Custom automation was not found.' }, 404);
  }
  const result = await runCustomAutomationNow(c.req.param('id'), {
    trigger: 'manual',
  });
  return c.json(result, result.outcome === 'failed' ? 400 : 200);
});
