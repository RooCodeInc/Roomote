import {
  pgTable,
  text,
  timestamp,
  integer,
  real,
  jsonb,
  uuid,
  index,
  bigint,
  boolean,
  unique,
  primaryKey,
  check,
  uniqueIndex,
  foreignKey,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import type {
  VulnerabilityDependency,
  VulnerabilityEvidence,
  VulnerabilityFeedCursor,
  VulnerabilityFindingState,
} from '@roomote/types';

export const vulnerabilityWatchState = pgTable('vulnerability_watch_state', {
  id: text('id').primaryKey(),
  cursor: jsonb('cursor').$type<VulnerabilityFeedCursor>(),
  leaseToken: uuid('lease_token'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  error: text('error'),
  notificationHash: text('notification_hash'),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const vulnerabilityInventories = pgTable('vulnerability_inventories', {
  repositoryId: uuid('repository_id')
    .primaryKey()
    .references(() => repositories.id, { onDelete: 'cascade' }),
  revision: text('revision').notNull(),
  fingerprint: text('fingerprint').notNull(),
  dependencies: jsonb('dependencies')
    .$type<VulnerabilityDependency[]>()
    .notNull(),
  gaps: jsonb('gaps').$type<string[]>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const vulnerabilityFindings = pgTable(
  'vulnerability_findings',
  {
    id: text('id').primaryKey(),
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    packageKey: text('package_key').notNull(),
    revision: text('revision').notNull(),
    evidence: jsonb('evidence').$type<VulnerabilityEvidence[]>().notNull(),
    fingerprint: text('fingerprint').notNull(),
    dispatchedFingerprint: text('dispatched_fingerprint'),
    state: text('state')
      .$type<VulnerabilityFindingState>()
      .notNull()
      .default('investigating'),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    note: text('note'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('vulnerability_findings_repository_idx').on(table.repositoryId),
  ],
);

import type {
  TaskPayloadKind,
  TaskWorkflow,
  TaskSurface,
  TaskTrigger,
  TaskVisibility,
  TaskState,
  SessionGoalStatus,
  TaskInitiatorKind,
  CommitAuthorKind,
  RunKind,
  RunStatus,
  TaskPayload,
  SessionStatusJudgmentOutcome,
  RequestedWorkKind,
  RequestedWorkKindSource,
  ComputeProvider,
  ComputeProviderLaunchMode,
  DeploymentAccessPolicy,
  DeploymentComputeConfig,
  DeploymentModelConfig,
  ModelFallbackConfig,
  CodingHarness,
  RunEventDetails,
  RunEventSource,
  RunEventType,
  EnvironmentConfig,
  EnvironmentSetupState,
  TaskMessageEventType,
  TaskMessageRole,
  TaskMessageProtocol,
  TaskMessageContentBlock,
  TaskMessageMetadata,
  TaskMessagePayload,
  McpConnectionAuthConfig,
  CustomMcpServerAuthType,
  CustomMcpServerStdioConfig,
  OAuthServerMetadata,
  SetupNewState,
  LinearPendingSelectionStep,
  AutomationScanCursor,
  AutomationTarget,
  OptionalAutomationTarget,
  CustomAutomationExecutionMode,
  BackgroundAutomationKey,
  PlatformIssueReport,
  WorkspaceReadiness,
  ComputeProviderUsageLifecycleAction,
  ComputeProviderUsageMeasurementSource,
  SuggestionCategory,
  SuggestionPriority,
  AutomationWorkItemDisposition,
  WorkItemKind,
  WorkItemStatus,
  TrackedMessageSurface,
  TrackedMessageKind,
  McpConnectionRole,
  SourceControlProvider,
  CredentialEgressDenialReason,
  CredentialEgressMethod,
  CredentialEgressPhase,
  CredentialEgressRevocationKind,
  TaskModelSettings,
  UserTaskModelMapping,
  WorkspaceRoutingSettings,
  TaskRunErrorCode,
  UserRole,
  RepositoryAutomationSignals,
  McpToolAccessMode,
  FastAgentParent,
  FastAgentSurface,
  ReasoningEffort,
  SessionManualStatus,
  SessionStatus,
  SessionPrivacy,
  SessionWakeupReportPolicy,
  SessionWakeupSchedule,
  SessionWakeupStatus,
  AutomationResultPriority,
  AutomationResultVisibility,
  CustomAutomationLaunchCriteriaAnswers,
  CustomAutomationLaunchCriteriaOutcomes,
  CustomAutomationLaunchCriteriaSnapshot,
  CustomAutomationRunWhen,
} from '@roomote/types';
import { DEFAULT_TASK_ARTIFACT_TYPE } from '@roomote/types';

import { encryptedJson, encryptedText } from './lib/custom-types';
import type {
  SetupQualificationBlockReason,
  SetupQualificationBlockStatus,
} from './lib/setup-qualification';
import { generateTaskId } from './lib/task-id';

export type LicenseCloudEntitlements = Record<
  string,
  string | number | boolean
>;

/**
 * Cached self-hosted licensing lease issued by Roomote Cloud.
 * N-1: no longer read or written; kept for one-release rollback.
 */
export type LicenseCloudState = {
  licenseId: string;
  deploymentId: string;
  activationExpiresAt: string;
  entitlementsVersion: string;
  entitlements: LicenseCloudEntitlements;
  entitlementsExpiresAt: string;
  lastSyncedAt: string;
};

/**
 * users
 */

export const users = pgTable(
  'users',
  {
    id: text('id').notNull().primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    imageUrl: text('image_url').notNull(),
    entity: jsonb('entity').notNull(),
    metadata: jsonb('metadata').notNull().default({}),
    // New users default to member; the first user of a deployment is
    // promoted to admin at insert time (see ensureDeploymentIdentity), and
    // users that predate roles were backfilled as admins.
    role: text('role').notNull().default('member').$type<UserRole>(),
    // Anonymous analytics identifier (short random id, lazily generated by
    // getUserAnalyticsId). Never derived from user data and never editable
    // through any user-facing mutation.
    analyticsId: text('analytics_id'),
    // Acceptance is shared across devices. Refusal remains device-local, so
    // null intentionally means either declined here or not answered yet.
    cookieConsentedAt: timestamp('cookie_consented_at'),
    onboardingCompletedAt: timestamp('onboarding_completed_at'),
    // Soft reference to invites.id: the invite that admitted this user, or
    // null for org-membership sign-ins and pre-invite users.
    invitedByInviteId: uuid('invited_by_invite_id'),
    lastSyncAt: timestamp('last_sync_at').notNull().defaultNow(),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('users_email_idx').on(table.email),
    index('users_created_at_idx').on(table.createdAt),
    uniqueIndex('users_analytics_id_unique_idx').on(table.analyticsId),
  ],
);

/** Private, actor-owned instructions used only while serving that user. */
export const userPersonalizations = pgTable('user_personalizations', {
  userId: text('user_id')
    .notNull()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  manualInstructions: encryptedText('manual_instructions'),
  explicitConversationInstructions: encryptedText(
    'explicit_conversation_instructions',
  ),
  inferredInstructions: encryptedText('inferred_instructions'),
  learnFromConversations: boolean('learn_from_conversations')
    .notNull()
    .default(true),
  version: integer('version').notNull().default(0),
  resetAt: timestamp('reset_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

/** Private, per-user saved mappings for the task model roles. */
export const userTaskModelMappingPresets = pgTable(
  'user_task_model_mapping_presets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    nameKey: text('name_key').notNull(),
    roles: jsonb('roles').$type<UserTaskModelMapping>().notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('user_task_model_mapping_presets_owner_name_unique_idx').on(
      table.userId,
      table.nameKey,
    ),
    index('user_task_model_mapping_presets_owner_created_idx').on(
      table.userId,
      table.createdAt,
    ),
  ],
);

export const instanceSkills = pgTable(
  'instance_skills',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    content: text('content').notNull(),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [uniqueIndex('instance_skills_name_unique_idx').on(table.name)],
);

export const userRelations = relations(users, ({ many }) => ({
  tasks: many(tasks, { relationName: 'taskInitiatorUser' }),
  taskPins: many(taskPins),
  ownedSessions: many(sessions, { relationName: 'sessionOwnerUser' }),
  sessionParticipants: many(sessionParticipants),
  workItems: many(workItems),
  setupQualificationBlocks: many(setupQualificationBlocks),
}));

export const userPersonalizationRelations = relations(
  userPersonalizations,
  ({ one }) => ({
    user: one(users, {
      fields: [userPersonalizations.userId],
      references: [users.id],
    }),
  }),
);

/**
 * deployment_settings
 *
 * Singleton deployment-level state for setup and feature metadata. The
 * deployment has one logical settings row instead of an organization/workspace
 * row.
 */

export const deploymentSettings = pgTable('deployment_settings', {
  id: text('id').notNull().primaryKey().default('default'),
  metadata: jsonb('metadata').notNull().default({}),
  taskModelSettings: jsonb('task_model_settings').$type<TaskModelSettings>(),
  workspaceRoutingSettings: jsonb(
    'workspace_routing_settings',
  ).$type<WorkspaceRoutingSettings>(),
  // N-1 rollback: router diagnostics were removed with the LLM router. The
  // previous release still reads and writes these four columns; drop them
  // only after that release is no longer the supported rollback target.
  routerDebugProvider: text('router_debug_provider'),
  routerDebugChannelId: text('router_debug_channel_id'),
  routerDebugDisabled: boolean('router_debug_disabled')
    .notNull()
    .default(false),
  // Retained for N-1 rollback compatibility with releases that only support Slack.
  routerDebugSlackChannelId: text('router_debug_slack_channel_id'),
  runtimeModelConfig: jsonb(
    'runtime_model_config',
  ).$type<DeploymentModelConfig>(),
  modelFallbackConfig: jsonb(
    'model_fallback_config',
  ).$type<ModelFallbackConfig>(),
  runtimeComputeConfig: jsonb(
    'runtime_compute_config',
  ).$type<DeploymentComputeConfig>(),
  accessPolicy: jsonb('access_policy').$type<DeploymentAccessPolicy>(),
  // Whether the Brain (Memory) is on for this deployment. Deliberately
  // nullable with no default: null means "no explicit choice", and readers
  // fall back to the legacy activation signal (an explicit R_BRAIN_* provider
  // key) so deployments enabled before this toggle existed stay enabled
  // without a backfill.
  brainEnabled: boolean('brain_enabled'),
  // Runtime outbound-only gate. The deployment env flag remains the
  // authoritative channel gate; admins can only further disable sends here.
  emailOutboundEnabled: boolean('email_outbound_enabled')
    .notNull()
    .default(true),
  sessionDoneWebhookEnabled: boolean('session_done_webhook_enabled')
    .notNull()
    .default(false),
  sessionDoneWebhookUrl: text('session_done_webhook_url'),
  sessionDoneWebhookSecret: encryptedText('session_done_webhook_secret'),
  // N-1: the seat limit and self-hosted license keys were removed. These two
  // columns are no longer read or written and are kept only so the previous
  // release can roll back against this database. Drop them in a later release.
  licenseKey: text('license_key'),
  licenseCloudState: jsonb('license_cloud_state').$type<LicenseCloudState>(),
  // Anonymous instance identifier (short random id, lazily generated by
  // getInstanceAnalyticsId). Stable across versions, never derived from any
  // customer data, and never editable through any user-facing mutation.
  instanceAnalyticsId: text('instance_analytics_id'),
  // Latest released app version reported by the Ping version-check endpoint.
  // Read by the in-app "update available" notice for self-host admins.
  latestKnownVersion: text('latest_known_version'),
  latestVersionCheckedAt: timestamp('latest_version_checked_at'),
  // Last release positively recorded by the deployment workflow after its
  // readiness checks passed. This is intentionally separate from the latest
  // release advertised by Ping above.
  installedReleaseVersion: text('installed_release_version'),
  installedReleaseRecordedAt: timestamp('installed_release_recorded_at'),
  setupCompletedAt: timestamp('setup_completed_at'),
  setupNewState: jsonb('setup_new_state').$type<SetupNewState>(),
  slackOnboardingStage: text('slack_onboarding_stage').$type<
    | 'not_started'
    | 'setup_new_dm_sent'
    | 'setup_new_connected_dm_sent'
    | 'awaiting_task_milestone'
    | 'done'
    | 'completed'
  >(),
  // Deployment-wide Roomote agent settings (folded in from the former
  // background_agent_settings table): manager channel and global instructions.
  // The flat settings view consumed across the product layers a per-automation
  // projection (built from the automations table) on top.
  managerSlackChannelId: text('manager_slack_channel_id'),
  managerDiscordChannelId: text('manager_discord_channel_id'),
  defaultAutomationTarget: jsonb(
    'default_automation_target',
  ).$type<AutomationTarget>(),
  globalAgentInstructions: text('global_agent_instructions'),
  // Null preserves the legacy Slack-workspace timezone lookup (UTC fallback)
  // until an admin explicitly pins a deployment-wide scheduling timezone.
  timeZone: text('time_zone'),
  timeZoneUpdatedAt: timestamp('time_zone_updated_at'),
  // N-1 rollback compatibility for the previous release's authorship-rules
  // feature. This product no longer reads or writes these columns, but the
  // prior release still selects them after a one-release code rollback.
  // Remove the physical columns only after the next release becomes the
  // supported rollback target.
  authorshipInstructions: text('authorship_instructions'),
  compiledAuthorshipRules: jsonb('compiled_authorship_rules')
    .$type<unknown[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  compiledAuthorshipIssues: jsonb('compiled_authorship_issues')
    .$type<unknown[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  compiledAuthorshipAt: timestamp('compiled_authorship_at'),
  // N-1 rollback compatibility for v0.5. The v0.6 product no longer reads or
  // writes these settings, but the previous release still selects them while
  // candidate migrations are applied and after a rollback. Remove these
  // physical columns only after v0.6 becomes the supported rollback target.
  styleGuidance: text('style_guidance'),
  slackSummonEmoji: text('slack_summon_emoji'),
  slackAckEmoji: text('slack_ack_emoji').notNull().default('eyes'),
  slackCompletionEmoji: text('slack_completion_emoji')
    .notNull()
    .default('white_check_mark'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

/** Durable, per-destination attempts for installed-release announcements. */
export const releaseAnnouncementDeliveries = pgTable(
  'release_announcement_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    previousVersion: text('previous_version').notNull(),
    installedVersion: text('installed_version').notNull(),
    provider: text('provider')
      .$type<'slack' | 'teams' | 'telegram' | 'discord' | 'email'>()
      .notNull(),
    destinationKey: text('destination_key').notNull(),
    channelId: text('channel_id').notNull(),
    serviceUrl: text('service_url'),
    recipientUserId: text('recipient_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    emailIdentityId: text('email_identity_id'),
    status: text('status')
      .$type<'pending' | 'delivered' | 'skipped'>()
      .notNull()
      .default('pending'),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at').notNull().defaultNow(),
    providerMessageId: text('provider_message_id'),
    lastError: text('last_error'),
    deliveredAt: timestamp('delivered_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex(
      'release_announcement_deliveries_version_destination_unique',
    ).on(table.installedVersion, table.destinationKey),
    index('release_announcement_deliveries_due_idx').on(
      table.status,
      table.nextAttemptAt,
      table.leaseExpiresAt,
    ),
    check(
      'release_announcement_deliveries_status_check',
      sql`${table.status} in ('pending', 'delivered', 'skipped')`,
    ),
    check(
      'release_announcement_deliveries_provider_check',
      sql`${table.provider} in ('slack', 'teams', 'telegram', 'discord', 'email')`,
    ),
  ],
);

/**
 * Immutable active-user observations awaiting delivery to Roomote Cloud.
 * N-1: no longer written or read since the seat limit was removed; kept only
 * so the previous release can roll back. Drop it in a later release.
 */
export const licenseUsageObservations = pgTable(
  'license_usage_observations',
  {
    id: text('id').notNull().primaryKey(),
    observedAt: timestamp('observed_at').notNull(),
    activeUsers: integer('active_users').notNull(),
    deliveredAt: timestamp('delivered_at'),
    attempts: integer('attempts').notNull().default(0),
    lastAttemptedAt: timestamp('last_attempted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('license_usage_observations_pending_idx').on(
      table.deliveredAt,
      table.observedAt,
    ),
  ],
);

/**
 * invites
 *
 * Deployment invite links. Possession of the raw token (only its hash is
 * stored) authorizes sign-up through any auth method, including
 * email/password. The first admin is authorized by the SETUP_TOKEN env value
 * acting as a system invite rather than a row here.
 */

export const invites = pgTable(
  'invites',
  {
    id: uuid('id').notNull().primaryKey().defaultRandom(),
    tokenHash: text('token_hash').notNull(),
    label: text('label'),
    invitedByUserId: text('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    // Role granted to users admitted through this invite. The first user of
    // a deployment is always an admin regardless of this value.
    role: text('role').notNull().default('member').$type<UserRole>(),
    maxUses: integer('max_uses').notNull().default(1),
    usedCount: integer('used_count').notNull().default(0),
    expiresAt: timestamp('expires_at'),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('invites_token_hash_unique').on(table.tokenHash),
    index('invites_created_at_idx').on(table.createdAt),
  ],
);

/**
 * Better Auth core tables
 */

export const authUsers = pgTable(
  'auth_users',
  {
    id: text('id').notNull().primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    emailVerified: boolean('email_verified').notNull(),
    image: text('image'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('auth_users_email_unique').on(table.email),
    index('auth_users_created_at_idx').on(table.createdAt),
  ],
);

export const authSessions = pgTable(
  'auth_sessions',
  {
    id: text('id').notNull().primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('auth_sessions_token_unique').on(table.token),
    index('auth_sessions_user_id_idx').on(table.userId),
  ],
);

export const authAccounts = pgTable(
  'auth_accounts',
  {
    id: text('id').notNull().primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at'),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    scope: text('scope'),
    idToken: text('id_token'),
    password: text('password'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('auth_accounts_user_id_idx').on(table.userId),
    uniqueIndex('auth_accounts_provider_account_unique').on(
      table.providerId,
      table.accountId,
    ),
  ],
);

/**
 * Provider-verified identities for non-GitHub source-control account links.
 * OAuth credentials remain owned by auth_accounts; this table stores only
 * profile fields that are safe to use for account display and attribution.
 */
export const sourceControlUserMappings = pgTable(
  'source_control_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    authAccountId: text('auth_account_id')
      .notNull()
      .references(() => authAccounts.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .$type<SourceControlProvider>(),
    host: text('host').notNull(),
    externalAccountId: text('external_account_id').notNull(),
    username: text('username'),
    displayName: text('display_name'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('source_control_user_mappings_auth_account_unique').on(
      table.authAccountId,
    ),
    index('source_control_user_mappings_user_provider_host_idx').on(
      table.userId,
      table.sourceControlProvider,
      table.host,
    ),
    uniqueIndex('source_control_user_mappings_provider_identity_unique').on(
      table.sourceControlProvider,
      table.host,
      table.externalAccountId,
    ),
  ],
);

export const sourceControlUserMappingsRelations = relations(
  sourceControlUserMappings,
  ({ one }) => ({
    authAccount: one(authAccounts, {
      fields: [sourceControlUserMappings.authAccountId],
      references: [authAccounts.id],
    }),
    user: one(authUsers, {
      fields: [sourceControlUserMappings.userId],
      references: [authUsers.id],
    }),
  }),
);

/**
 * microsoft_auth_user_mappings
 */

export const microsoftAuthUserMappings = pgTable(
  'microsoft_auth_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    authAccountId: text('auth_account_id')
      .notNull()
      .references(() => authAccounts.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    microsoftTenantId: text('microsoft_tenant_id').notNull(),
    microsoftAadObjectId: text('microsoft_aad_object_id').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('microsoft_auth_user_mappings_user_id_idx').on(table.userId),
    index('microsoft_auth_user_mappings_account_id_idx').on(table.accountId),
    index('microsoft_auth_user_mappings_auth_account_idx').on(
      table.authAccountId,
    ),
    uniqueIndex('microsoft_auth_user_mappings_aad_object_unique').on(
      table.microsoftTenantId,
      table.microsoftAadObjectId,
    ),
  ],
);

export const microsoftAuthUserMappingsRelations = relations(
  microsoftAuthUserMappings,
  ({ one }) => ({
    authAccount: one(authAccounts, {
      fields: [microsoftAuthUserMappings.authAccountId],
      references: [authAccounts.id],
    }),
    authUser: one(authUsers, {
      fields: [microsoftAuthUserMappings.userId],
      references: [authUsers.id],
    }),
  }),
);

export const authVerifications = pgTable(
  'auth_verifications',
  {
    id: text('id').notNull().primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [index('auth_verifications_identifier_idx').on(table.identifier)],
);

/**
 * work_items
 *
 * Stage 4 merges task_suggestions + automation_work_items +
 * setup_new_queued_tasks into one table. `kind` selects the flavor:
 * - 'suggestion'         scan suggestions a human can implement (was task_suggestions)
 * - 'auto_fix'           automation act items launched silently (was automation_work_items)
 * - 'onboarding'         setup-onboarding queued starter tasks (was setup_new_queued_tasks)
 * - 'mcp_recommendation' MCP setup ideas that back a reaction-launch row
 *
 * ONE launch state machine (status + launch* columns) covers every kind, and
 * every launchable surface records the launched task in launchedTaskId.
 */

export const workItems = pgTable(
  'work_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull().$type<WorkItemKind>(),
    // The originating automation (nullable; onboarding/manual launches have none).
    automationKey: text('automation_key')
      .$type<BackgroundAutomationKey>()
      .references(() => automations.key, { onDelete: 'set null' }),
    // The scan / onboarding task that produced this item.
    sourceTaskId: text('source_task_id').references(() => tasks.id, {
      onDelete: 'cascade',
    }),
    // Onboarding: the human who selected the item to queue.
    selectedByUserId: text('selected_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    // Onboarding: the suggestion work_item this queued task was derived from.
    sourceWorkItemId: uuid('source_work_item_id').references(
      (): AnyPgColumn => workItems.id,
      { onDelete: 'set null' },
    ),
    // Content.
    title: text('title').notNull(),
    brief: text('brief'),
    executionPrompt: text('execution_prompt'),
    investigationContext: text('investigation_context'),
    category: text('category').$type<SuggestionCategory | null>(),
    priority: text('priority').$type<SuggestionPriority | null>(),
    // auto_fix only.
    actionKind: text('action_kind'),
    disposition: text(
      'disposition',
    ).$type<AutomationWorkItemDisposition | null>(),
    sortOrder: integer('sort_order').notNull(),
    repositoryIds: jsonb('repository_ids')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    targetRepositoryFullName: text('target_repository_full_name'),
    targetEnvironmentId: uuid('target_environment_id').references(
      () => environments.id,
      {
        onDelete: 'set null',
      },
    ),
    workspaceReadiness: text(
      'workspace_readiness',
    ).$type<WorkspaceReadiness | null>(),
    readinessMessage: text('readiness_message'),
    // Dedup fingerprint (task_suggestions.contentHash merged in here).
    fingerprint: text('fingerprint'),
    // Launch state machine.
    status: text('status').notNull().default('open').$type<WorkItemStatus>(),
    launchClaimedAt: timestamp('launch_claimed_at'),
    launchedTaskId: text('launched_task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    launchedAt: timestamp('launched_at'),
    failedAt: timestamp('failed_at'),
    launchError: text('launch_error'),
    dismissedAt: timestamp('dismissed_at'),
    resultAcceptedAt: timestamp('result_accepted_at'),
    resultIgnoredAt: timestamp('result_ignored_at'),
    resultAutomationName: text('result_automation_name'),
    resultPriority: text('result_priority').$type<AutomationResultPriority>(),
    resultUserId: text('result_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    // Null marks legacy/unknown provenance and intentionally fails closed.
    resultVisibility:
      text('result_visibility').$type<AutomationResultVisibility>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('work_items_source_task_idx').on(table.sourceTaskId),
    index('work_items_kind_status_idx').on(table.kind, table.status),
    index('work_items_automation_key_fingerprint_idx').on(
      table.automationKey,
      table.fingerprint,
    ),
    index('work_items_fingerprint_idx').on(table.fingerprint),
    index('work_items_launched_task_id_idx').on(table.launchedTaskId),
    uniqueIndex('work_items_source_task_kind_sort_order_unique').on(
      table.sourceTaskId,
      table.kind,
      table.sortOrder,
    ),
  ],
);

export const workItemsRelations = relations(workItems, ({ one, many }) => ({
  automation: one(automations, {
    fields: [workItems.automationKey],
    references: [automations.key],
  }),
  sourceTask: one(tasks, {
    fields: [workItems.sourceTaskId],
    references: [tasks.id],
    relationName: 'workItemSourceTask',
  }),
  launchedTask: one(tasks, {
    fields: [workItems.launchedTaskId],
    references: [tasks.id],
    relationName: 'workItemLaunchedTask',
  }),
  selectedByUser: one(users, {
    fields: [workItems.selectedByUserId],
    references: [users.id],
  }),
  targetEnvironment: one(environments, {
    fields: [workItems.targetEnvironmentId],
    references: [environments.id],
  }),
  sourceWorkItem: one(workItems, {
    fields: [workItems.sourceWorkItemId],
    references: [workItems.id],
    relationName: 'workItemSourceWorkItem',
  }),
  derivedWorkItems: many(workItems, {
    relationName: 'workItemSourceWorkItem',
  }),
  trackedMessages: many(trackedMessages),
}));

/**
 * tasks
 */

export const tasks = pgTable(
  'tasks',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => generateTaskId()),

    // Query-load-bearing classification, stamped at creation.
    workflow: text('workflow').notNull().$type<TaskWorkflow>(),
    surface: text('surface').notNull().$type<TaskSurface>(),
    trigger: text('trigger').notNull().$type<TaskTrigger>(),
    visibility: text('visibility')
      .notNull()
      .default('visible')
      .$type<TaskVisibility>(),
    privacy: text('privacy')
      .notNull()
      .default('shared')
      .$type<SessionPrivacy>(),
    privateOwnerUserId: text('private_owner_user_id').references(
      () => users.id,
      { onDelete: 'cascade' },
    ),
    // Terminal task state. Only written by the finishRun terminal path;
    // live runtime phase stays on runs.
    state: text('state').notNull().default('active').$type<TaskState>(),

    // Initiator stamp (immutable, written once at creation).
    initiatorKind: text('initiator_kind').notNull().$type<TaskInitiatorKind>(),
    initiatorUserId: text('initiator_user_id').references(() => users.id),
    // Automation key referencing automations.key. Rows for every key are
    // seeded by ensureAutomationRows so the FK always holds.
    initiatorAutomation: text('initiator_automation')
      .$type<BackgroundAutomationKey>()
      .references(() => automations.key),
    // Raw external actor id (Slack user id, GitHub user id/login as
    // provided). Populated whenever an integration surface knows the raw
    // actor, for either initiator kind.
    actorExternalId: text('actor_external_id'),
    actorDisplayName: text('actor_display_name'),

    // Commit-author block, evaluated unconditionally at enqueue.
    // 'external' is used for unlinked humans with a GitHub identity so their
    // noreply commits survive.
    commitAuthorKind: text('commit_author_kind').$type<CommitAuthorKind>(),
    commitAuthorUserId: text('commit_author_user_id').references(
      () => users.id,
    ),
    commitAuthorLogin: text('commit_author_login'),
    // GitHub numeric id as text, for the noreply email
    // `{id}+{login}@users.noreply.github.com`.
    commitAuthorExternalId: text('commit_author_external_id'),
    prAssigneeLogin: text('pr_assignee_login'),

    // Channel bindings (nullable; NOT unique -- thread-to-task is 1:N).
    slackChannelId: text('slack_channel_id'),
    slackThreadTs: text('slack_thread_ts'),
    linearSessionId: text('linear_session_id'),
    linearIssueId: text('linear_issue_id'),
    linearOrganizationId: text('linear_organization_id'),

    harness: text('harness')
      .notNull()
      .default('opencode-server')
      .$type<CodingHarness>(),

    harnessSessionId: text('harness_session_id'), // Assigned by Harness.

    // Lifetime admission state, deliberately not reset by a new run/resume.
    inferenceRequestLimit: integer('inference_request_limit')
      .notNull()
      .default(1000),
    inferenceRequests: integer('inference_requests').notNull().default(0),
    safetyStoppedAt: timestamp('safety_stopped_at'),
    safetyStopReason: text('safety_stop_reason'),

    // Inference provider that served this task's LLM, paired with `model`.
    // Renamed from the ambiguous `provider` (this deployment also has
    // source-control, communication, and compute providers).
    modelProvider: text('model_provider').notNull(),
    title: text('title').notNull(),
    titleEditedByUserAt: timestamp('title_edited_by_user_at'),
    llmTitleCheckpoint: integer('llm_title_checkpoint').notNull().default(0),
    mode: text('mode'),
    model: text('model').notNull(),
    // Initial task prompt. Per-attempt/resume prompts stay on runs.
    prompt: text('prompt'),
    /**
     * Draft prompt text the user was composing when the sandbox went to
     * sleep. Saved periodically while typing so it can be restored after
     * wake-up.
     */
    draftPrompt: text('draft_prompt'),
    requestedWorkKind: text('requested_work_kind')
      .notNull()
      .default('unknown')
      .$type<RequestedWorkKind>(),
    requestedWorkKindSource: text('requested_work_kind_source')
      .notNull()
      .default('system_default')
      .$type<RequestedWorkKindSource>(),
    requestedWorkKindConfidence: real('requested_work_kind_confidence'),
    harnessInstructions: text('harness_instructions'),
    computeDurationMs: bigint('compute_duration_ms', {
      mode: 'number',
    })
      .notNull()
      .default(0),
    timestamp: integer('timestamp').notNull(),
    activityAt: bigint('activity_at', { mode: 'number' }).notNull(),
    repositoryUrl: text('repository_url'),
    repositoryName: text('repository_name'),
    defaultBranch: text('default_branch'),
    archivedAt: timestamp('archived_at'),
    // Soft delete; queries filter isNull(deletedAt).
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('tasks_initiator_user_id_idx').on(table.initiatorUserId),
    index('tasks_initiator_automation_idx').on(table.initiatorAutomation),
    index('tasks_workflow_idx').on(table.workflow),
    index('tasks_visibility_activity_at_idx').using(
      'btree',
      table.visibility,
      table.activityAt.desc(),
    ),
    index('tasks_harness_session_id_idx').on(table.harnessSessionId),
    index('tasks_timestamp_idx').on(table.timestamp),
    index('tasks_deployment_activity_at_idx').using(
      'btree',
      table.activityAt.desc(),
      table.id.desc(),
    ),
    index('tasks_created_at_idx').on(table.createdAt),
    check(
      'tasks_initiator_shape_check',
      sql`(${table.initiatorKind} = 'user' AND ${table.initiatorAutomation} IS NULL AND (${table.initiatorUserId} IS NOT NULL OR ${table.actorExternalId} IS NOT NULL)) OR (${table.initiatorKind} = 'automation' AND ${table.initiatorAutomation} IS NOT NULL AND ${table.initiatorUserId} IS NULL)`,
    ),
    // Durable classification vocabularies. Source of truth: the exported
    // constants in @roomote/types (TASK_WORKFLOWS, TASK_SURFACES, ...);
    // schema-constraints.test.ts asserts every constant value is accepted so
    // the lists below cannot silently drift. Extending a vocabulary requires
    // updating the constant, this check, and a migration.
    check(
      'tasks_workflow_check',
      sql`${table.workflow} in ('standard', 'pr_review', 'pr_conflict_resolve', 'scan', 'mcp_recommendations', 'setup_onboarding', 'env_snapshot', 'eval')`,
    ),
    check(
      'tasks_surface_check',
      sql`${table.surface} in ('web', 'api', 'slack', 'teams', 'telegram', 'discord', 'agentmail', 'linear', 'github', 'gitlab', 'gitea', 'ado', 'bitbucket', 'system')`,
    ),
    check(
      'tasks_trigger_check',
      sql`${table.trigger} in ('message', 'webhook', 'schedule', 'manual')`,
    ),
    check(
      'tasks_visibility_check',
      sql`${table.visibility} in ('visible', 'hidden')`,
    ),
    check(
      'tasks_privacy_check',
      sql`${table.privacy} in ('shared', 'private')`,
    ),
    check(
      'tasks_private_owner_check',
      sql`(${table.privacy} = 'shared' AND ${table.privateOwnerUserId} IS NULL) OR (${table.privacy} = 'private' AND ${table.privateOwnerUserId} IS NOT NULL)`,
    ),
    check(
      'tasks_state_check',
      sql`${table.state} in ('active', 'completed', 'failed', 'canceled')`,
    ),
    check('tasks_harness_check', sql`${table.harness} in ('opencode-server')`),
    check(
      'tasks_requested_work_kind_check',
      sql`${table.requestedWorkKind} in ('question', 'plan', 'implement', 'unknown')`,
    ),
    check(
      'tasks_requested_work_kind_source_check',
      sql`${table.requestedWorkKindSource} in ('explicit_bootstrap', 'task_tool', 'llm_classifier', 'inherited', 'system_default')`,
    ),
    check(
      'tasks_commit_author_kind_check',
      sql`${table.commitAuthorKind} IS NULL OR ${table.commitAuthorKind} in ('roomote', 'user', 'external')`,
    ),
  ],
);

export const tasksRelations = relations(tasks, ({ one, many }) => ({
  initiatorUser: one(users, {
    fields: [tasks.initiatorUserId],
    references: [users.id],
    relationName: 'taskInitiatorUser',
  }),
  commitAuthorUser: one(users, {
    fields: [tasks.commitAuthorUserId],
    references: [users.id],
    relationName: 'taskCommitAuthorUser',
  }),
  taskPins: many(taskPins),
  sessionTasks: many(sessionTasks),
  runs: many(taskRuns),
  inferenceUsageEvents: many(llmUsageEvents),
  workItemsAsSource: many(workItems, {
    relationName: 'workItemSourceTask',
  }),
  workItemsAsLaunched: many(workItems, {
    relationName: 'workItemLaunchedTask',
  }),
  artifacts: many(taskArtifacts),
  messages: many(taskMessages),
  slackReplyDetails: many(taskSlackReplyDetails),
  platformIssueReports: many(taskPlatformIssueReports),
  initiatorAutomationRow: one(automations, {
    fields: [tasks.initiatorAutomation],
    references: [automations.key],
  }),
}));

/**
 * task_pins
 */

export const taskPins = pgTable(
  'task_pins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('task_pins_deployment_user_task_unique').on(
      table.userId,
      table.taskId,
    ),
    index('task_pins_deployment_user_updated_at_idx').on(
      table.userId,
      table.updatedAt,
    ),
    index('task_pins_task_id_idx').on(table.taskId),
  ],
);

export const taskPinsRelations = relations(taskPins, ({ one }) => ({
  task: one(tasks, {
    fields: [taskPins.taskId],
    references: [tasks.id],
  }),
  user: one(users, {
    fields: [taskPins.userId],
    references: [users.id],
  }),
}));

/**
 * task_artifacts
 */

export const taskArtifacts = pgTable(
  'task_artifacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'cascade',
    }),
    // Additive Session ownership keeps N-1 task-only writers safe. N-1 readers
    // ignore these rows because their task joins cannot match a null task_id.
    sessionId: uuid('session_id').references(() => sessions.id, {
      onDelete: 'cascade',
    }),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'set null',
    }),
    artifactType: text('artifact_type')
      .notNull()
      .default(DEFAULT_TASK_ARTIFACT_TYPE),
    contentType: text('content_type').notNull(),
    path: text('path').notNull(),
    version: integer('version').notNull().default(0),
    size: bigint('size', { mode: 'number' }).notNull(),
    uploaded: boolean('uploaded').notNull().default(false),
    uploadUrlExpiresAt: timestamp('upload_url_expires_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('task_artifacts_task_id_idx').on(table.taskId),
    index('task_artifacts_session_id_idx').on(table.sessionId),
    index('task_artifacts_run_id_idx').on(table.runId),
    index('task_artifacts_uploaded_idx').on(table.uploaded),
    index('task_artifacts_created_at_idx').on(table.createdAt),
    index('task_artifacts_path_idx').on(table.taskId, table.path),
    unique('task_artifacts_task_id_path_version_unique').on(
      table.taskId,
      table.path,
      table.version,
    ),
    uniqueIndex('task_artifacts_session_id_path_version_unique')
      .on(table.sessionId, table.path, table.version)
      .where(sql`${table.sessionId} IS NOT NULL`),
    check(
      'task_artifacts_owner_shape_check',
      sql`(${table.taskId} IS NOT NULL) <> (${table.sessionId} IS NOT NULL)`,
    ),
  ],
);

export const taskArtifactsRelations = relations(taskArtifacts, ({ one }) => ({
  task: one(tasks, {
    fields: [taskArtifacts.taskId],
    references: [tasks.id],
  }),
  run: one(taskRuns, {
    fields: [taskArtifacts.runId],
    references: [taskRuns.id],
  }),
  session: one(sessions, {
    fields: [taskArtifacts.sessionId],
    references: [sessions.id],
  }),
}));

/**
 * task_pull_requests
 */

export const taskPullRequests = pgTable(
  'task_pull_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),

    // Source-control provider this pull/merge request belongs to. Defaults to
    // `github` for historical rows; new association paths stamp the provider
    // explicitly so cross-provider collisions on `(repository, prNumber)` are
    // avoided.
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .default('github')
      .$type<SourceControlProvider>(),
    // Host of the source-control instance (e.g. `github.com`, a self-managed
    // GitLab/Gitea host, `dev.azure.com`). Derived from the PR URL on backfill
    // and from the linked repository's `host` on new associations. Nullable
    // until backfilled.
    host: text('host'),
    // Optional FK to the provider-scoped `repositories` row. Nullable because
    // historical rows and PRs whose repo isn't linked may not resolve. When
    // set, `(repositoryId, prNumber)` uniquely identifies the PR regardless of
    // provider string formatting.
    repositoryId: uuid('repository_id').references(() => repositories.id, {
      onDelete: 'set null',
    }),
    // PR details
    prUrl: text('pr_url').notNull(),
    prNumber: integer('pr_number'),
    prTitle: text('pr_title'),
    repository: text('repository'), // e.g., "owner/repo"
    // Head SHA of the PR as last observed (review/dedup paths key off this).
    prSha: text('pr_sha'),
    // Base branch + base commit of the PR. Captured server-side from the
    // authed PR fetch so the base is visible without re-fetching in the
    // sandbox.
    prBaseRef: text('pr_base_ref'),
    prBaseSha: text('pr_base_sha'),
    // GitHub-native identifiers that have no provider-neutral equivalent.
    githubReactionId: bigint('github_reaction_id', { mode: 'number' }),
    githubCheckRunId: bigint('github_check_run_id', { mode: 'number' }),
    githubReviewCommentId: bigint('github_review_comment_id', {
      mode: 'number',
    }),
    // Only server-side PR creation marks this true. Transcript and review
    // associations must not count as Roomote-created PR outcomes.
    createdByRoomote: boolean('created_by_roomote').notNull().default(false),
    // Explicit draft requests override deployment-level clean-review promotion.
    // A hold on any association applies to the PR across tasks and new heads.
    autoReadyBlocked: boolean('auto_ready_blocked').notNull().default(false),

    // Status
    status: text('status').$type<import('@roomote/types').PullRequestStatus>(),
    // Provider-reported merge time. Kept on the association so report
    // publication can reconcile merges that arrived before the report.
    mergedAt: timestamp('merged_at'),
    mergeabilityStatus: text('mergeability_status')
      .notNull()
      .default('unknown')
      .$type<'unknown' | 'clean' | 'conflicting'>(),
    conflictDetectedAt: timestamp('conflict_detected_at'),
    conflictNotificationClaimedAt: timestamp(
      'conflict_notification_claimed_at',
    ),
    conflictNotifiedAt: timestamp('conflict_notified_at'),

    // When set, new review feedback on this PR is dispatched into the owning
    // task automatically instead of asking first; the referenced user (who
    // enabled auto-handling from the notification) becomes the acting user
    // for the auto-dispatched follow-ups. Null means ask every time.
    autoHandleFeedbackByUserId: text(
      'auto_handle_feedback_by_user_id',
    ).references(() => users.id),

    // Timestamps
    detectedAt: timestamp('detected_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('task_pull_requests_task_id_idx').on(table.taskId),
    index('task_pull_requests_repository_id_idx').on(table.repositoryId),
    // Provider-scoped PR-ref lookup: `(sourceControlProvider, repository,
    // prNumber)`. Host is intentionally excluded from the key; callers that
    // must disambiguate self-managed hosts resolve via `repositoryId` instead.
    index('task_pull_requests_provider_repository_pr_number_idx').on(
      table.sourceControlProvider,
      table.repository,
      table.prNumber,
    ),
    index('task_pull_requests_mergeability_lookup_idx').on(
      table.sourceControlProvider,
      table.repository,
      table.status,
      table.createdByRoomote,
      table.prBaseRef,
    ),

    // Prevent duplicate PR URLs for the same task
    unique('task_pull_requests_task_pr_unique').on(table.taskId, table.prUrl),

    check(
      'task_pull_requests_source_control_provider_check',
      sql`${table.sourceControlProvider} in ('github', 'gitlab', 'gitea', 'ado', 'bitbucket')`,
    ),
  ],
);

/**
 * Durable normalized PR review events. Postgres owns an event before lookup or
 * delivery; queue wakeups only reduce latency and are never authoritative.
 */
export const prReviewEvents = pgTable(
  'pr_review_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventKey: text('event_key').notNull(),
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .$type<SourceControlProvider>(),
    repository: text('repository').notNull(),
    prNumber: integer('pr_number').notNull(),
    prUrl: text('pr_url'),
    event: jsonb('event').$type<Record<string, unknown>>().notNull(),
    batchKind: text('batch_kind').notNull().$type<'human' | 'roomote'>(),
    batchId: text('batch_id'),
    reviewHeadSha: text('review_head_sha'),
    /** Permanently set when an automated batch first leaves pending state. */
    sealedAt: timestamp('sealed_at'),
    superseded: boolean('superseded').notNull().default(false),
    availableAt: timestamp('available_at').notNull(),
    observedAt: timestamp('observed_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pr_review_events_source_unique').on(
      table.sourceControlProvider,
      table.repository,
      table.prNumber,
      table.eventKey,
    ),
    index('pr_review_events_pr_idx').on(
      table.sourceControlProvider,
      table.repository,
      table.prNumber,
    ),
    check(
      'pr_review_events_batch_kind_check',
      sql`${table.batchKind} in ('human', 'roomote')`,
    ),
  ],
);

/**
 * One lifecycle row per concrete Roomote review pass. Multiple passes may
 * review the same commit concurrently, so the provider-stable cycle id is
 * part of the identity and start/completion times are retained separately.
 */
export const prReviewCycles = pgTable(
  'pr_review_cycles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .$type<SourceControlProvider>(),
    repository: text('repository').notNull(),
    prNumber: integer('pr_number').notNull(),
    reviewHeadSha: text('review_head_sha').notNull(),
    cycleId: text('cycle_id').notNull(),
    startedAt: timestamp('started_at').notNull(),
    completedAt: timestamp('completed_at'),
  },
  (table) => [
    uniqueIndex('pr_review_cycles_source_unique').on(
      table.sourceControlProvider,
      table.repository,
      table.prNumber,
      table.reviewHeadSha,
      table.cycleId,
    ),
  ],
);

export const prReviewEventDeliveries = pgTable(
  'pr_review_event_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => prReviewEvents.id, { onDelete: 'cascade' }),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<'pending' | 'processing' | 'delivered' | 'suppressed'>(),
    dueAt: timestamp('due_at').notNull(),
    deferrals: integer('deferrals').notNull().default(0),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pr_review_event_deliveries_event_task_unique').on(
      table.eventId,
      table.taskId,
    ),
    index('pr_review_event_deliveries_due_idx').on(
      table.status,
      table.dueAt,
      table.leaseExpiresAt,
    ),
    check(
      'pr_review_event_deliveries_status_check',
      sql`${table.status} in ('pending', 'processing', 'delivered', 'suppressed')`,
    ),
  ],
);

/**
 * One semantic PR feedback episode. New notification work is assigned here;
 * the legacy event-delivery rows above remain for N-1 rollback and draining.
 */
export const prReviewNotificationUnits = pgTable(
  'pr_review_notification_units',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .$type<SourceControlProvider>(),
    host: text('host'),
    repositoryId: uuid('repository_id').references(() => repositories.id, {
      onDelete: 'set null',
    }),
    repositoryIdentityKey: text('repository_identity_key').notNull(),
    repository: text('repository').notNull(),
    prNumber: integer('pr_number').notNull(),
    prUrl: text('pr_url').notNull(),
    headSha: text('head_sha'),
    headIdentityKey: text('head_identity_key').notNull(),
    episodeKind: text('episode_kind')
      .notNull()
      .$type<'roomote_cycle' | 'human' | 'automated' | 'ci'>(),
    episodeId: text('episode_id').notNull(),
    dueAt: timestamp('due_at').notNull(),
    firstObservedAt: timestamp('first_observed_at').notNull(),
    lastObservedAt: timestamp('last_observed_at').notNull(),
    sealedAt: timestamp('sealed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pr_review_notification_units_identity_unique').on(
      table.sourceControlProvider,
      table.repositoryIdentityKey,
      table.prNumber,
      table.headIdentityKey,
      table.episodeKind,
      table.episodeId,
    ),
    index('pr_review_notification_units_open_head_idx').on(
      table.sourceControlProvider,
      table.repository,
      table.prNumber,
      table.headSha,
      table.sealedAt,
    ),
    check(
      'pr_review_notification_units_episode_kind_check',
      sql`${table.episodeKind} in ('roomote_cycle', 'human', 'automated', 'ci')`,
    ),
  ],
);

export const prReviewNotificationUnitEvents = pgTable(
  'pr_review_notification_unit_events',
  {
    unitId: uuid('unit_id')
      .notNull()
      .references(() => prReviewNotificationUnits.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => prReviewEvents.id, { onDelete: 'cascade' }),
    attachedAt: timestamp('attached_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'pr_review_notification_unit_events_pk',
      columns: [table.unitId, table.eventId],
    }),
    uniqueIndex('pr_review_notification_unit_events_event_unique').on(
      table.eventId,
    ),
  ],
);

export const prReviewNotificationDeliveries = pgTable(
  'pr_review_notification_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    notificationUnitId: uuid('notification_unit_id')
      .notNull()
      .references(() => prReviewNotificationUnits.id, {
        onDelete: 'cascade',
      }),
    destinationKind: text('destination_kind')
      .notNull()
      .$type<'fast_conversation' | 'task'>(),
    destinationKey: text('destination_key').notNull(),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<
        | 'pending'
        | 'claimed'
        | 'prepared'
        | 'prompt_posting'
        | 'awaiting_user_action'
        | 'auto_dispatch_pending'
        | 'completed'
        | 'suppressed'
        | 'dismissed'
      >(),
    dueAt: timestamp('due_at').notNull(),
    deferrals: integer('deferrals').notNull().default(0),
    attempt: integer('attempt').notNull().default(0),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    routeProvider: text('route_provider').$type<
      'slack' | 'teams' | 'telegram' | 'discord'
    >(),
    routeWorkspaceId: text('route_workspace_id'),
    routeChannelId: text('route_channel_id'),
    routeThreadId: text('route_thread_id'),
    followUpPrompt: text('follow_up_prompt'),
    targetTaskId: text('target_task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    actingUserId: text('acting_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    providerMessageId: text('provider_message_id'),
    actionClaimedAt: timestamp('action_claimed_at'),
    dispatchKey: text('dispatch_key').notNull(),
    dispatchedRunId: integer('dispatched_run_id'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pr_review_notification_deliveries_destination_unique').on(
      table.notificationUnitId,
      table.destinationKind,
      table.destinationKey,
    ),
    uniqueIndex('pr_review_notification_deliveries_dispatch_key_unique').on(
      table.dispatchKey,
    ),
    index('pr_review_notification_deliveries_due_idx').on(
      table.status,
      table.dueAt,
      table.leaseExpiresAt,
    ),
    index('pr_review_notification_deliveries_destination_idx').on(
      table.destinationKind,
      table.destinationKey,
    ),
    check(
      'pr_review_notification_deliveries_destination_kind_check',
      sql`${table.destinationKind} in ('fast_conversation', 'task')`,
    ),
    check(
      'pr_review_notification_deliveries_status_check',
      sql`${table.status} in ('pending', 'claimed', 'prepared', 'prompt_posting', 'awaiting_user_action', 'auto_dispatch_pending', 'completed', 'suppressed', 'dismissed')`,
    ),
  ],
);

export const prReviewAutoPreferences = pgTable(
  'pr_review_auto_preferences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .$type<SourceControlProvider>(),
    host: text('host'),
    repositoryId: uuid('repository_id').references(() => repositories.id, {
      onDelete: 'set null',
    }),
    repositoryIdentityKey: text('repository_identity_key').notNull(),
    repository: text('repository').notNull(),
    prNumber: integer('pr_number').notNull(),
    enabledByUserId: text('enabled_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    enabledAt: timestamp('enabled_at').notNull().defaultNow(),
    sourceTaskId: text('source_task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    sourceDestinationKey: text('source_destination_key'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pr_review_auto_preferences_identity_unique').on(
      table.sourceControlProvider,
      table.repositoryIdentityKey,
      table.prNumber,
    ),
    index('pr_review_auto_preferences_repository_idx').on(
      table.sourceControlProvider,
      table.repository,
      table.prNumber,
    ),
  ],
);

export const taskPullRequestsRelations = relations(
  taskPullRequests,
  ({ one }) => ({
    task: one(tasks, {
      fields: [taskPullRequests.taskId],
      references: [tasks.id],
    }),
    repository: one(repositories, {
      fields: [taskPullRequests.repositoryId],
      references: [repositories.id],
    }),
  }),
);

/**
 * task_runs
 *
 * One row per execution attempt of a task. A task has 1:N runs (fresh launch
 * plus snapshot resumes). Everything attempt-scoped lives here; conversation
 * cargo and classification live on tasks.
 */

export const taskRuns = pgTable(
  'task_runs',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    // 'fresh' for new launches, 'resume' for snapshot resumes (replaces the
    // SnapshotResume task type as a classification signal).
    kind: text('kind').notNull().default('fresh').$type<RunKind>(),
    // Parent run when resuming from snapshot.
    sourceRunId: integer('source_run_id').references(
      (): AnyPgColumn => taskRuns.id,
    ),
    /**
     * The launching or most recently acting human for this run; null for
     * automation runs. THE ONLY user column on runs. Set at enqueue, updated
     * by follow-up senders/resumers. Run tokens and MCP OAuth key off it,
     * falling back to the task's durable human owner and then the deployment
     * service principal when null.
     */
    actingUserId: text('acting_user_id').references(() => users.id),
    // Runtime payload dispatch key (renamed from `type`). No query outside
    // runtime dispatch may branch on this; queries use tasks.workflow/
    // surface/visibility.
    payloadKind: text('payload_kind').notNull().$type<TaskPayloadKind>(),
    harness: text('harness')
      .notNull()
      .default('opencode-server')
      .$type<CodingHarness>(),

    status: text('status').notNull().default('pending').$type<RunStatus>(),
    // Stable ownership scope used by the controller queue. Persisting the
    // exact value lets every process release and inspect the same lock instead
    // of attempting to reconstruct ephemeral Redis state.
    queueScope: text('queue_scope'),
    taskPhase: text('task_phase'),
    payload: jsonb('payload').notNull().$type<TaskPayload>(),
    /** Indexed projection of payload.fastAgentSessionId for Fast task lookup. */
    fastAgentSessionId: uuid('fast_agent_session_id').generatedAlwaysAs(
      sql`((payload ->> 'fastAgentSessionId')::uuid)`,
    ),
    // Per-attempt prompt, including the deferred resume prompt.
    prompt: text('prompt'),
    log: text('log'),
    artifacts: jsonb('artifacts'),
    result: jsonb('result'),
    error: text('error'),
    /**
     * Machine-readable category for boot/spawn failures; `error` keeps the
     * full diagnostic text. Null for runs that failed before this column
     * existed or whose failure has no mapped category.
     */
    errorCode: text('error_code').$type<TaskRunErrorCode>(),
    machineId: text('machine_id'),
    sandboxCmdId: text('sandbox_cmd_id'), // Command ID from Vercel Sandbox for log retrieval.
    machineDomain: text('machine_domain'),
    /**
     * Named port domains for multi-port environments.
     * Maps port names to their Vercel Sandbox domains.
     * @example { "WEB": "https://abc123.vercel.run", "API": "https://def456.vercel.run" }
     */
    machineDomains: jsonb('machine_domains').$type<Record<string, string>>(),
    /**
     * Legacy per-port initial paths captured from older preview configurations.
     * Retained for backwards compatibility with historical jobs.
     * @example { "WEB": "/login", "API": "/docs" }
     */
    initialPaths: jsonb('initial_paths').$type<Record<string, string>>(),
    /**
     * Explicit primary port name, computed at write time from the environment
     * config's port order. Deterministic across JSONB round-trips.
     * @example "WEB"
     */
    primaryPortName: text('primary_port_name'),
    sandboxServerUrl: text('sandbox_server_url'),
    /**
     * Proxy port mappings for proxied ports.
     * Maps port names (uppercase) to ephemeral ports that auth-proxy listens on.
     * Only populated for new task runs that use the sandbox auth-proxy feature.
     * @example { "WEB": 49152, "API": 49153 }
     */
    proxyPorts: jsonb('proxy_ports').$type<Record<string, number>>(),
    /**
     * Actual worker artifact metadata reported by the running worker during
     * bootstrap. This captures the worker runtime that executed the job rather
     * than only the controller's intended identity.
     */
    workerReleaseTag: text('worker_release_tag'),
    workerVersion: text('worker_version'),
    workerCommit: text('worker_commit'),

    // Vendor routing: determines which infrastructure runs the job.
    vendor: text('vendor').$type<ComputeProvider>(),
    // Port for preview environments.
    port: integer('port'),
    configuredVcpus: integer('configured_vcpus'),
    configuredCpuCores: real('configured_cpu_cores'),
    configuredMemoryMiB: integer('configured_memory_mib'),

    snapshotId: text('snapshot_id'), // Snapshot created from this job.
    snapshotRequestedAt: timestamp('snapshot_requested_at'),
    snapshotCreatedAt: timestamp('snapshot_created_at'),
    snapshotFailedAt: timestamp('snapshot_failed_at'), // Set when snapshot creation fails.
    keepaliveMs: integer('keepalive_ms'), // Resolved post-turn keepalive policy used to derive sleepAt.
    sleepAt: timestamp('sleep_at'), // Authoritative auto-sleep deadline used by the worker/UI/BullMQ.
    sleepRequestedAt: timestamp('sleep_requested_at'), // Set once BullMQ claims responsibility for the due sleep action.
    workerHeartbeatAt: timestamp('worker_heartbeat_at'), // Last worker process heartbeat observed for this sandbox-backed job.
    sourceSnapshotId: text('source_snapshot_id'), // Snapshot this job was resumed from.

    /**
     * Value for the auth bypass header (`x-bypass-roomote-auth`).
     * When set, requests with this value in the bypass header skip authentication.
     * Generated randomly when `auth_bypass_header: true` in environment config,
     * or stores the literal value when a string is provided.
     */
    authBypassValue: text('auth_bypass_value'),
    /**
     * Custom header name for the auth bypass mechanism.
     * Defaults to `x-bypass-roomote-auth` when not set.
     * Stored alongside authBypassValue so preview-proxy and worker
     * can use the correct header without re-reading the environment config.
     */
    authBypassHeaderName: text('auth_bypass_header_name'),

    // Lifecycle:
    // created -> dequeued -> provisionStarted -> provisionReady -> started
    //   -> setupCompleted -> harnessStarted -> runtimeTaskStarted
    //   -> firstAssistantOutput -> completed | canceled
    createdAt: timestamp('created_at').notNull().defaultNow(),
    dequeuedAt: timestamp('dequeued_at'),
    // Timing diagnostics: stamp once on the first transition through each
    // milestone (see stampTaskRunMilestone). Used by per-deployment latency analytics.
    provisionStartedAt: timestamp('provision_started_at'),
    provisionReadyAt: timestamp('provision_ready_at'),
    startedAt: timestamp('started_at'),
    setupCompletedAt: timestamp('setup_completed_at'),
    // Environment setup (repository setup commands + Docker projects) can
    // outlive setupCompletedAt when it runs in the background while the agent
    // is already working. These track its real lifecycle so the UI can show
    // "setup still running" during the interactive phase.
    environmentSetupState: text(
      'environment_setup_state',
    ).$type<EnvironmentSetupState>(),
    environmentSetupCompletedAt: timestamp('environment_setup_completed_at'),
    harnessStartedAt: timestamp('harness_started_at'),
    runtimeTaskStartedAt: timestamp('runtime_task_started_at'),
    firstAssistantOutputAt: timestamp('first_assistant_output_at'),
    completedAt: timestamp('completed_at'),
    /**
     * When a user-initiated stop was requested for this job. Stop paths set
     * this before asking the sandbox to cancel so recovery sweeps and
     * finishRun can tell a deliberate stop from a runtime failure even
     * if the worker dies before the row reaches a terminal state.
     */
    cancelRequestedAt: timestamp('cancel_requested_at'),
    canceledAt: timestamp('canceled_at'),
    launchMode: text('launch_mode').$type<ComputeProviderLaunchMode>(),
  },
  (table) => [
    index('task_runs_task_id_idx').on(table.taskId),
    index('task_runs_fast_agent_session_id_idx').on(table.fastAgentSessionId),
    index('task_runs_queue_scope_idx').on(table.queueScope),
    index('task_runs_acting_user_id_idx').on(table.actingUserId),
    index('task_runs_snapshot_id_idx').on(table.snapshotId),
    index('task_runs_sleep_at_idx').on(table.sleepAt),
    index('task_runs_worker_heartbeat_at_idx').on(table.workerHeartbeatAt),
    index('task_runs_sleep_check_due_v2_idx')
      .using('btree', table.sleepAt, table.createdAt, table.vendor)
      .where(
        sql`${table.status} IN ('running', 'idle') AND ${table.machineId} IS NOT NULL AND ${table.sleepAt} IS NOT NULL AND ${table.sleepRequestedAt} IS NULL AND ${table.snapshotId} IS NULL AND ${table.snapshotRequestedAt} IS NULL AND ${table.vendor} IN ('modal', 'daytona', 'e2b', 'docker', 'blaxel', 'box', 'roomote', 'azure')`,
      ),
    index('task_runs_sleep_check_stale_worker_v2_idx')
      .using('btree', table.workerHeartbeatAt, table.createdAt, table.vendor)
      .where(
        sql`${table.status} IN ('running', 'idle') AND ${table.machineId} IS NOT NULL AND ${table.workerHeartbeatAt} IS NOT NULL AND ${table.sleepRequestedAt} IS NULL AND ${table.snapshotId} IS NULL AND ${table.snapshotRequestedAt} IS NULL AND ${table.vendor} IN ('modal', 'daytona', 'e2b', 'docker', 'blaxel', 'box', 'roomote', 'azure')`,
      ),
    index('task_runs_sleep_check_active_v2_idx')
      .using('btree', table.vendor, table.createdAt.desc())
      .where(
        sql`${table.status} IN ('running', 'idle') AND ${table.machineId} IS NOT NULL AND ${table.sleepRequestedAt} IS NULL AND ${table.snapshotId} IS NULL AND ${table.snapshotRequestedAt} IS NULL AND ${table.vendor} IN ('modal', 'daytona', 'e2b', 'docker', 'blaxel', 'box', 'roomote', 'azure')`,
      ),
    // Finished runs whose sandbox sleep check has not yet examined (see
    // destroySandboxesOfFinishedRuns). Keyed on the settlement time the sweep
    // ranges over, one index per branch of its OR, so it reads only the
    // lookback window instead of all unclaimed run history.
    index('task_runs_sleep_check_finished_completed_idx')
      .using('btree', table.completedAt)
      .where(
        sql`${table.status} IN ('failed', 'canceled', 'completed') AND ${table.machineId} IS NOT NULL AND ${table.sleepRequestedAt} IS NULL AND ${table.snapshotId} IS NULL AND ${table.snapshotRequestedAt} IS NULL AND ${table.vendor} IN ('modal', 'daytona', 'e2b', 'docker', 'blaxel', 'box', 'roomote', 'azure') AND ${table.completedAt} IS NOT NULL`,
      ),
    index('task_runs_sleep_check_finished_canceled_idx')
      .using('btree', table.canceledAt)
      .where(
        sql`${table.status} IN ('failed', 'canceled', 'completed') AND ${table.machineId} IS NOT NULL AND ${table.sleepRequestedAt} IS NULL AND ${table.snapshotId} IS NULL AND ${table.snapshotRequestedAt} IS NULL AND ${table.vendor} IN ('modal', 'daytona', 'e2b', 'docker', 'blaxel', 'box', 'roomote', 'azure') AND ${table.completedAt} IS NULL AND ${table.canceledAt} IS NOT NULL`,
      ),
    index('task_runs_source_snapshot_id_idx').on(table.sourceSnapshotId),
    index('task_runs_source_run_id_idx').on(table.sourceRunId),
    uniqueIndex('task_runs_discord_source_event_unique')
      .on(sql`(${table.payload}->>'communicationSourceEventId')`)
      .where(
        sql`${table.payload}->>'communicationProvider' = 'discord' AND ${table.payload}->>'communicationSourceEventId' IS NOT NULL AND ${table.canceledAt} IS NULL`,
      ),
    uniqueIndex('task_runs_launch_idempotency_key_unique')
      .on(sql`(${table.payload}->>'launchIdempotencyKey')`)
      .where(
        sql`${table.payload}->>'launchIdempotencyKey' IS NOT NULL AND ${table.canceledAt} IS NULL`,
      ),
    index('task_runs_canceled_launch_idempotency_key_idx')
      .on(sql`(${table.payload}->>'launchIdempotencyKey')`)
      .where(
        sql`${table.payload}->>'launchIdempotencyKey' IS NOT NULL AND ${table.canceledAt} IS NOT NULL`,
      ),
    index('task_runs_first_assistant_output_at_idx').on(
      table.firstAssistantOutputAt,
    ),
    // Durable classification vocabularies; see the tasks table checks. Source
    // of truth: RUN_KINDS / codingHarnesses in @roomote/types.
    check('task_runs_kind_check', sql`${table.kind} in ('fresh', 'resume')`),
    check(
      'task_runs_harness_check',
      sql`${table.harness} in ('opencode-server')`,
    ),
  ],
);

export const taskRunEvents = pgTable(
  'task_run_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: integer('run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    source: text('source').notNull().$type<RunEventSource>(),
    eventType: text('event_type').notNull().$type<RunEventType>(),
    message: text('message'),
    details: jsonb('details').notNull().default({}).$type<RunEventDetails>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('task_run_events_run_id_created_at_idx').on(
      table.runId,
      table.createdAt,
    ),
    index('task_run_events_task_id_created_at_idx').on(
      table.taskId,
      table.createdAt,
    ),
    index('task_run_events_created_at_idx').on(table.createdAt),
    index('task_run_events_source_created_at_idx').on(
      table.source,
      table.createdAt,
    ),
  ],
);

/**
 * task_start_parallel_counts
 *
 * Per-run snapshots of how many tasks in the deployment were considered
 * active when a task run started. A resumed task gets a new row because it
 * maps to a new task run.
 */

export const taskStartParallelCounts = pgTable(
  'task_start_parallel_counts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    runId: integer('run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    payloadKind: text('payload_kind').$type<TaskPayloadKind>(),
    parallelCount: integer('parallel_count').notNull(),
    activityWindowSeconds: integer('activity_window_seconds').notNull(),
    startedAt: timestamp('started_at').notNull(),
    endedAt: timestamp('ended_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('task_start_parallel_counts_run_id_unique').on(table.runId),
    index('task_start_parallel_counts_task_id_started_at_idx').on(
      table.taskId,
      table.startedAt,
    ),
    index('task_start_parallel_counts_started_at_idx').on(table.startedAt),
  ],
);

export const taskStartParallelCountsRelations = relations(
  taskStartParallelCounts,
  ({ one }) => ({
    task: one(tasks, {
      fields: [taskStartParallelCounts.taskId],
      references: [tasks.id],
    }),
    run: one(taskRuns, {
      fields: [taskStartParallelCounts.runId],
      references: [taskRuns.id],
    }),
  }),
);

/**
 * task_messages
 */

export const taskMessages = pgTable(
  'task_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: integer('run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id),
    ts: bigint('ts', { mode: 'number' }).notNull(),
    eventType: text('event_type').notNull().$type<TaskMessageEventType>(),
    role: text('role').$type<TaskMessageRole>(),
    protocol: text('protocol').notNull().$type<TaskMessageProtocol>(),
    /**
     * Canonical renderable body for the message.
     *
     * Read this when you want to display the message in the UI. This is the
     * protocol-agnostic content layer: text, images, resources, etc.
     *
     * Examples:
     * - assistant text
     * - user prompt text/images
     * - tool output preview text
     */
    contentBlocks: jsonb('content_blocks')
      .$type<TaskMessageContentBlock[]>()
      .notNull()
      .default([]),
    /**
     * Small routing/reconciliation context about the envelope itself.
     *
     * This is not the rendered body and not the event's main machine state.
     * Use it for cross-cutting identifiers and transport context such as
     * `sessionId`, sender identity, sequence numbers, or source-specific IDs.
     */
    metadata: jsonb('metadata').$type<TaskMessageMetadata>(),
    /**
     * Event-specific machine-readable state.
     *
     * Read this when you need to interpret what the event means, not just
     * display it. Unlike `metadata`, this is the primary typed payload for the
     * specific `eventType`.
     *
     * Examples:
     * - `roomote_runtime.tool_result`: `toolCallId`, `command`, `exitCode`, `output`
     * - `roomote_runtime.plan`: structured todo entries
     */
    payload: jsonb('payload').notNull().$type<TaskMessagePayload>(),
    /**
     * Where the message originated from. Populated by the flow that creates
     * the message. Used to drive business logic such as muting Slack
     * notifications when a user has interacted via the web dashboard.
     * @example 'web' | 'slack' | null
     */
    source: text('source'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('task_messages_task_id_ts_idx').on(table.taskId, table.ts),
    index('task_messages_run_id_idx').on(table.runId),
    index('task_messages_created_at_idx').on(table.createdAt),
    unique('task_messages_task_protocol_ts_event_type_unique').on(
      table.taskId,
      table.protocol,
      table.ts,
      table.eventType,
    ),
  ],
);

export const taskMessagesRelations = relations(taskMessages, ({ one }) => ({
  run: one(taskRuns, {
    fields: [taskMessages.runId],
    references: [taskRuns.id],
  }),
  task: one(tasks, {
    fields: [taskMessages.taskId],
    references: [tasks.id],
  }),
}));

/**
 * llm_usage_events
 */

export const llmUsageEvents = pgTable(
  // Keep the v0.5 physical table name for N-1 rollback compatibility. The
  // generalized v0.6 API name is intentionally only a TypeScript-level rename.
  'task_inference_usage_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    source: text('source').notNull().default('opencode'),
    usageType: text('usage_type')
      .notNull()
      .default('inference')
      .$type<'inference' | 'embedding' | 'rerank' | 'other'>(),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'cascade',
    }),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'set null',
    }),
    userId: text('user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    sessionId: uuid('session_id').references(() => sessions.id, {
      onDelete: 'set null',
    }),
    // Non-task producers use eventKey for idempotency. Task harness events use
    // the session/message pair below because a message may be retried with
    // progressively richer usage data.
    eventKey: text('event_key'),
    harnessSessionId: text('harness_session_id'),
    messageId: text('message_id'),
    providerId: text('provider_id'),
    modelId: text('model_id'),
    /**
     * Harness agent that produced the message: the main agent (for example
     * `build`) or a subagent name (for example `explore` or `visual`).
     */
    agent: text('agent'),
    inputTokens: bigint('input_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    outputTokens: bigint('output_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    reasoningTokens: bigint('reasoning_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    cacheReadTokens: bigint('cache_read_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    cacheWriteTokens: bigint('cache_write_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    totalTokens: bigint('total_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    contextTokens: bigint('context_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' })
      .notNull()
      .default(0),
    costSource: text('cost_source')
      .notNull()
      .$type<
        'opencode_message' | 'litellm_gateway' | 'provider_response' | 'missing'
      >(),
    pricingMetadata: jsonb('pricing_metadata')
      .notNull()
      .default({})
      .$type<Record<string, unknown>>(),
    messageCreatedAt: timestamp('message_created_at'),
    messageCompletedAt: timestamp('message_completed_at'),
    details: jsonb('details')
      .notNull()
      .default({})
      .$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('task_inference_usage_events_session_message_unique').on(
      table.harnessSessionId,
      table.messageId,
    ),
    uniqueIndex('task_inference_usage_events_event_key_unique').on(
      table.eventKey,
    ),
    index('task_inference_usage_events_task_id_idx').on(table.taskId),
    index('task_inference_usage_events_run_id_idx').on(table.runId),
    index('task_inference_usage_events_user_id_idx').on(table.userId),
    index('task_inference_usage_events_environment_id_idx').on(
      table.environmentId,
    ),
    index('task_inference_usage_events_session_id_idx').on(table.sessionId),
    index('task_inference_usage_events_provider_model_idx').on(
      table.providerId,
      table.modelId,
    ),
    index('task_inference_usage_events_created_at_idx').on(table.createdAt),
  ],
);

export const llmUsageEventsRelations = relations(llmUsageEvents, ({ one }) => ({
  task: one(tasks, {
    fields: [llmUsageEvents.taskId],
    references: [tasks.id],
  }),
  run: one(taskRuns, {
    fields: [llmUsageEvents.runId],
    references: [taskRuns.id],
  }),
  user: one(users, {
    fields: [llmUsageEvents.userId],
    references: [users.id],
  }),
  environment: one(environments, {
    fields: [llmUsageEvents.environmentId],
    references: [environments.id],
  }),
  session: one(sessions, {
    fields: [llmUsageEvents.sessionId],
    references: [sessions.id],
  }),
}));

export const taskSlackReplyDetails = pgTable(
  'task_slack_reply_details',
  {
    detailId: uuid('detail_id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    summary: text('summary'),
    findings: jsonb('findings').$type<string[]>().notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('task_slack_reply_details_task_id_idx').on(table.taskId),
    uniqueIndex('task_slack_reply_details_deployment_task_detail_unique').on(
      table.taskId,
      table.detailId,
    ),
  ],
);

export const taskSlackReplyDetailsRelations = relations(
  taskSlackReplyDetails,
  ({ one }) => ({
    task: one(tasks, {
      fields: [taskSlackReplyDetails.taskId],
      references: [tasks.id],
    }),
  }),
);

export const taskPlatformIssueReports = pgTable(
  'task_platform_issue_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'cascade',
    }),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'cascade',
    }),
    taskMessageId: uuid('task_message_id').references(() => taskMessages.id, {
      onDelete: 'set null',
    }),
    sessionId: uuid('session_id').references(() => sessions.id, {
      onDelete: 'cascade',
    }),
    fastConversationId: uuid('fast_conversation_id').references(
      () => fastAgentConversations.id,
      { onDelete: 'cascade' },
    ),
    fastEventId: text('fast_event_id'),
    reportedByUserId: text('reported_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    report: jsonb('report').notNull().$type<PlatformIssueReport>(),
    slackPostedAt: timestamp('slack_posted_at'),
    pingSubmittedAt: timestamp('ping_submitted_at'),
    pingSubmittedByUserId: text('ping_submitted_by_user_id').references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('task_platform_issue_reports_created_at_idx').on(table.createdAt),
    index('task_platform_issue_reports_task_id_created_at_idx').on(
      table.taskId,
      table.createdAt,
    ),
    index('task_platform_issue_reports_run_id_created_at_idx').on(
      table.runId,
      table.createdAt,
    ),
    uniqueIndex('task_platform_issue_reports_task_message_id_unique').on(
      table.taskMessageId,
    ),
    uniqueIndex('task_platform_issue_reports_fast_event_unique').on(
      table.fastConversationId,
      table.fastEventId,
    ),
    check(
      'task_platform_issue_reports_source_check',
      sql`(${table.taskId} IS NOT NULL AND ${table.runId} IS NOT NULL AND ${table.sessionId} IS NULL AND ${table.fastConversationId} IS NULL AND ${table.fastEventId} IS NULL) OR (${table.taskId} IS NULL AND ${table.runId} IS NULL AND ${table.sessionId} IS NOT NULL AND ${table.fastConversationId} IS NOT NULL AND ${table.fastEventId} IS NOT NULL)`,
    ),
  ],
);

export const taskPlatformIssueReportsRelations = relations(
  taskPlatformIssueReports,
  ({ one }) => ({
    task: one(tasks, {
      fields: [taskPlatformIssueReports.taskId],
      references: [tasks.id],
    }),
    run: one(taskRuns, {
      fields: [taskPlatformIssueReports.runId],
      references: [taskRuns.id],
    }),
    taskMessage: one(taskMessages, {
      fields: [taskPlatformIssueReports.taskMessageId],
      references: [taskMessages.id],
    }),
    session: one(sessions, {
      fields: [taskPlatformIssueReports.sessionId],
      references: [sessions.id],
    }),
    fastConversation: one(fastAgentConversations, {
      fields: [taskPlatformIssueReports.fastConversationId],
      references: [fastAgentConversations.id],
    }),
    reportedByUser: one(users, {
      fields: [taskPlatformIssueReports.reportedByUserId],
      references: [users.id],
    }),
  }),
);

export const taskRunEventsRelations = relations(taskRunEvents, ({ one }) => ({
  run: one(taskRuns, {
    fields: [taskRunEvents.runId],
    references: [taskRuns.id],
  }),
  task: one(tasks, {
    fields: [taskRunEvents.taskId],
    references: [tasks.id],
  }),
}));

export const taskRunsRelations = relations(taskRuns, ({ one, many }) => ({
  actingUser: one(users, {
    fields: [taskRuns.actingUserId],
    references: [users.id],
  }),
  task: one(tasks, {
    fields: [taskRuns.taskId],
    references: [tasks.id],
  }),
  sourceRun: one(taskRuns, {
    fields: [taskRuns.sourceRunId],
    references: [taskRuns.id],
    relationName: 'taskRunSourceRun',
  }),
  events: many(taskRunEvents),
  messages: many(taskMessages),
  inferenceUsageEvents: many(llmUsageEvents),
  platformIssueReports: many(taskPlatformIssueReports),
}));

/**
 * compute_provider_usage
 */

export const computeProviderUsage = pgTable(
  'compute_provider_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider').notNull().$type<ComputeProvider>(),
    providerUsageId: text('provider_usage_id').notNull(),
    authKind: text('auth_kind').notNull(),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'set null',
    }),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    instanceId: text('instance_id'),
    launchMode: text('launch_mode').$type<ComputeProviderLaunchMode>(),
    lifecycleAction: text('lifecycle_action')
      .notNull()
      .$type<ComputeProviderUsageLifecycleAction>(),
    measurementSource: text('measurement_source')
      .notNull()
      .$type<ComputeProviderUsageMeasurementSource>(),
    configuredVcpus: integer('configured_vcpus'),
    configuredCpuCores: real('configured_cpu_cores'),
    configuredMemoryMiB: integer('configured_memory_mib'),
    wallClockDurationMs: bigint('wall_clock_duration_ms', {
      mode: 'number',
    }),
    activeCpuDurationMs: bigint('active_cpu_duration_ms', {
      mode: 'number',
    }),
    observedMemoryMibMilliseconds: bigint('observed_memory_mib_milliseconds', {
      mode: 'number',
    }),
    networkIngressBytes: bigint('network_ingress_bytes', {
      mode: 'number',
    }),
    networkEgressBytes: bigint('network_egress_bytes', {
      mode: 'number',
    }),
    details: jsonb('details')
      .notNull()
      .default({})
      .$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    startedAt: timestamp('started_at').notNull(),
    completedAt: timestamp('completed_at').notNull(),
  },
  (table) => [
    uniqueIndex('compute_provider_usage_provider_usage_id_unique').on(
      table.provider,
      table.providerUsageId,
    ),
    index('compute_provider_usage_run_id_idx').on(table.runId),
    index('compute_provider_usage_task_id_idx').on(table.taskId),
    index('compute_provider_usage_created_at_idx').on(table.createdAt),
  ],
);

export const computeProviderUsageSamples = pgTable(
  'compute_provider_usage_samples',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider').notNull().$type<ComputeProvider>(),
    providerUsageId: text('provider_usage_id').notNull(),
    runId: integer('run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    instanceId: text('instance_id'),
    sampledAt: timestamp('sampled_at').notNull(),
    cpuUsageNsTotal: bigint('cpu_usage_ns_total', {
      mode: 'number',
    }),
    memoryUsageBytes: bigint('memory_usage_bytes', {
      mode: 'number',
    }),
    memoryPeakUsageBytes: bigint('memory_peak_usage_bytes', {
      mode: 'number',
    }),
    details: jsonb('details')
      .notNull()
      .default({})
      .$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex(
      'compute_provider_usage_samples_provider_usage_sampled_at_unique',
    ).on(table.provider, table.providerUsageId, table.sampledAt),
    index('compute_provider_usage_samples_run_id_idx').on(table.runId),
    index('compute_provider_usage_samples_task_id_idx').on(table.taskId),
    index('compute_provider_usage_samples_created_at_idx').on(table.createdAt),
  ],
);

export const computeProviderUsageRelations = relations(
  computeProviderUsage,
  ({ one }) => ({
    run: one(taskRuns, {
      fields: [computeProviderUsage.runId],
      references: [taskRuns.id],
    }),
    task: one(tasks, {
      fields: [computeProviderUsage.taskId],
      references: [tasks.id],
    }),
  }),
);

/**
 * github_pending_installations
 */

export const githubPendingInstallations = pgTable(
  'github_pending_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    requestedByUserId: text('requested_by_user_id')
      .notNull()
      .references(() => users.id),
    appId: bigint('app_id', { mode: 'number' }).notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('github_pending_installations_requested_by_user_id_idx').on(
      table.requestedByUserId,
    ),
  ],
);

export const githubPendingInstallationsRelations = relations(
  githubPendingInstallations,
  ({ one }) => ({
    user: one(users, {
      fields: [githubPendingInstallations.userId],
      references: [users.id],
    }),
    requestedByUser: one(users, {
      fields: [githubPendingInstallations.requestedByUserId],
      references: [users.id],
    }),
  }),
);

/**
 * github_installations
 */

export const githubInstallations = pgTable(
  'github_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    installationId: bigint('installation_id', { mode: 'number' }).notNull(),
    appId: bigint('app_id', { mode: 'number' }).notNull(),
    accountLogin: text('account_login').notNull(),
    accountType: text('account_type').notNull(), // 'Organization' or 'User'
    permissions: jsonb('permissions').notNull(),
    installedByUserId: text('installed_by_user_id')
      .notNull()
      .references(() => users.id),
    membersCount: integer('members_count'),
    suspendedAt: timestamp('suspended_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('github_installations_account_login_idx').on(table.accountLogin),

    uniqueIndex('github_installations_deployment_installation_unique').on(
      table.installationId,
    ),
  ],
);

export const githubInstallationsRelations = relations(
  githubInstallations,
  ({ one, many }) => ({
    user: one(users, {
      fields: [githubInstallations.userId],
      references: [users.id],
    }),
    installedByUser: one(users, {
      fields: [githubInstallations.installedByUserId],
      references: [users.id],
    }),
    repositories: many(repositories),
  }),
);

/**
 * setup_qualification_blocks
 *
 * N-1 rollback compatibility: this legacy table remains declared until the
 * next release, even though no current application code reads or writes it.
 */

export const setupQualificationBlocks = pgTable(
  'setup_qualification_blocks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull().$type<SetupQualificationBlockReason>(),
    status: text('status')
      .notNull()
      .default('blocked')
      .$type<SetupQualificationBlockStatus>(),
    email: text('email'),
    emailDomain: text('email_domain'),
    githubAccountLogin: text('github_account_login'),
    githubAccountType: text('github_account_type'),
    firstBlockedAt: timestamp('first_blocked_at').notNull().defaultNow(),
    lastBlockedAt: timestamp('last_blocked_at').notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at'),
    liftedByAdminUserId: text('lifted_by_admin_user_id'),
    liftedByAdminEmail: text('lifted_by_admin_email'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('setup_qualification_blocks_deployment_user_reason_unique').on(
      table.userId,
      table.reason,
    ),
    index('setup_qualification_blocks_deployment_status_idx').on(table.status),
    index('setup_qualification_blocks_user_status_idx').on(
      table.userId,
      table.status,
    ),
  ],
);

export const setupQualificationBlocksRelations = relations(
  setupQualificationBlocks,
  ({ one }) => ({
    user: one(users, {
      fields: [setupQualificationBlocks.userId],
      references: [users.id],
    }),
  }),
);

/**
 * github_user_mappings
 */

export const githubUserMappings = pgTable(
  'github_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    githubLogin: text('github_login').notNull(),
    githubUserId: bigint('github_user_id', { mode: 'number' }).notNull(),
    accessToken: encryptedText('access_token'),
    refreshToken: encryptedText('refresh_token'),
    tokenExpiresAt: timestamp('token_expires_at'),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('github_user_mappings_github_login_idx').on(table.githubLogin),
    index('github_user_mappings_user_id_idx').on(table.userId),
    unique('github_user_mappings_unique').on(table.githubUserId),
  ],
);

export const githubUserMappingsRelations = relations(
  githubUserMappings,
  ({ one }) => ({
    user: one(users, {
      fields: [githubUserMappings.userId],
      references: [users.id],
    }),
  }),
);

/**
 * repositories
 */

export const repositories = pgTable(
  'repositories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .default('github')
      .$type<SourceControlProvider>(),
    installationId: uuid('installation_id').references(
      () => githubInstallations.id,
      { onDelete: 'cascade' },
    ),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    githubRepoId: bigint('github_repo_id', { mode: 'number' }),
    externalRepoId: text('external_repo_id'),
    /**
     * Source-control host for this repository. GitHub defaults to `github.com`;
     * token-backed providers (GitLab/Gitea/ADO) write the configured instance
     * host so self-managed instances can be disambiguated. Backfilled from
     * `htmlUrl` for historical rows; nullable until backfilled.
     */
    host: text('host'),
    name: text('name').notNull(),
    fullName: text('full_name').notNull(), // owner/repo format
    description: text('description'),
    private: boolean('private').notNull().default(false),
    defaultBranch: text('default_branch').notNull().default('main'),
    cloneUrl: text('clone_url').notNull(),
    htmlUrl: text('html_url').notNull(),
    permissions: jsonb('permissions').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    linkedByUserId: text('linked_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('repositories_source_control_provider_idx').on(
      table.sourceControlProvider,
    ),
    index('repositories_installation_id_idx').on(table.installationId),
    index('repositories_full_name_idx').on(table.fullName),
    index('repositories_provider_host_full_name_idx').on(
      table.sourceControlProvider,
      table.host,
      table.fullName,
    ),
    index('repositories_deployment_active_installation_idx').on(
      table.isActive,
      table.installationId,
    ),

    uniqueIndex('repositories_deployment_github_repo_unique').on(
      table.githubRepoId,
    ),
    // Host participates in repository identity: self-managed GitLab/Gitea/ADO
    // instances can legitimately reuse the same fullName or externalRepoId, so
    // uniqueness is scoped to (provider, host, ...). NULL hosts (historical,
    // un-backfilled rows) are coalesced to '' so they keep colliding with each
    // other exactly like before host joined the key -- a plain column index
    // would treat NULLs as distinct and silently weaken the constraint.
    uniqueIndex('repositories_provider_host_external_repo_unique').on(
      table.sourceControlProvider,
      sql`coalesce(${table.host}, '')`,
      table.externalRepoId,
    ),
    uniqueIndex('repositories_provider_host_full_name_unique').on(
      table.sourceControlProvider,
      sql`coalesce(${table.host}, '')`,
      table.fullName,
    ),
    check(
      'repositories_source_control_provider_check',
      sql`${table.sourceControlProvider} in ('github', 'gitlab', 'gitea', 'ado', 'bitbucket')`,
    ),
    check(
      'repositories_github_shape_check',
      sql`${table.sourceControlProvider} != 'github' OR (${table.installationId} IS NOT NULL AND ${table.githubRepoId} IS NOT NULL)`,
    ),
    check(
      'repositories_gitlab_shape_check',
      sql`${table.sourceControlProvider} != 'gitlab' OR ${table.externalRepoId} IS NOT NULL`,
    ),
    check(
      'repositories_gitea_shape_check',
      sql`${table.sourceControlProvider} != 'gitea' OR ${table.externalRepoId} IS NOT NULL`,
    ),
    check(
      'repositories_ado_shape_check',
      sql`${table.sourceControlProvider} != 'ado' OR ${table.externalRepoId} IS NOT NULL`,
    ),
    check(
      'repositories_bitbucket_shape_check',
      sql`${table.sourceControlProvider} != 'bitbucket' OR ${table.externalRepoId} IS NOT NULL`,
    ),
  ],
);

export const repositoriesRelations = relations(repositories, ({ one }) => ({
  githubInstallation: one(githubInstallations, {
    fields: [repositories.installationId],
    references: [githubInstallations.id],
  }),
  user: one(users, {
    fields: [repositories.userId],
    references: [users.id],
  }),
  linkedByUser: one(users, {
    fields: [repositories.linkedByUserId],
    references: [users.id],
  }),
}));

/**
 * Cached bounded source-control metadata used by automation recommendations.
 * The version is part of the key so a scorer can invalidate old signal shapes
 * without rewriting the repository row.
 */
export const repositoryAutomationSignals = pgTable(
  'repository_automation_signals',
  {
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    signalsVersion: integer('signals_version').notNull(),
    payload: jsonb('payload').$type<RepositoryAutomationSignals>().notNull(),
    collectedAt: timestamp('collected_at').notNull().defaultNow(),
    partial: boolean('partial').notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.repositoryId, table.signalsVersion] }),
    index('repository_automation_signals_collected_idx').on(table.collectedAt),
  ],
);

export const pullRequestFacts = pgTable(
  'pull_request_facts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    repositoryFullName: text('repository_full_name').notNull(),
    // Provider-scoped: the repository FK is already provider-specific, but
    // `sourceControlProvider` is denormalized here so analytics queries can
    // filter/group by provider without joining to `repositories`. Defaults to
    // `github` for historical rows.
    sourceControlProvider: text('source_control_provider')
      .notNull()
      .default('github')
      .$type<SourceControlProvider>(),
    externalPullRequestId: bigint('external_pull_request_id', {
      mode: 'number',
    }).notNull(),
    prNumber: integer('pr_number').notNull(),
    title: text('title').notNull(),
    htmlUrl: text('html_url').notNull(),
    authorLogin: text('author_login'),
    state: text('state')
      .notNull()
      .$type<'open' | 'draft' | 'closed' | 'merged'>(),
    // The PR description and labels as the provider's list payload carries
    // them; both come free with the sync's existing list requests, and the
    // Brain's pull-request pages are the consumer (the "why" behind a
    // change). Both are nullable with null meaning "not known to this
    // writer": webhook-driven upserts carry only what their event payload
    // has, and must not erase what the list sync stored.
    body: text('body'),
    labels: jsonb('labels').$type<string[]>(),
    // Per-PR enrichment that list payloads cannot carry (one to three extra
    // provider requests each): the files touched and who reviewed it. Filled
    // by a budgeted pass; null means not enriched yet. `enrichedForUpdatedAt`
    // is the remote update time the enrichment reflects, so a PR that
    // changed since is picked up again; `enrichmentAttemptedAt` spaces out
    // retries after a failed read.
    changedFiles: jsonb('changed_files').$type<string[]>(),
    // How many files the enrichment READ. A lower bound rather than the
    // total when `filesCapped` is set (the provider listing hit the fetch
    // cap), which the page discloses instead of implying completeness.
    changedFileCount: integer('changed_file_count'),
    filesCapped: boolean('files_capped'),
    reviewsCapped: boolean('reviews_capped'),
    additions: integer('additions'),
    deletions: integer('deletions'),
    reviews: jsonb('reviews').$type<
      Array<{
        login: string | null;
        state:
          | 'approved'
          | 'changes_requested'
          | 'commented'
          | 'dismissed'
          | 'pending';
      }>
    >(),
    enrichedAt: timestamp('enriched_at'),
    enrichedForUpdatedAt: timestamp('enriched_for_updated_at'),
    // Set only when a read FAILED, so the retry hold cannot park a row whose
    // remote update time moved during a successful pass.
    enrichmentFailedAt: timestamp('enrichment_failed_at'),
    createdAtRemote: timestamp('created_at_remote').notNull(),
    updatedAtRemote: timestamp('updated_at_remote').notNull(),
    closedAtRemote: timestamp('closed_at_remote'),
    mergedAtRemote: timestamp('merged_at_remote'),
    firstSeenAt: timestamp('first_seen_at').notNull().defaultNow(),
    syncedAt: timestamp('synced_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pull_request_facts_deployment_repo_pr_unique').on(
      table.repositoryId,
      table.prNumber,
    ),
    index('pull_request_facts_deployment_created_idx').on(
      table.createdAtRemote,
    ),
    index('pull_request_facts_deployment_repo_created_idx').on(
      table.repositoryId,
      table.createdAtRemote,
    ),
    index('pull_request_facts_deployment_state_created_idx').on(
      table.state,
      table.createdAtRemote,
    ),
    index('pull_request_facts_deployment_author_created_idx').on(
      table.authorLogin,
      table.createdAtRemote,
    ),
    index('pull_request_facts_deployment_updated_idx').on(
      table.updatedAtRemote,
    ),
    check(
      'pull_request_facts_source_control_provider_check',
      sql`${table.sourceControlProvider} in ('github', 'gitlab', 'gitea', 'ado', 'bitbucket')`,
    ),
  ],
);

export const pullRequestFactsRelations = relations(
  pullRequestFacts,
  ({ one }) => ({
    repository: one(repositories, {
      fields: [pullRequestFacts.repositoryId],
      references: [repositories.id],
    }),
  }),
);

export const pullRequestSyncStates = pgTable(
  'pull_request_sync_states',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    lastIncrementalUpdatedAt: timestamp('last_incremental_updated_at'),
    backfillCompletedAt: timestamp('backfill_completed_at'),
    cooldownUntil: timestamp('cooldown_until'),
    lastSuccessfulSyncAt: timestamp('last_successful_sync_at'),
    lastAttemptedSyncAt: timestamp('last_attempted_sync_at'),
    lastErrorAt: timestamp('last_error_at'),
    lastErrorMessage: text('last_error_message'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pull_request_sync_states_repo_unique').on(table.repositoryId),
    index('pull_request_sync_states_deployment_updated_idx').on(
      table.lastSuccessfulSyncAt,
    ),
    index('pull_request_sync_states_cooldown_idx').on(table.cooldownUntil),
  ],
);

export const pullRequestSyncStatesRelations = relations(
  pullRequestSyncStates,
  ({ one }) => ({
    repository: one(repositories, {
      fields: [pullRequestSyncStates.repositoryId],
      references: [repositories.id],
    }),
  }),
);

/**
 * slack_installations
 */

export const slackInstallations = pgTable(
  'slack_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    teamId: text('team_id').notNull().unique(),
    teamName: text('team_name').notNull(),
    teamDomain: text('team_domain'),
    enterpriseId: text('enterprise_id'),
    enterpriseName: text('enterprise_name'),
    appId: text('app_id').notNull(),
    botUserId: text('bot_user_id').notNull(),
    botName: text('bot_name'),
    appName: text('app_name'),
    botAccessToken: text('bot_access_token').notNull(),
    userAccessToken: text('user_access_token'),
    scopes: jsonb('scopes').notNull(),
    tokenType: text('token_type').notNull().default('bot'), // 'bot' or 'user'
    installedByUserId: text('installed_by_user_id')
      .notNull()
      .references(() => users.id),
    memberCountSnapshot: integer('member_count_snapshot'),
    memberCountSnapshotAt: timestamp('member_count_snapshot_at'),
    isActive: boolean('is_active').notNull().default(true),
    lastUsedAt: timestamp('last_used_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('slack_installations_bot_user_id_idx').on(table.botUserId),
    index('slack_installations_active_idx').on(table.isActive),
  ],
);

export const slackInstallationsRelations = relations(
  slackInstallations,
  ({ one, many }) => ({
    installedByUser: one(users, {
      fields: [slackInstallations.installedByUserId],
      references: [users.id],
    }),
    joinedChannels: many(slackInstallationChannels),
  }),
);

/**
 * slack_installation_channels
 */

export const slackInstallationChannels = pgTable(
  'slack_installation_channels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slackInstallationId: uuid('slack_installation_id')
      .notNull()
      .references(() => slackInstallations.id, { onDelete: 'cascade' }),
    channelId: text('channel_id').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('slack_installation_channels_installation_id_idx').on(
      table.slackInstallationId,
    ),
    unique('slack_installation_channels_unique').on(
      table.slackInstallationId,
      table.channelId,
    ),
  ],
);

export const slackInstallationChannelsRelations = relations(
  slackInstallationChannels,
  ({ one }) => ({
    slackInstallation: one(slackInstallations, {
      fields: [slackInstallationChannels.slackInstallationId],
      references: [slackInstallations.id],
    }),
  }),
);

/**
 * slack_user_mappings
 */

export const slackUserMappings = pgTable(
  'slack_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slackUserId: text('slack_user_id').notNull(),
    slackTeamId: text('slack_team_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('slack_user_mappings_user_id_idx').on(table.userId),
    unique('slack_user_mappings_unique').on(
      table.slackUserId,
      table.slackTeamId,
    ),
  ],
);

export const slackUserMappingsRelations = relations(
  slackUserMappings,
  ({ one }) => ({
    user: one(users, {
      fields: [slackUserMappings.userId],
      references: [users.id],
    }),
  }),
);

/**
 * slack_directory_users
 *
 * Privacy-safe Slack profile projection used to build Brain person cards for
 * the whole workspace, including people who do not have Roomote accounts.
 * Email, status, timezone, and avatar fields are deliberately not retained.
 */
export const slackDirectoryUsers = pgTable(
  'slack_directory_users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slackUserId: text('slack_user_id').notNull(),
    slackTeamId: text('slack_team_id').notNull(),
    username: text('username'),
    displayName: text('display_name'),
    realName: text('real_name'),
    title: text('title'),
    isDeleted: boolean('is_deleted').notNull().default(false),
    isBot: boolean('is_bot').notNull().default(false),
    isAppUser: boolean('is_app_user').notNull().default(false),
    profileUpdatedAt: timestamp('profile_updated_at'),
    lastSeenAt: timestamp('last_seen_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('slack_directory_users_team_id_idx').on(table.slackTeamId),
    unique('slack_directory_users_unique').on(
      table.slackUserId,
      table.slackTeamId,
    ),
  ],
);

/**
 * notion_directory_users
 *
 * Durable snapshot of the Notion workspace user directory used to link Brain
 * person cards to Notion identities. `email` holds only addresses Notion has
 * verified; it is an internal linking hint and is never copied into Brain
 * page content. Rows are marked deleted rather than removed when a user
 * disappears from the workspace (or the integration loses its user-list
 * capability) so the Brain can tombstone the projected person card.
 */
export const notionDirectoryUsers = pgTable(
  'notion_directory_users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    notionUserId: text('notion_user_id').notNull(),
    name: text('name').notNull(),
    email: text('email'),
    isDeleted: boolean('is_deleted').notNull().default(false),
    lastSeenAt: timestamp('last_seen_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [unique('notion_directory_users_unique').on(table.notionUserId)],
);

/**
 * telegram_user_mappings
 */

export const telegramUserMappings = pgTable(
  'telegram_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    telegramUserId: text('telegram_user_id').notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUsername: text('telegram_username'),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('telegram_user_mappings_user_id_idx').on(table.userId),
    unique('telegram_user_mappings_unique').on(table.telegramUserId),
  ],
);

export const telegramUserMappingsRelations = relations(
  telegramUserMappings,
  ({ one }) => ({
    user: one(users, {
      fields: [telegramUserMappings.userId],
      references: [users.id],
    }),
  }),
);

/**
 * agentmail_user_mappings
 *
 * N-1 rollback: the email-link flow (claiming an extra sender address by
 * proving mailbox possession) was removed; senders are now recognized only
 * by their verified auth_users email. Nothing reads or writes this table any
 * more, but the previous release still selects and inserts into it, so keep
 * it until that release is no longer the supported rollback target, then
 * drop it.
 */
export const agentmailUserMappings = pgTable(
  'agentmail_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    emailAddress: text('email_address').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    source: text('source').notNull().$type<'verified_match' | 'link_code'>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('agentmail_user_mappings_user_id_idx').on(table.userId),
    unique('agentmail_user_mappings_unique').on(table.emailAddress),
    check(
      'agentmail_user_mappings_source_check',
      sql`${table.source} in ('verified_match', 'link_code')`,
    ),
  ],
);

export const agentmailUserMappingsRelations = relations(
  agentmailUserMappings,
  ({ one }) => ({
    user: one(users, {
      fields: [agentmailUserMappings.userId],
      references: [users.id],
    }),
  }),
);

/**
 * agentmail_conversations
 *
 * The unit of email routing. Usually 1:1 with an AgentMail provider thread,
 * but forwarded threads fork into a second conversation on the same provider
 * thread, so (inbox_id, provider_thread_id) is deliberately NOT unique. The
 * row is the durable reply route: inbound and outbound anchors are separate
 * columns so an in-flight send can never overwrite the record of a newer
 * inbound message, and inbound anchors only advance by the total order
 * (latest_inbound_at, latest_inbound_message_id) under the version guard.
 */
export const agentmailConversations = pgTable(
  'agentmail_conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    inboxId: text('inbox_id').notNull(),
    providerThreadId: text('provider_thread_id').notNull(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Server-issued identity used by outbound-initiated conversations. */
    outboundIdentityId: text('outbound_identity_id'),
    subject: text('subject'),
    latestInboundMessageId: text('latest_inbound_message_id'),
    latestInboundAt: timestamp('latest_inbound_at'),
    latestInboundSenderEmail: text('latest_inbound_sender_email'),
    latestInboundUserId: text('latest_inbound_user_id').references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    latestOutboundMessageId: text('latest_outbound_message_id'),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('agentmail_conversations_thread_idx').on(
      table.inboxId,
      table.providerThreadId,
    ),
    index('agentmail_conversations_owner_idx').on(table.ownerUserId),
    // Composite FK target so the participants table's denormalized
    // inbox/thread columns cannot drift from the conversation they reference.
    unique('agentmail_conversations_id_thread_unique').on(
      table.id,
      table.inboxId,
      table.providerThreadId,
    ),
  ],
);

/**
 * agentmail_conversation_participants
 *
 * Membership and authorization for a conversation. The (inbox_id,
 * provider_thread_id, user_id) unique index enforces the resolution
 * invariant: a user belongs to at most one conversation per provider thread,
 * which makes sender → conversation lookup unambiguous and turns the
 * simultaneous first-contact race into an insert conflict the loser retries.
 */
export const agentmailConversationParticipants = pgTable(
  'agentmail_conversation_participants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id').notNull(),
    inboxId: text('inbox_id').notNull(),
    providerThreadId: text('provider_thread_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().$type<'owner' | 'participant'>(),
    // 'link_code' is retained for N-1 rollback only (the email-link flow was
    // removed); new rows never use it.
    source: text('source')
      .notNull()
      .$type<'initiator' | 'cc' | 'link_code' | 'outbound'>(),
    addedAt: timestamp('added_at').notNull().defaultNow(),
  },
  (table) => [
    unique('agentmail_conversation_participants_conversation_user_unique').on(
      table.conversationId,
      table.userId,
    ),
    unique('agentmail_conversation_participants_thread_user_unique').on(
      table.inboxId,
      table.providerThreadId,
      table.userId,
    ),
    index('agentmail_conversation_participants_user_idx').on(table.userId),
    foreignKey({
      columns: [table.conversationId, table.inboxId, table.providerThreadId],
      foreignColumns: [
        agentmailConversations.id,
        agentmailConversations.inboxId,
        agentmailConversations.providerThreadId,
      ],
      name: 'agentmail_conversation_participants_conversation_fk',
    }).onDelete('cascade'),
    check(
      'agentmail_conversation_participants_role_check',
      sql`${table.role} in ('owner', 'participant')`,
    ),
    check(
      'agentmail_conversation_participants_source_check',
      sql`${table.source} in ('initiator', 'cc', 'link_code', 'outbound')`,
    ),
  ],
);

export const agentmailConversationParticipantsRelations = relations(
  agentmailConversationParticipants,
  ({ one }) => ({
    user: one(users, {
      fields: [agentmailConversationParticipants.userId],
      references: [users.id],
    }),
  }),
);

/**
 * agentmail_webhook_events
 *
 * Ingestion outbox, dedupe memory, audit trail, and dead-letter surface for
 * inbound AgentMail webhooks. The row, not the BullMQ job, is the durable
 * commitment: a delivery is recorded as `received` before it is dispatched,
 * marked `queued` only after the queue accepts the job, and a duplicate
 * delivery re-dispatches a still-`received` row instead of blindly acking.
 * BullMQ job retention is irrelevant to dedupe; Svix retries can arrive after
 * completed jobs are pruned.
 */
export const agentmailWebhookEvents = pgTable(
  'agentmail_webhook_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    deliveryId: text('delivery_id').notNull(),
    eventId: text('event_id'),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').notNull(),
    state: text('state')
      .notNull()
      .default('received')
      .$type<'received' | 'queued' | 'processing' | 'processed' | 'failed'>(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    receivedAt: timestamp('received_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('agentmail_webhook_events_delivery_unique').on(table.deliveryId),
    index('agentmail_webhook_events_state_idx').on(
      table.state,
      table.receivedAt,
    ),
    check(
      'agentmail_webhook_events_state_check',
      sql`${table.state} in ('received', 'queued', 'processing', 'processed', 'failed')`,
    ),
  ],
);

/**
 * agentmail_inbound_turns
 *
 * Durable Fast-admission record. Inserting this row IS admission: the webhook
 * event becomes `processed` only after this insert commits, and a crash later
 * leaves the row `pending` instead of losing the email. A per-conversation
 * runner drains pending rows ordered by (provider_timestamp, message_id); the
 * Fast turn lock only serializes turns, this table is what orders them.
 */
export const agentmailInboundTurns = pgTable(
  'agentmail_inbound_turns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => agentmailConversations.id, { onDelete: 'cascade' }),
    webhookEventId: uuid('webhook_event_id')
      .notNull()
      .references(() => agentmailWebhookEvents.id, { onDelete: 'cascade' }),
    providerMessageId: text('provider_message_id').notNull(),
    providerTimestamp: timestamp('provider_timestamp').notNull(),
    // Everything the drain needs is captured at admission (including the
    // re-fetched body of oversize deliveries), so consuming a turn never
    // depends on re-parsing the raw webhook payload or re-resolving the
    // sender against state that may have changed since admission.
    senderEmail: text('sender_email').notNull(),
    senderUserId: text('sender_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bodyText: text('body_text').notNull().default(''),
    // `failed` is a dead letter: delivery threw `attempts` times in a row,
    // so the drain skips the turn instead of blocking the conversation
    // behind it forever.
    state: text('state')
      .notNull()
      .default('pending')
      .$type<'pending' | 'consumed' | 'failed'>(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    // Set when the turn parked itself for a durable inference retry: the
    // drain holds the conversation (in order) until this passes instead of
    // running the next email over the parked one.
    retryAt: timestamp('retry_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    consumedAt: timestamp('consumed_at'),
  },
  (table) => [
    unique('agentmail_inbound_turns_webhook_event_unique').on(
      table.webhookEventId,
    ),
    index('agentmail_inbound_turns_drain_idx').on(
      table.conversationId,
      table.state,
      table.providerTimestamp,
      table.providerMessageId,
    ),
    // The recovery sweep scans for stale pending turns; keep that scan off
    // the ever-growing consumed history.
    index('agentmail_inbound_turns_pending_idx')
      .on(table.createdAt)
      .where(sql`${table.state} = 'pending'`),
    check(
      'agentmail_inbound_turns_state_check',
      sql`${table.state} in ('pending', 'consumed', 'failed')`,
    ),
  ],
);

/**
 * agentmail_suppressions
 *
 * Addresses Roomote must never initiate email to: permanent bounces, spam
 * complaints, and one-click unsubscribes. Consulted only on the
 * outbound-initiation path — replying within a conversation the recipient
 * started (or is actively participating in) is never suppressed. A row is
 * intentionally sticky: it survives account changes and re-links, and only an
 * explicit operator action should remove one.
 */
export const agentmailSuppressions = pgTable(
  'agentmail_suppressions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    emailAddress: text('email_address').notNull(),
    reason: text('reason')
      .notNull()
      .$type<'bounce' | 'complaint' | 'unsubscribe'>(),
    /** Human-readable provenance, e.g. the bounce type/sub-type. */
    details: text('details'),
    providerMessageId: text('provider_message_id'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('agentmail_suppressions_email_unique').on(table.emailAddress),
    check(
      'agentmail_suppressions_reason_check',
      sql`${table.reason} in ('bounce', 'complaint', 'unsubscribe')`,
    ),
  ],
);

/**
 * agentmail_reply_verification_proofs
 *
 * Single-use, expiring proof that lets a reply to a Roomote-initiated email
 * implicitly verify the account email it was sent to. Each Roomote-initiated
 * email to an unverified account address carries a random reference token in
 * its footer; the raw token never touches the database (only its SHA-256
 * hash), and it authorizes exactly one thing: marking the bound (user,
 * address) pair verified, and only alongside a DMARC-passing reply from that
 * exact address on a conversation the user already participates in.
 */
export const agentmailReplyVerificationProofs = pgTable(
  'agentmail_reply_verification_proofs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The exact account address the proof may verify (normalized). */
    emailAddress: text('email_address').notNull(),
    /** SHA-256 hex of the bearer token mailed to the recipient. */
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    /** Set when the proof is spent; a consumed proof never verifies again. */
    consumedAt: timestamp('consumed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    unique('agentmail_reply_verification_proofs_token_unique').on(
      table.tokenHash,
    ),
    index('agentmail_reply_verification_proofs_user_idx').on(
      table.userId,
      table.emailAddress,
    ),
  ],
);

/**
 * discord_installations
 *
 * One row per Discord guild where the deployment's bot is installed. The
 * default destination is the channel Roomote uses for proactive work; task
 * conversations still create their own thread or forum post from there.
 */

export const discordInstallations = pgTable(
  'discord_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guildId: text('guild_id').notNull(),
    guildName: text('guild_name'),
    applicationId: text('application_id').notNull(),
    botUserId: text('bot_user_id').notNull(),
    installedByUserId: text('installed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    defaultChannelId: text('default_channel_id'),
    defaultChannelName: text('default_channel_name'),
    defaultChannelType: integer('default_channel_type'),
    isActive: boolean('is_active').notNull().default(true),
    lastSeenAt: timestamp('last_seen_at'),
    lastUsedAt: timestamp('last_used_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('discord_installations_guild_id_unique').on(table.guildId),
    index('discord_installations_active_idx').on(table.isActive),
    index('discord_installations_default_channel_idx').on(
      table.defaultChannelId,
    ),
  ],
);

export const discordInstallationsRelations = relations(
  discordInstallations,
  ({ one, many }) => ({
    installedByUser: one(users, {
      fields: [discordInstallations.installedByUserId],
      references: [users.id],
    }),
    channels: many(discordInstallationChannels),
  }),
);

/**
 * discord_installation_channels
 *
 * A best-effort catalog of channels visible to Roomote. Discord channel type
 * is stored as its numeric API value so new upstream channel kinds do not
 * require a schema migration.
 */

export const discordInstallationChannels = pgTable(
  'discord_installation_channels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    discordInstallationId: uuid('discord_installation_id')
      .notNull()
      .references(() => discordInstallations.id, { onDelete: 'cascade' }),
    channelId: text('channel_id').notNull(),
    channelName: text('channel_name'),
    channelType: integer('channel_type').notNull(),
    parentId: text('parent_id'),
    position: integer('position'),
    permissions: text('permissions'),
    isAvailable: boolean('is_available').notNull().default(true),
    lastSeenAt: timestamp('last_seen_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('discord_installation_channels_installation_id_idx').on(
      table.discordInstallationId,
    ),
    uniqueIndex('discord_installation_channels_unique').on(
      table.discordInstallationId,
      table.channelId,
    ),
  ],
);

export const discordInstallationChannelsRelations = relations(
  discordInstallationChannels,
  ({ one }) => ({
    installation: one(discordInstallations, {
      fields: [discordInstallationChannels.discordInstallationId],
      references: [discordInstallations.id],
    }),
  }),
);

/**
 * discord_user_mappings
 *
 * Discord user snowflakes are global, so attribution is deployment-wide and
 * does not need to be duplicated per guild. The last DM channel is retained
 * as the safe destination for user-specific proactive messages.
 */

export const discordUserMappings = pgTable(
  'discord_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    discordUserId: text('discord_user_id').notNull(),
    discordUsername: text('discord_username'),
    discordGlobalName: text('discord_global_name'),
    discordDmChannelId: text('discord_dm_channel_id'),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('discord_user_mappings_user_id_idx').on(table.userId),
    uniqueIndex('discord_user_mappings_discord_user_id_unique').on(
      table.discordUserId,
    ),
  ],
);

export const discordUserMappingsRelations = relations(
  discordUserMappings,
  ({ one }) => ({
    user: one(users, {
      fields: [discordUserMappings.userId],
      references: [users.id],
    }),
  }),
);

/**
 * discord_gateway_sessions
 *
 * Discord Gateway sessions can be resumed after a process restart when the
 * session id, resume URL, and last sequence number survive the process. This
 * table stores one row per token fingerprint and shard. It contains only
 * resumability metadata; the bot token remains in encrypted deployment
 * configuration.
 */

export const discordGatewaySessions = pgTable('discord_gateway_sessions', {
  id: text('id').notNull().primaryKey(),
  sessionId: text('session_id'),
  resumeGatewayUrl: text('resume_gateway_url'),
  sequence: bigint('sequence', { mode: 'number' }),
  shardCount: integer('shard_count'),
  lastConnectedAt: timestamp('last_connected_at'),
  lastHeartbeatAckAt: timestamp('last_heartbeat_ack_at'),
  disconnectedAt: timestamp('disconnected_at'),
  lastError: text('last_error'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

/**
 * teams_installations
 */

export const teamsInstallations = pgTable(
  'teams_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    installationKey: text('installation_key').notNull().unique(),
    tenantId: text('tenant_id').notNull(),
    teamId: text('team_id'),
    teamName: text('team_name'),
    channelId: text('channel_id'),
    channelName: text('channel_name'),
    conversationId: text('conversation_id').notNull(),
    conversationType: text('conversation_type'),
    botAppId: text('bot_app_id').notNull(),
    botUserId: text('bot_user_id'),
    botName: text('bot_name'),
    serviceUrl: text('service_url'),
    isActive: boolean('is_active').notNull().default(true),
    lastActivityAt: timestamp('last_activity_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('teams_installations_tenant_id_idx').on(table.tenantId),
    index('teams_installations_team_id_idx').on(table.teamId),
    index('teams_installations_conversation_id_idx').on(table.conversationId),
    index('teams_installations_active_idx').on(table.isActive),
  ],
);

/**
 * teams_user_mappings
 */

export const teamsUserMappings = pgTable(
  'teams_user_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    teamsUserId: text('teams_user_id').notNull(),
    teamsTenantId: text('teams_tenant_id').notNull(),
    teamsAadObjectId: text('teams_aad_object_id'),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('teams_user_mappings_aad_object_idx').on(
      table.teamsAadObjectId,
      table.teamsTenantId,
    ),
    index('teams_user_mappings_user_id_idx').on(table.userId),
    unique('teams_user_mappings_unique').on(
      table.teamsUserId,
      table.teamsTenantId,
    ),
  ],
);

export const teamsUserMappingsRelations = relations(
  teamsUserMappings,
  ({ one }) => ({
    user: one(users, {
      fields: [teamsUserMappings.userId],
      references: [users.id],
    }),
  }),
);

/**
 * slack_auth_tokens
 */

export const slackAuthTokens = pgTable(
  'slack_auth_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    token: text('token').notNull().unique(),
    slackUserId: text('slack_user_id').notNull(),
    slackTeamId: text('slack_team_id').notNull(),
    channel: text('channel').notNull(),
    threadTs: text('thread_ts').notNull(),
    messageTs: text('message_ts'),
    originalText: text('original_text').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('slack_auth_tokens_expires_at_idx').on(table.expiresAt)],
);

export const slackAuthTokensRelations = relations(slackAuthTokens, () => ({}));

/**
 * fast_agent_conversations
 *
 * Provider-neutral persistence for runless Fast conversations. The unique
 * identity intentionally excludes the mutable reply destination so moving a
 * conversation's delivery address never forks its memory. Visible messages
 * provide the reliable cold-start fallback; the last native OpenCode session
 * id enables best-effort resume while that local session remains available.
 */
export const fastAgentConversations = pgTable(
  'fast_agent_conversations',
  {
    // Explicit stops fence automatic correlated webhook turns until deletion.
    webhookStoppedAt: timestamp('webhook_stopped_at'),
    // Optional server-generated identity independent of mutable provider routes.
    logicalIdentity: text('logical_identity'),
    id: uuid('id').primaryKey().defaultRandom(),
    // N-1 keeps writing user-owned rows. Automation-owned rows carry no Fast
    // parent events, so an older binary safely falls back to its task-only UI.
    userId: text('user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    ownerAutomation: text('owner_automation').$type<BackgroundAutomationKey>(),
    privacy: text('privacy')
      .notNull()
      .default('shared')
      .$type<SessionPrivacy>(),
    privateOwnerUserId: text('private_owner_user_id').references(
      () => users.id,
      { onDelete: 'cascade' },
    ),
    surface: text('surface').notNull().$type<FastAgentSurface>(),
    workspaceId: text('workspace_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    currentReplyChannelId: text('current_reply_channel_id'),
    currentReplyThreadId: text('current_reply_thread_id'),
    currentReplyServiceUrl: text('current_reply_service_url'),
    replyTargetVerified: boolean('reply_target_verified')
      .notNull()
      .default(true),
    compatibilityMessages: jsonb('compatibility_messages')
      .notNull()
      .default(sql`'[]'::jsonb`)
      .$type<Record<string, unknown>[]>(),
    openCodeSessionId: text('opencode_session_id'),
    model: text('model'),
    reasoningEffort: text('reasoning_effort').$type<ReasoningEffort>(),
    title: text('title'),
    titleEditedByUserAt: timestamp('title_edited_by_user_at'),
    llmTitleCheckpoint: integer('llm_title_checkpoint').notNull().default(0),
    legacyConversationIds: uuid('legacy_conversation_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('fast_agent_conversations_identity_unique').on(
      table.surface,
      table.workspaceId,
      table.conversationId,
    ),
    uniqueIndex('fast_agent_conversations_logical_identity_unique').on(
      table.logicalIdentity,
    ),
    index('fast_agent_conversations_user_idx').on(table.userId),
    index('fast_agent_conversations_owner_automation_idx').on(
      table.ownerAutomation,
    ),
    check(
      'fast_agent_conversations_owner_shape_check',
      sql`(
        (${table.userId} is not null and ${table.ownerAutomation} is null)
        or
        (${table.userId} is null and ${table.ownerAutomation} is not null)
      )`,
    ),
    check(
      'fast_agent_conversations_privacy_check',
      sql`${table.privacy} in ('shared', 'private')`,
    ),
    check(
      'fast_agent_conversations_private_owner_check',
      sql`(${table.privacy} = 'shared' AND ${table.privateOwnerUserId} IS NULL) OR (${table.privacy} = 'private' AND ${table.privateOwnerUserId} IS NOT NULL AND ${table.privateOwnerUserId} = ${table.userId})`,
    ),
    index('fast_agent_conversations_legacy_ids_idx').using(
      'gin',
      table.legacyConversationIds,
    ),
  ],
);

/**
 * Private personalization captured independently for each participant when
 * they first speak in a Fast conversation. These encrypted values deliberately
 * live outside shared conversation and transcript records.
 */
export const fastAgentPersonalizationSnapshots = pgTable(
  'fast_agent_personalization_snapshots',
  {
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    displayName: encryptedText('display_name'),
    instructions: encryptedText('instructions').notNull(),
    learnFromConversations: boolean('learn_from_conversations').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.conversationId, table.userId] })],
);

/**
 * fast_agent_parent_events
 *
 * Durable admission queue for events entering a Fast conversation while its
 * turn lock is busy. Human follow-ups may be injected into the lock owner's
 * native OpenCode generation; ambient and recovery events are drained later
 * in creation order under one active-turn lock.
 */
export const fastAgentParentEvents = pgTable(
  'fast_agent_parent_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    eventKey: text('event_key').notNull().unique(),
    parent: jsonb('parent').notNull().$type<FastAgentParent>(),
    event: jsonb('event').notNull().$type<Record<string, unknown>>(),
    retryTaskStartRunId: integer('retry_task_start_run_id').references(
      () => taskRuns.id,
      { onDelete: 'set null' },
    ),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    deliveredAt: timestamp('delivered_at'),
    discardedAt: timestamp('discarded_at'),
    /**
     * 'inline' marks a human turn the accepting process persisted before
     * running it itself (durable admission). Null rows were queued for the
     * worker as before. Both drain through the same queue path.
     */
    admission: text('admission').$type<'inline'>(),
    /**
     * While set and in the future, a live inline owner is executing this
     * row; the drain and recovery sweep leave it alone. The owner renews it
     * as it works and clears it on interruption so recovery starts at once.
     */
    claimedUntil: timestamp('claimed_until'),
    /**
     * Durable retry scheduling for an inline-admitted turn: while set and
     * in the future, the turn is waiting out an inference retry backoff
     * with no live owner, and the drain and recovery sweep leave it alone
     * until the time arrives. The previous release ignores this column and
     * would re-run such a row immediately, which is safe (N-1 rollback).
     */
    retryAt: timestamp('retry_at'),
    /**
     * Automatic inference retries this turn has consumed across every
     * owner, so the per-turn retry cap holds through restarts and handoffs.
     */
    inferenceRetries: integer('inference_retries').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('fast_agent_parent_events_pending_idx').on(
      table.conversationId,
      table.deliveredAt,
      table.discardedAt,
      table.createdAt,
    ),
    index('fast_agent_parent_events_retry_run_idx').on(
      table.retryTaskStartRunId,
    ),
  ],
);

/**
 * fast_agent_messages
 *
 * Forward-only canonical Fast/OpenCode transcript events. During the N-1
 * compatibility window, visible text is also written to
 * fast_agent_conversations.compatibility_messages for rollback safety.
 */
export const fastAgentMessages = pgTable(
  'fast_agent_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    eventId: text('event_id').notNull(),
    turnId: text('turn_id').notNull(),
    turnSeq: integer('turn_seq').notNull(),
    ts: bigint('ts', { mode: 'number' }).notNull(),
    eventType: text('event_type').notNull().$type<TaskMessageEventType>(),
    role: text('role').$type<TaskMessageRole>(),
    contentBlocks: jsonb('content_blocks')
      .$type<TaskMessageContentBlock[]>()
      .notNull()
      .default([]),
    metadata: jsonb('metadata').$type<TaskMessageMetadata>(),
    payload: jsonb('payload').notNull().$type<TaskMessagePayload>().default({}),
    source: text('source'),
    nativeSessionId: text('native_session_id'),
    nativeMessageId: text('native_message_id'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('fast_agent_messages_conversation_event_unique').on(
      table.conversationId,
      table.eventId,
    ),
    index('fast_agent_messages_conversation_order_idx').on(
      table.conversationId,
      table.ts,
      table.turnSeq,
    ),
    index('fast_agent_messages_visible_user_order_idx').on(
      table.conversationId,
      table.ts.desc(),
    ).where(sql`
        ${table.role} = 'user'
        AND (
          ${table.metadata} ->> 'visibleInTranscript' = 'true'
          OR (
            ${table.metadata} ->> 'visibleInTranscript' IS NULL
            AND ${table.eventType} <> 'roomote_runtime.user_prompt'
          )
        )
      `),
  ],
);

/**
 * fast_agent_provider_messages
 *
 * Durable provider message bindings for communication surfaces whose stable
 * conversation address can host more than one session. Inbound replies
 * use these server-written rows to recover the canonical session without
 * trusting identifiers embedded in message text or webhook routing metadata.
 */
export const fastAgentProviderMessages = pgTable(
  'fast_agent_provider_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    provider: text('provider')
      .notNull()
      .$type<'discord' | 'slack' | 'teams' | 'telegram' | 'agentmail'>(),
    workspaceId: text('workspace_id').notNull(),
    channelId: text('channel_id').notNull(),
    threadId: text('thread_id'),
    messageId: text('message_id').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('fast_agent_provider_messages_route_unique').on(
      table.provider,
      table.workspaceId,
      table.channelId,
      table.messageId,
    ),
    index('fast_agent_provider_messages_conversation_idx').on(
      table.conversationId,
    ),
    index('fast_agent_provider_messages_thread_idx').on(
      table.provider,
      table.workspaceId,
      table.channelId,
      table.threadId,
    ),
    check(
      'fast_agent_provider_messages_provider_v3_check',
      sql`${table.provider} in ('discord', 'slack', 'teams', 'telegram', 'agentmail')`,
    ),
  ],
);

/**
 * session_attention_notifications
 *
 * Durable, per-attention-event delivery claims. A single user-facing event is
 * delivered through the first successful personal provider, while this row
 * owns deduplication and presence suppression across retries.
 */
export const sessionAttentionNotifications = pgTable(
  'session_attention_notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'set null',
    }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    eventKey: text('event_key').notNull(),
    kind: text('kind').notNull().$type<'result_ready' | 'input_needed'>(),
    presentationKind: text('presentation_kind').$type<
      'response' | 'error' | 'input'
    >(),
    body: text('body'),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    outcome: text('outcome').$type<
      'delivered' | 'skipped_present' | 'failed'
    >(),
    deliveryChannel: text('delivery_channel').$type<
      'browser' | 'personal_provider'
    >(),
    browserPromptEligibleAt: timestamp('browser_prompt_eligible_at'),
    browserOfferedAt: timestamp('browser_offered_at'),
    browserOfferExpiresAt: timestamp('browser_offer_expires_at'),
    browserAcceptedAt: timestamp('browser_accepted_at'),
    browserOpenedAt: timestamp('browser_opened_at'),
    browserClientId: uuid('browser_client_id'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_attention_notifications_event_unique').on(
      table.sessionId,
      table.eventKey,
    ),
    index('session_attention_notifications_run_idx').on(table.runId),
    check(
      'session_attention_notifications_kind_check',
      sql`${table.kind} in ('result_ready', 'input_needed')`,
    ),
    check(
      'session_attention_notifications_outcome_check',
      sql`${table.outcome} IS NULL OR ${table.outcome} in ('delivered', 'skipped_present', 'failed')`,
    ),
    check(
      'session_attention_notifications_presentation_kind_check',
      sql`${table.presentationKind} IS NULL OR ${table.presentationKind} in ('response', 'error', 'input')`,
    ),
    check(
      'session_attention_notifications_delivery_channel_check',
      sql`${table.deliveryChannel} IS NULL OR ${table.deliveryChannel} in ('browser', 'personal_provider')`,
    ),
  ],
);

/** Provider message anchors that make explicit notification replies routable. */
export const sessionAttentionNotificationMessages = pgTable(
  'session_attention_notification_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    notificationId: uuid('notification_id')
      .notNull()
      .references(() => sessionAttentionNotifications.id, {
        onDelete: 'cascade',
      }),
    provider: text('provider')
      .notNull()
      .$type<'discord' | 'slack' | 'teams' | 'telegram' | 'agentmail'>(),
    workspaceId: text('workspace_id').notNull(),
    channelId: text('channel_id').notNull(),
    threadId: text('thread_id'),
    messageId: text('message_id').notNull(),
    fastMessageId: uuid('fast_message_id').references(
      () => fastAgentMessages.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_attention_notification_messages_route_unique').on(
      table.provider,
      table.workspaceId,
      table.channelId,
      table.messageId,
    ),
    index('session_attention_notification_messages_thread_idx').on(
      table.provider,
      table.workspaceId,
      table.channelId,
      table.threadId,
    ),
    check(
      'session_attention_notification_messages_provider_check',
      sql`${table.provider} in ('discord', 'slack', 'teams', 'telegram', 'agentmail')`,
    ),
  ],
);

/**
 * fast_agent_pr_feedback_deliveries
 *
 * Durable conversation-scoped claims for PR feedback presented by Fast.
 * Task-level PR event deliveries intentionally fan out to every linked task;
 * this table prevents those projections from posting the same review result
 * more than once to a shared Fast conversation.
 */
export const fastAgentPrFeedbackDeliveries = pgTable(
  'fast_agent_pr_feedback_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    feedbackId: text('feedback_id').notNull(),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    deliveredAt: timestamp('delivered_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('fast_agent_pr_feedback_deliveries_identity_unique').on(
      table.conversationId,
      table.feedbackId,
    ),
    index('fast_agent_pr_feedback_deliveries_task_idx').on(table.taskId),
  ],
);

export const fastAgentConversationsRelations = relations(
  fastAgentConversations,
  ({ one, many }) => ({
    user: one(users, {
      fields: [fastAgentConversations.userId],
      references: [users.id],
    }),
    messages: many(fastAgentMessages),
    parentEvents: many(fastAgentParentEvents),
    providerMessages: many(fastAgentProviderMessages),
    prFeedbackDeliveries: many(fastAgentPrFeedbackDeliveries),
    session: one(sessions),
  }),
);

/**
 * session_wakeups
 *
 * Messages a Fast conversation scheduled for itself. A row stays `active`
 * until it has fired for the last time, was cancelled, or failed too many
 * turns in a row; terminal rows are retained for history. `next_run_at` is
 * the source of truth for firing: the BullMQ delayed job is only a wakeup
 * hint, and claiming an occurrence is a compare-and-set on that column.
 */
export const sessionWakeups = pgTable(
  'session_wakeups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    prompt: text('prompt').notNull(),
    /** Whitespace-collapsed, lower-cased prompt used to detect duplicates. */
    promptSignature: text('prompt_signature').notNull(),
    schedule: jsonb('schedule').notNull().$type<SessionWakeupSchedule>(),
    reportPolicy: text('report_policy')
      .notNull()
      .$type<SessionWakeupReportPolicy>(),
    internal: boolean('internal').notNull().default(false),
    status: text('status')
      .notNull()
      .default('active')
      .$type<SessionWakeupStatus>(),
    runCount: integer('run_count').notNull().default(0),
    maxRuns: integer('max_runs'),
    until: timestamp('until'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    nextRunAt: timestamp('next_run_at'),
    lastFiredAt: timestamp('last_fired_at'),
    lastError: text('last_error'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('session_wakeups_due_idx').on(table.status, table.nextRunAt),
    index('session_wakeups_conversation_idx').on(
      table.conversationId,
      table.status,
    ),
    check(
      'session_wakeups_status_check',
      sql`${table.status} in ('active', 'completed', 'cancelled', 'failed')`,
    ),
    check(
      'session_wakeups_report_policy_check',
      sql`${table.reportPolicy} in ('always', 'only_when_notable')`,
    ),
  ],
);

export const sessionWakeupsRelations = relations(sessionWakeups, ({ one }) => ({
  conversation: one(fastAgentConversations, {
    fields: [sessionWakeups.conversationId],
    references: [fastAgentConversations.id],
  }),
  createdByUser: one(users, {
    fields: [sessionWakeups.createdByUserId],
    references: [users.id],
  }),
}));

export const fastAgentParentEventsRelations = relations(
  fastAgentParentEvents,
  ({ one }) => ({
    conversation: one(fastAgentConversations, {
      fields: [fastAgentParentEvents.conversationId],
      references: [fastAgentConversations.id],
    }),
    retryTaskStartRun: one(taskRuns, {
      fields: [fastAgentParentEvents.retryTaskStartRunId],
      references: [taskRuns.id],
    }),
  }),
);

export const fastAgentMessagesRelations = relations(
  fastAgentMessages,
  ({ one }) => ({
    conversation: one(fastAgentConversations, {
      fields: [fastAgentMessages.conversationId],
      references: [fastAgentConversations.id],
    }),
  }),
);

export const fastAgentProviderMessagesRelations = relations(
  fastAgentProviderMessages,
  ({ one }) => ({
    conversation: one(fastAgentConversations, {
      fields: [fastAgentProviderMessages.conversationId],
      references: [fastAgentConversations.id],
    }),
  }),
);

export const fastAgentPrFeedbackDeliveriesRelations = relations(
  fastAgentPrFeedbackDeliveries,
  ({ one }) => ({
    conversation: one(fastAgentConversations, {
      fields: [fastAgentPrFeedbackDeliveries.conversationId],
      references: [fastAgentConversations.id],
    }),
    task: one(tasks, {
      fields: [fastAgentPrFeedbackDeliveries.taskId],
      references: [tasks.id],
    }),
  }),
);

/**
 * slack_conversation_messages
 */

export const slackConversationMessages = pgTable(
  'slack_conversation_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    subjectUserId: text('subject_user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    slackTeamId: text('slack_team_id').notNull(),
    subjectSlackUserId: text('subject_slack_user_id').notNull(),
    senderUserId: text('sender_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    senderSlackUserId: text('sender_slack_user_id'),
    slackChannelId: text('slack_channel_id').notNull(),
    conversationKind: text('conversation_kind')
      .notNull()
      .$type<'dm' | 'thread'>(),
    threadTs: text('thread_ts'),
    messageTs: text('message_ts').notNull(),
    messageAt: timestamp('message_at').notNull(),
    direction: text('direction').notNull().$type<'inbound' | 'outbound'>(),
    authorKind: text('author_kind')
      .notNull()
      .$type<'roomote' | 'user' | 'admin' | 'system'>(),
    source: text('source').notNull(),
    text: text('text').notNull().default(''),
    metadata: jsonb('metadata')
      .notNull()
      .default(sql`'{}'::jsonb`)
      .$type<Record<string, unknown>>(),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('slack_conversation_messages_deployment_user_message_at_idx').on(
      table.subjectUserId,
      table.messageAt,
    ),
    index('slack_conversation_messages_deployment_user_thread_idx').on(
      table.subjectUserId,
      table.slackChannelId,
      table.threadTs,
      table.messageAt,
    ),
    index('slack_conversation_messages_task_id_idx').on(table.taskId),
    index('slack_conversation_messages_run_id_idx').on(table.runId),
    uniqueIndex('slack_conversation_messages_team_channel_message_unique').on(
      table.slackTeamId,
      table.slackChannelId,
      table.messageTs,
    ),
  ],
);

export const slackConversationMessagesRelations = relations(
  slackConversationMessages,
  ({ one }) => ({
    subjectUser: one(users, {
      fields: [slackConversationMessages.subjectUserId],
      references: [users.id],
    }),
    senderUser: one(users, {
      fields: [slackConversationMessages.senderUserId],
      references: [users.id],
    }),
    task: one(tasks, {
      fields: [slackConversationMessages.taskId],
      references: [tasks.id],
    }),
    run: one(taskRuns, {
      fields: [slackConversationMessages.runId],
      references: [taskRuns.id],
    }),
  }),
);

/**
 * slack_fast_integration_calls
 *
 * N-1 rollback: no longer written after removal of the dedicated Fast
 * integration-call audit. The previous release still inserts and updates this
 * table; drop it only after that release is no longer the supported rollback
 * target. Existing rows are retained until that follow-up migration.
 */
export const slackFastIntegrationCalls = pgTable(
  'slack_fast_integration_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fastAgentConversationId: uuid('fast_agent_conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    slackTeamId: text('slack_team_id').notNull(),
    slackChannel: text('slack_channel').notNull(),
    slackThreadTs: text('slack_thread_ts').notNull(),
    slackMessageTs: text('slack_message_ts').notNull(),
    integrationId: text('integration_id').notNull(),
    toolName: text('tool_name').notNull(),
    arguments: jsonb('arguments').notNull().$type<Record<string, unknown>>(),
    status: text('status')
      .notNull()
      .$type<'executing' | 'succeeded' | 'failed'>(),
    resultPreview: text('result_preview'),
    error: text('error'),
    startedAt: timestamp('started_at').notNull().defaultNow(),
    completedAt: timestamp('completed_at'),
    durationMs: integer('duration_ms'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('slack_fast_integration_calls_conversation_idx').on(
      table.fastAgentConversationId,
      table.createdAt,
    ),
    index('slack_fast_integration_calls_user_idx').on(
      table.userId,
      table.createdAt,
    ),
    index('slack_fast_integration_calls_status_idx').on(
      table.status,
      table.createdAt,
    ),
  ],
);

/**
 * linear_pending_selections
 *
 * Stores pending workspace selection state during the Linear elicitation flow.
 * When LLM routing is unavailable, we ask the user to select a workspace for
 * the standard delegated-task path. This table tracks which step we're at and
 * stores the workspace choices shown to the user.
 */

/**
 * N-1 rollback: no longer written since Linear sessions use the session flow
 * (the workspace elicitation flow is gone). The previous release still reads
 * and writes this table; drop it only after that release is no longer the
 * supported rollback target.
 */
export const linearPendingSelections = pgTable(
  'linear_pending_selections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: text('session_id').notNull().unique(), // Linear agent session ID
    linearOrganizationId: text('linear_organization_id').notNull(),
    userId: text('user_id').references(() => users.id),
    step: text('step')
      .notNull()
      .default('awaiting_workspace')
      .$type<LinearPendingSelectionStep>(),
    payload: jsonb('payload').notNull(), // Original webhook payload
    selectedRepo: text('selected_repo'), // Repository fullName, environment ID, or ALL_REPOSITORIES
    workspaceOptions:
      jsonb('workspace_options').$type<
        Array<{ type: 'all' | 'environment'; id: string; name: string }>
      >(), // Available workspaces shown to user
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('linear_pending_selections_expires_at_idx').on(table.expiresAt),
    index('linear_pending_selections_step_idx').on(table.step),
  ],
);

export const linearPendingSelectionsRelations = relations(
  linearPendingSelections,
  ({ one }) => ({
    user: one(users, {
      fields: [linearPendingSelections.userId],
      references: [users.id],
    }),
  }),
);

/**
 * automations
 *
 * One row per automation, keyed by the canonical snake_case automation key.
 * Rows for every known key are seeded by ensureAutomationRows so
 * tasks.initiator_automation can hold a real FK. Internal automations
 * (internal = true) launch tasks but are hidden from the settings UI.
 */

export const automations = pgTable('automations', {
  key: text('key').primaryKey().$type<BackgroundAutomationKey>(),
  enabled: boolean('enabled').notNull().default(false),
  internal: boolean('internal').notNull().default(false),
  /** Encrypted opaque bearer token for an optional built-in webhook trigger. */
  webhookSecret: encryptedText('webhook_secret'),
  schedule: jsonb('schedule')
    .notNull()
    .default({})
    .$type<Record<string, unknown>>(),
  instructions: text('instructions'),
  settings: jsonb('settings')
    .notNull()
    .default({})
    .$type<Record<string, unknown>>(),
  targets: jsonb('targets')
    .notNull()
    .default(sql`'[]'::jsonb`)
    .$type<AutomationTarget[]>(),
  lastRunAt: timestamp('last_run_at'),
  lastSucceededAt: timestamp('last_succeeded_at'),
  lastFailedAt: timestamp('last_failed_at'),
  lastError: text('last_error'),
  scanCursor: jsonb('scan_cursor').$type<AutomationScanCursor | null>(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const automationsRelations = relations(automations, ({ many }) => ({
  tasks: many(tasks),
  sessions: many(sessions),
  workItems: many(workItems),
  trackedMessages: many(trackedMessages),
}));

export type SessionOwnerKind = 'user' | 'automation' | 'system';
export type SessionSourceSurface = TaskSurface | FastAgentSurface;
export type { SessionManualStatus, SessionPrivacy, SessionStatus };
export type SessionTaskOrigin =
  | 'direct_launch'
  | 'fast_delegation'
  | 'backfill'
  | 'follow_up';
export type SessionParticipantRole = 'owner' | 'member';
export type SessionBackfillPhase =
  | 'fast_conversations'
  | 'fast_tasks'
  | 'tasks'
  | 'participants';
export type SessionStatusJudgmentSourceKind = 'fast_turn' | 'task_terminal';
export type SessionStatusJudgmentState =
  | 'awaiting_settlement'
  | 'pending'
  | 'processing'
  | 'applied'
  | 'ignored'
  | 'failed'
  | 'stale';

/**
 * sessions
 *
 * Additive Session storage is intentionally separate from tasks and Fast
 * conversations so the previous release remains safe against this schema for
 * N-1 rollback. Existing operational records remain canonical.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    titleEditedByUserAt: timestamp('title_edited_by_user_at'),
    llmTitleCheckpoint: integer('llm_title_checkpoint').notNull().default(0),
    ownerKind: text('owner_kind').notNull().$type<SessionOwnerKind>(),
    ownerUserId: text('owner_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ownerAutomation: text('owner_automation')
      .$type<BackgroundAutomationKey>()
      .references(() => automations.key, { onDelete: 'set null' }),
    privacy: text('privacy')
      .notNull()
      .default('shared')
      .$type<SessionPrivacy>(),
    privateOwnerUserId: text('private_owner_user_id').references(
      () => users.id,
      { onDelete: 'cascade' },
    ),
    sourceSurface: text('source_surface')
      .notNull()
      .$type<SessionSourceSurface>(),
    sourceTrigger: text('source_trigger').notNull().$type<TaskTrigger>(),
    fastConversationId: uuid('fast_conversation_id').references(
      () => fastAgentConversations.id,
      { onDelete: 'set null' },
    ),
    visibility: text('visibility')
      .notNull()
      .default('visible')
      .$type<TaskVisibility>(),
    activityAt: bigint('activity_at', { mode: 'number' }).notNull(),
    cachedStatus: text('cached_status').$type<SessionStatus>(),
    // Optional user-selected status. When present, runtime reconciliation
    // preserves it while cached_status remains the deterministic lifecycle
    // status. 'done' is intentionally valid here but not in cached_status.
    manualStatus: text('manual_status').$type<SessionManualStatus>(),
    manualStatusSetAt: timestamp('manual_status_set_at'),
    /**
     * When Auto tool approvals stopped for this session because a call could
     * not be assessed. From then on its default tools ask a person.
     */
    autoToolApprovalsSuspendedAt: timestamp('auto_tool_approvals_suspended_at'),
    /**
     * Whether the session owner turned Auto tool approvals on for this
     * session. Off until they do: Auto is a per-session choice.
     */
    autoToolApprovalsEnabled: boolean('auto_tool_approvals_enabled')
      .notNull()
      .default(false),
    inactivityDueAt: timestamp('inactivity_due_at'),
    // Fast-conversation responding lease: while this is in the future, status
    // recomputation treats the conversation as actively responding. TTL-based
    // so a crashed turn self-heals instead of pinning the session 'active'.
    respondingUntil: timestamp('responding_until'),
    archivedAt: timestamp('archived_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('sessions_visibility_activity_at_idx').on(
      table.visibility,
      table.activityAt.desc(),
      table.id.desc(),
    ),
    index('sessions_inactivity_due_idx')
      .on(table.visibility, table.inactivityDueAt, table.id)
      .where(
        sql`${table.inactivityDueAt} IS NOT NULL AND ${table.manualStatus} IS NULL`,
      ),
    index('sessions_owner_user_id_idx').on(table.ownerUserId),
    uniqueIndex('sessions_fast_conversation_id_unique')
      .on(table.fastConversationId)
      .where(sql`${table.fastConversationId} IS NOT NULL`),
    check(
      'sessions_owner_shape_check',
      // Owner FKs use ON DELETE SET NULL so retained Sessions can outlive
      // deleted users and automation definitions. The shape still prevents a
      // value from being stored in the wrong owner column.
      sql`(${table.ownerKind} = 'user' AND ${table.ownerAutomation} IS NULL) OR (${table.ownerKind} = 'automation' AND ${table.ownerUserId} IS NULL) OR (${table.ownerKind} = 'system' AND ${table.ownerUserId} IS NULL AND ${table.ownerAutomation} IS NULL)`,
    ),
    check(
      'sessions_owner_kind_check',
      sql`${table.ownerKind} in ('user', 'automation', 'system')`,
    ),
    check(
      'sessions_privacy_check',
      sql`${table.privacy} in ('shared', 'private')`,
    ),
    check(
      'sessions_private_owner_check',
      sql`(${table.privacy} = 'shared' AND ${table.privateOwnerUserId} IS NULL) OR (${table.privacy} = 'private' AND ${table.privateOwnerUserId} IS NOT NULL AND ${table.privateOwnerUserId} = ${table.ownerUserId})`,
    ),
    check(
      'sessions_source_surface_check',
      sql`${table.sourceSurface} in ('web', 'api', 'slack', 'teams', 'telegram', 'discord', 'agentmail', 'linear', 'github', 'gitlab', 'gitea', 'ado', 'bitbucket', 'system', 'automation')`,
    ),
    check(
      'sessions_source_trigger_check',
      sql`${table.sourceTrigger} in ('message', 'webhook', 'schedule', 'manual')`,
    ),
    check(
      'sessions_visibility_check',
      sql`${table.visibility} in ('visible', 'hidden')`,
    ),
    check(
      'sessions_cached_status_check',
      sql`${table.cachedStatus} IS NULL OR ${table.cachedStatus} in ('active', 'needs_input', 'blocked', 'ready')`,
    ),
    check(
      'sessions_manual_status_check',
      sql`${table.manualStatus} IS NULL OR ${table.manualStatus} in ('active', 'needs_input', 'blocked', 'ready', 'done')`,
    ),
  ],
);

/** Owner-bound credentials are additive and leave N-1 readers/writers untouched. */
export const serviceCredentials = pgTable(
  'service_credentials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Provenance only: the Session the key was approved in, or null when it
    // was added from Settings. An integration belongs to its owner and is
    // usable from every Session and coding run of that owner.
    sessionId: uuid('session_id').references(() => sessions.id, {
      onDelete: 'set null',
    }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    origin: text('origin').notNull(),
    // Any lowercase RFC 7230 token; validated by the shared credential header
    // schema at prepare time, never constrained here.
    headerName: text('header_name').notNull(),
    headerPrefix: text('header_prefix')
      .notNull()
      .$type<'' | 'Bearer ' | 'Basic ' | 'Token '>(),
    // Method policy enforced by the egress gateway authorize path. Additive
    // with a read-only default so grants approved before it existed stay
    // GET/HEAD-only; N-1 code ignores the column.
    allowedMethods: text('allowed_methods')
      .array()
      .notNull()
      .default(sql`'{GET,HEAD}'::text[]`)
      .$type<CredentialEgressMethod[]>(),
    visibility: text('visibility')
      .notNull()
      .default('owner')
      .$type<import('@roomote/types').ServiceCredentialVisibility>(),
    value: encryptedText('value'),
    /** Null: kept until revoked. */
    expiresAt: timestamp('expires_at'),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('service_credentials_session_owner_idx').on(
      table.sessionId,
      table.ownerUserId,
    ),
  ],
);

export const serviceCredentialApprovals = pgTable(
  'service_credential_approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    origin: text('origin').notNull(),
    // Any lowercase RFC 7230 token; validated by the shared credential header
    // schema at prepare time, never constrained here.
    headerName: text('header_name').notNull(),
    headerPrefix: text('header_prefix')
      .notNull()
      .$type<'' | 'Bearer ' | 'Basic ' | 'Token '>(),
    allowedMethods: text('allowed_methods')
      .array()
      .notNull()
      .default(sql`'{GET,HEAD}'::text[]`)
      .$type<CredentialEgressMethod[]>(),
    visibility: text('visibility')
      .notNull()
      .default('owner')
      .$type<import('@roomote/types').ServiceCredentialVisibility>(),
    /** How long the resulting integration lives once the key is entered; null keeps it until revoked. */
    lifetimeHours: integer('lifetime_hours'),
    /** The window for entering the key, not the integration's lifetime. */
    expiresAt: timestamp('expires_at').notNull(),
    consumedAt: timestamp('consumed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('service_credential_approvals_session_owner_idx').on(
      table.sessionId,
      table.ownerUserId,
    ),
  ],
);

// No payload, URL query/path, headers, or error detail belongs in this audit.
export const serviceCredentialAudit = pgTable('service_credential_audit', {
  id: uuid('id').primaryKey().defaultRandom(),
  actorUserId: text('actor_user_id'),
  secretRef: uuid('secret_ref'),
  method: text('method').$type<
    'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  >(),
  destination: text('destination'),
  outcome: text('outcome')
    .notNull()
    .$type<'started' | 'succeeded' | 'denied' | 'failed'>(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

/**
 * integration_tool_policies
 *
 * Integration tool approvals: durable
 * approval policy for code-mode integration tool calls in Sessions. One row
 * per (integration, tool); deployment-scoped and admin-configured. Absence of
 * a row is the default `allow`, which preserves the pre-experiment behavior.
 * Policies never widen access: provider, actor, and admin authorization
 * ceilings still decide which tools are mounted at all. Additive; N-1 code
 * never reads or writes it.
 */
export const integrationToolPolicies = pgTable(
  'integration_tool_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    integrationId: text('integration_id').notNull(),
    toolName: text('tool_name').notNull(),
    mode: text('mode')
      .notNull()
      .$type<import('@roomote/types').IntegrationToolPolicyMode>(),
    /** N-1: unused since Auto became a deployment setting; drop next release. */
    auto: boolean('auto').notNull().default(false),
    updatedByUserId: text('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('integration_tool_policies_tool_idx').on(
      table.integrationId,
      table.toolName,
    ),
  ],
);

/**
 * integration_tool_user_policies
 *
 * Integration tool approvals: personal
 * per-tool approval modes. Same modes as `integration_tool_policies`, scoped
 * to one user's own Sessions, and only ever tightening: the stricter of the
 * deployment and personal mode applies. `allow` is stored as no row. Rows
 * cascade with their user. Additive; N-1 code never reads or writes it.
 */
export const integrationToolUserPolicies = pgTable(
  'integration_tool_user_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    integrationId: text('integration_id').notNull(),
    toolName: text('tool_name').notNull(),
    mode: text('mode')
      .notNull()
      .$type<import('@roomote/types').IntegrationToolPolicyMode>(),
    /** N-1: unused since Auto became a deployment setting; drop next release. */
    auto: boolean('auto').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('integration_tool_user_policies_tool_idx').on(
      table.userId,
      table.integrationId,
      table.toolName,
    ),
  ],
);

/**
 * integration_tool_approval_requests
 *
 * Integration tool approvals: pending
 * and decided approval requests for code-mode integration tool calls gated by
 * an `ask` policy. One row is both the pending request and its redacted audit
 * outcome: arguments are stored only as a redacted display summary; the
 * decision is bound to the exact native permission request and consumed once
 * by the OpenCode runtime. Secret-looking values are redacted before insert;
 * nothing here may carry raw credential material. Terminal states are never
 * resurrected: an expired or cancelled row stays decided forever. Additive;
 * N-1 code never reads or writes it.
 */
export const integrationToolApprovalRequests = pgTable(
  'integration_tool_approval_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    /** The Session owner the agent acts for; only this user may decide. */
    requesterUserId: text('requester_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /**
     * The task whose agent asked, or null for the Session's own agent. A
     * task's approved row is claimed by the integration proxy for that task's
     * exact call rather than relayed by a bridge.
     */
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'cascade',
    }),
    integrationId: text('integration_id').notNull(),
    toolName: text('tool_name').notNull(),
    /** The OpenCode permission request this decision replies to. */
    nativeRequestId: text('native_request_id').notNull(),
    /** SHA-256 hex of the canonical {integrationId, toolName, args} payload. */
    argsFingerprint: text('args_fingerprint').notNull(),
    /** Redacted argument preview for the approver and the audit trail. */
    argsSummary: jsonb('args_summary').notNull(),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<import('@roomote/types').IntegrationToolApprovalStatus>(),
    decidedByUserId: text('decided_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    decidedAt: timestamp('decided_at'),
    /** Why a cancelled request was cancelled (for example experiment disabled). */
    cancelReason: text('cancel_reason'),
    /**
     * What the decision model made of this Ask first call under Auto mode,
     * recorded beside the decision.
     */
    autoEvaluation:
      jsonb('auto_evaluation').$type<
        import('@roomote/types').IntegrationToolAutoEvaluation
      >(),
    /** The window for the requester to answer; unresolved rows fail closed. */
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('integration_tool_approvals_session_requester_idx').on(
      table.sessionId,
      table.requesterUserId,
      table.status,
    ),
    index('integration_tool_approvals_task_call_idx').on(
      table.taskId,
      table.argsFingerprint,
      table.status,
    ),
    // One open ask per native permission request; the runtime never reuses
    // request ids, so identical re-asks are separate decisions by design.
    uniqueIndex('integration_tool_approvals_pending_native_idx')
      .on(table.sessionId, table.nativeRequestId)
      .where(sql`status = 'pending'`),
  ],
);

/**
 * Risk assessments Auto mode made of calls it did not decide (Auto off,
 * hosted judgment model present): a log for comparing the model's view with
 * real traffic before Auto is turned on. Not tied to an approval row, since
 * those calls never asked anyone.
 */
export const integrationToolAutoEvaluations = pgTable(
  'integration_tool_auto_evaluations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    taskId: text('task_id').references(() => tasks.id, {
      onDelete: 'cascade',
    }),
    integrationId: text('integration_id').notNull(),
    toolName: text('tool_name').notNull(),
    /** Redacted argument preview, as on an approval row. */
    argsSummary: jsonb('args_summary').notNull(),
    evaluation: jsonb('evaluation')
      .notNull()
      .$type<import('@roomote/types').IntegrationToolAutoEvaluation>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('integration_tool_auto_evaluations_created_at_idx').on(
      table.createdAt.desc(),
    ),
  ],
);

/**
 * integration_tool_session_overrides
 *
 * Integration tool approvals:
 * requester-owned, session-scoped overrides of a tool's approval mode. `allow`
 * records "don't ask again this session" for a tool the deployment gates with
 * `ask`; `ask` gates a default-allow tool for this session only. A deployment
 * `reject` policy is never loosened by a row here, and rows cascade with
 * their session. Additive; N-1 code never reads or writes it.
 */
export const integrationToolSessionOverrides = pgTable(
  'integration_tool_session_overrides',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    integrationId: text('integration_id').notNull(),
    toolName: text('tool_name').notNull(),
    mode: text('mode')
      .notNull()
      .$type<import('@roomote/types').IntegrationToolSessionOverrideMode>(),
    setByUserId: text('set_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('integration_tool_session_overrides_tool_idx').on(
      table.sessionId,
      table.integrationId,
      table.toolName,
    ),
  ],
);

/**
 * Credential egress control plane (additive, N-1 safe: previous releases never
 * read these tables). One row per attached run that a trusted controller
 * registered with the credential-substituting egress gateway. The
 * `connectorIdentity` is what the gateway authenticates at connection time;
 * it is never derived from anything the sandbox sends.
 */
export const credentialEgressWorkloads = pgTable(
  'credential_egress_workloads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    taskRunId: integer('task_run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    connectorIdentity: text('connector_identity').notNull(),
    // Bumped on re-registration (resume, actor change, connector rotation).
    // Substitutes are bound to the generation they were minted in.
    generation: integer('generation').notNull().default(1),
    status: text('status')
      .notNull()
      .default('active')
      .$type<'active' | 'terminated'>(),
    // Controller-renewed lease; never extended on a sandbox's say-so.
    expiresAt: timestamp('expires_at').notNull(),
    terminatedAt: timestamp('terminated_at'),
    terminationReason: text('termination_reason'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('credential_egress_workloads_active_run_unique')
      .on(table.taskRunId)
      .where(sql`${table.status} = 'active'`),
    uniqueIndex('credential_egress_workloads_active_connector_unique')
      .on(table.connectorIdentity)
      .where(sql`${table.status} = 'active'`),
    index('credential_egress_workloads_session_idx').on(table.sessionId),
    check(
      'credential_egress_workloads_status_check',
      sql`${table.status} in ('active', 'terminated')`,
    ),
  ],
);

/**
 * Session-owned Goal Mode state. Child tasks are execution units and never
 * own or advance this lifecycle. The legacy tasks.goal_* columns remain for
 * N-1 rollback only and are intentionally not read or written by new code.
 */
export const sessionGoals = pgTable(
  'session_goals',
  {
    sessionId: uuid('session_id')
      .primaryKey()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    objective: text('objective').notNull(),
    status: text('status').notNull().$type<SessionGoalStatus>(),
    maxContinuations: integer('max_continuations').notNull(),
    continuationsUsed: integer('continuations_used').notNull().default(0),
    blockedReason: text('blocked_reason'),
    completedAt: timestamp('completed_at'),
    lastContinuationId: text('last_continuation_id').notNull(),
    continuationIds: text('continuation_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    generationIds: text('generation_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    blockerCandidateReason: text('blocker_candidate_reason'),
    blockerCandidateCount: integer('blocker_candidate_count')
      .notNull()
      .default(0),
    blockerLastContinuationUsed: integer('blocker_last_continuation_used'),
    startedAt: timestamp('started_at').notNull().defaultNow(),
    endedAt: timestamp('ended_at'),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    check(
      'session_goals_status_check',
      sql`${table.status} in ('active', 'complete', 'blocked', 'budget_limited', 'canceled')`,
    ),
    check(
      'session_goals_continuations_check',
      sql`${table.continuationsUsed} >= 0 AND ${table.maxContinuations} > 0`,
    ),
    check(
      'session_goals_blocker_candidate_count_check',
      sql`${table.blockerCandidateCount} >= 0`,
    ),
  ],
);

/**
 * Durable status-judgment requests and their bounded, transcript-free results.
 * Rows are both the recovery outbox and the ordered history used by the
 * experimental board. They never replace deterministic Session lifecycle.
 */
export const sessionStatusJudgments = pgTable(
  'session_status_judgments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    sourceEventId: text('source_event_id').notNull(),
    generation: integer('generation').notNull(),
    sourceKind: text('source_kind')
      .notNull()
      .$type<SessionStatusJudgmentSourceKind>(),
    state: text('state')
      .notNull()
      .default('pending')
      .$type<SessionStatusJudgmentState>(),
    outcome: text('outcome').$type<SessionStatusJudgmentOutcome>(),
    confidence: real('confidence'),
    probabilities: jsonb('probabilities').$type<Partial<
      Record<SessionStatusJudgmentOutcome, number>
    > | null>(),
    model: text('model'),
    attempts: integer('attempts').notNull().default(0),
    claimedAt: timestamp('claimed_at'),
    settledAt: timestamp('settled_at'),
    judgedAt: timestamp('judged_at'),
    errorCode: text('error_code'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_status_judgments_session_event_unique').on(
      table.sessionId,
      table.sourceEventId,
    ),
    uniqueIndex('session_status_judgments_session_generation_unique').on(
      table.sessionId,
      table.generation,
    ),
    index('session_status_judgments_pending_idx').on(
      table.state,
      table.createdAt,
    ),
    index('session_status_judgments_session_generation_idx').on(
      table.sessionId,
      table.generation.desc(),
    ),
    check(
      'session_status_judgments_source_kind_check',
      sql`${table.sourceKind} in ('fast_turn', 'task_terminal')`,
    ),
    check(
      'session_status_judgments_state_check',
      sql`${table.state} in ('awaiting_settlement', 'pending', 'processing', 'applied', 'ignored', 'failed', 'stale')`,
    ),
    check(
      'session_status_judgments_outcome_check',
      sql`${table.outcome} IS NULL OR ${table.outcome} in ('open', 'done', 'blocked', 'needs_input', 'unclear')`,
    ),
    check(
      'session_status_judgments_confidence_check',
      sql`${table.confidence} IS NULL OR (${table.confidence} >= 0 AND ${table.confidence} <= 1)`,
    ),
    check(
      'session_status_judgments_attempts_check',
      sql`${table.attempts} >= 0`,
    ),
  ],
);

export type SessionDoneWebhookDeliveryStatus =
  | 'pending'
  | 'delivered'
  | 'failed'
  | 'skipped';

/** Durable at-least-once delivery outbox for decision-model completion events. */
export const sessionDoneWebhookDeliveries = pgTable(
  'session_done_webhook_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    judgmentId: uuid('judgment_id')
      .notNull()
      .references(() => sessionStatusJudgments.id, { onDelete: 'cascade' }),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<SessionDoneWebhookDeliveryStatus>(),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at').notNull().defaultNow(),
    lastError: text('last_error'),
    deliveredAt: timestamp('delivered_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_done_webhook_deliveries_judgment_unique').on(
      table.judgmentId,
    ),
    index('session_done_webhook_deliveries_due_idx').on(
      table.status,
      table.nextAttemptAt,
      table.leaseExpiresAt,
    ),
    check(
      'session_done_webhook_deliveries_status_check',
      sql`${table.status} in ('pending', 'delivered', 'failed', 'skipped')`,
    ),
    check(
      'session_done_webhook_deliveries_attempts_check',
      sql`${table.attempts} >= 0`,
    ),
  ],
);

/** Only a keyed hash of each substitute token is ever stored. */
export const credentialEgressSubstitutes = pgTable(
  'credential_egress_substitutes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workloadId: uuid('workload_id')
      .notNull()
      .references(() => credentialEgressWorkloads.id, { onDelete: 'cascade' }),
    secretId: uuid('secret_id')
      .notNull()
      .references(() => serviceCredentials.id, { onDelete: 'cascade' }),
    generation: integer('generation').notNull(),
    tokenHash: text('token_hash').notNull(),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('credential_egress_substitutes_token_hash_unique').on(
      table.tokenHash,
    ),
    uniqueIndex(
      'credential_egress_substitutes_workload_secret_generation_unique',
    ).on(table.workloadId, table.secretId, table.generation),
  ],
);

// Evaluation attempts, not proof of credential/byte release: an allowed
// evaluation can still be denied by the final live read after this insert.
// Each id identifies one attempt; authorizationId is caller-controlled
// correlation only, never authority or a unique/final exchange outcome.
// Bounded codes only: never paths, query strings, headers, tokens, upstream
// errors, or credential material.
export const credentialEgressAudit = pgTable('credential_egress_audit', {
  id: uuid('id').primaryKey().defaultRandom(),
  authorizationId: uuid('authorization_id'),
  workloadId: uuid('workload_id'),
  sessionId: uuid('session_id'),
  actorUserId: text('actor_user_id'),
  secretRef: uuid('secret_ref'),
  phase: text('phase').notNull().$type<CredentialEgressPhase>(),
  method: text('method').$type<CredentialEgressMethod>(),
  destination: text('destination'),
  decision: text('decision').notNull().$type<'allowed' | 'denied'>(),
  reason: text('reason').$type<CredentialEgressDenialReason>(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

/**
 * Append-only acceleration feed the gateway polls to cancel in-flight
 * streams early. Live per-request authorization stays the source of truth;
 * missing an event here never grants access.
 */
export const credentialEgressRevocations = pgTable(
  'credential_egress_revocations',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    kind: text('kind').notNull().$type<CredentialEgressRevocationKind>(),
    workloadId: uuid('workload_id'),
    secretRef: uuid('secret_ref'),
    generation: integer('generation'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
);

/** Additive task linkage retained independently for N-1 rollback safety. */
export const sessionTasks = pgTable(
  'session_tasks',
  {
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    attachedAt: timestamp('attached_at').notNull().defaultNow(),
    origin: text('origin').notNull().$type<SessionTaskOrigin>(),
  },
  (table) => [
    primaryKey({
      name: 'session_tasks_session_id_task_id_pk',
      columns: [table.sessionId, table.taskId],
    }),
    uniqueIndex('session_tasks_task_id_unique').on(table.taskId),
    index('session_tasks_session_attached_at_idx').on(
      table.sessionId,
      table.attachedAt.desc(),
    ),
    check(
      'session_tasks_origin_check',
      sql`${table.origin} in ('direct_launch', 'fast_delegation', 'backfill', 'follow_up')`,
    ),
  ],
);

/** Additive read-state storage retained independently for N-1 rollback safety. */
export const sessionParticipants = pgTable(
  'session_participants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, {
        onDelete: 'cascade',
      }),
    role: text('role')
      .notNull()
      .default('member')
      .$type<SessionParticipantRole>(),
    lastReadEventAt: bigint('last_read_event_at', { mode: 'number' }),
    lastReadEventId: text('last_read_event_id'),
    lastNotifiedEventAt: bigint('last_notified_event_at', { mode: 'number' }),
    lastNotifiedEventId: text('last_notified_event_id'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_participants_session_user_unique').on(
      table.sessionId,
      table.userId,
    ),
    index('session_participants_user_id_idx').on(table.userId),
    check(
      'session_participants_role_check',
      sql`${table.role} in ('owner', 'member')`,
    ),
  ],
);

/** User-scoped Session pins mirror task pins without changing task storage. */
export const sessionPins = pgTable(
  'session_pins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_pins_user_session_unique').on(
      table.userId,
      table.sessionId,
    ),
    index('session_pins_user_updated_at_idx').on(table.userId, table.updatedAt),
    index('session_pins_session_id_idx').on(table.sessionId),
  ],
);

/** Durable bounded-backfill position retained independently for N-1 safety. */
export const sessionBackfillState = pgTable(
  'session_backfill_state',
  {
    key: text('key').primaryKey(),
    phase: text('phase')
      .notNull()
      .default('fast_conversations')
      .$type<SessionBackfillPhase>(),
    cursorCreatedAt: timestamp('cursor_created_at'),
    cursorId: text('cursor_id'),
    completedAt: timestamp('completed_at'),
    lastRunAt: timestamp('last_run_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    check(
      'session_backfill_state_phase_check',
      sql`${table.phase} in ('fast_conversations', 'fast_tasks', 'tasks', 'participants')`,
    ),
    check(
      'session_backfill_state_cursor_shape_check',
      sql`(${table.cursorCreatedAt} IS NULL) = (${table.cursorId} IS NULL)`,
    ),
  ],
);

export const sessionsRelations = relations(sessions, ({ one, many }) => ({
  ownerUser: one(users, {
    fields: [sessions.ownerUserId],
    references: [users.id],
    relationName: 'sessionOwnerUser',
  }),
  ownerAutomationRow: one(automations, {
    fields: [sessions.ownerAutomation],
    references: [automations.key],
  }),
  fastConversation: one(fastAgentConversations, {
    fields: [sessions.fastConversationId],
    references: [fastAgentConversations.id],
  }),
  tasks: many(sessionTasks),
  participants: many(sessionParticipants),
  pins: many(sessionPins),
  statusJudgments: many(sessionStatusJudgments),
  doneWebhookDeliveries: many(sessionDoneWebhookDeliveries),
  usageEvents: many(llmUsageEvents),
}));

export const sessionStatusJudgmentsRelations = relations(
  sessionStatusJudgments,
  ({ one }) => ({
    session: one(sessions, {
      fields: [sessionStatusJudgments.sessionId],
      references: [sessions.id],
    }),
  }),
);

export const sessionDoneWebhookDeliveriesRelations = relations(
  sessionDoneWebhookDeliveries,
  ({ one }) => ({
    session: one(sessions, {
      fields: [sessionDoneWebhookDeliveries.sessionId],
      references: [sessions.id],
    }),
    judgment: one(sessionStatusJudgments, {
      fields: [sessionDoneWebhookDeliveries.judgmentId],
      references: [sessionStatusJudgments.id],
    }),
  }),
);

export const sessionTasksRelations = relations(sessionTasks, ({ one }) => ({
  session: one(sessions, {
    fields: [sessionTasks.sessionId],
    references: [sessions.id],
  }),
  task: one(tasks, {
    fields: [sessionTasks.taskId],
    references: [tasks.id],
  }),
}));

export const sessionParticipantsRelations = relations(
  sessionParticipants,
  ({ one }) => ({
    session: one(sessions, {
      fields: [sessionParticipants.sessionId],
      references: [sessions.id],
    }),
    user: one(users, {
      fields: [sessionParticipants.userId],
      references: [users.id],
    }),
  }),
);

export const sessionPinsRelations = relations(sessionPins, ({ one }) => ({
  session: one(sessions, {
    fields: [sessionPins.sessionId],
    references: [sessions.id],
  }),
  user: one(users, {
    fields: [sessionPins.userId],
    references: [users.id],
  }),
}));

/**
 * custom_automations
 *
 * User-defined prompt + cadence + environment + destination automations.
 * Separate from the fixed-catalog `automations` key table. Launched tasks
 * stamp initiator_automation = 'custom_automation' (internal seeded key)
 * and carry the row id/name via actorExternalId/actorDisplayName.
 */
export const customAutomations = pgTable(
  'custom_automations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    prompt: text('prompt').notNull(),
    /** Encrypted opaque bearer token for the optional custom webhook trigger. */
    webhookSecret: encryptedText('webhook_secret'),
    webhookCorrelationKey: text('webhook_correlation_key'),
    launchCriteria: text('launch_criteria'),
    runWhen: jsonb('run_when').$type<CustomAutomationRunWhen | null>(),
    resultPriority: text('result_priority')
      .notNull()
      .default('normal')
      .$type<AutomationResultPriority>(),
    enabled: boolean('enabled').notNull().default(false),
    scheduleMode: text('schedule_mode').notNull().default('off'),
    cronExpression: text('cron_expression'),
    /**
     * Optional provider/model override for launched runs. Null uses the
     * deployment default task model.
     */
    model: text('model'),
    /** Optional reasoning override for the selected model. */
    reasoningEffort: text('reasoning_effort').$type<ReasoningEffort>(),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    allRepositories: boolean('all_repositories').notNull().default(false),
    noRepositories: boolean('no_repositories').notNull().default(false),
    executionMode: text('execution_mode')
      .notNull()
      .default('sandbox_task')
      .$type<CustomAutomationExecutionMode>(),
    target: jsonb('target')
      .notNull()
      .default(sql`'{}'::jsonb`)
      .$type<OptionalAutomationTarget>(),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    lastRunAt: timestamp('last_run_at'),
    lastSucceededAt: timestamp('last_succeeded_at'),
    lastFailedAt: timestamp('last_failed_at'),
    lastError: text('last_error'),
    lastLaunchedTaskId: text('last_launched_task_id').references(
      () => tasks.id,
      { onDelete: 'set null' },
    ),
    /**
     * Fencing token for concurrent launch claims. Set to NOW() when a launcher
     * reserves the row; cleared on finalize/release. Stale claims older than
     * the recovery window may be reclaimed.
     */
    launchClaimedAt: timestamp('launch_claimed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('custom_automations_name_unique_idx').on(table.name),
    index('custom_automations_enabled_idx').on(table.enabled),
    index('custom_automations_environment_id_idx').on(table.environmentId),
  ],
);

export const automationResults = pgTable(
  'automation_results',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    automationKey: text('automation_key')
      .$type<BackgroundAutomationKey>()
      .references(() => automations.key, { onDelete: 'set null' }),
    customAutomationId: uuid('custom_automation_id').references(
      () => customAutomations.id,
      { onDelete: 'set null' },
    ),
    sourceTaskId: text('source_task_id').references(() => tasks.id, {
      onDelete: 'set null',
    }),
    sourceRunId: integer('source_run_id').references(() => taskRuns.id, {
      onDelete: 'set null',
    }),
    sourceSessionId: uuid('source_session_id').references(() => sessions.id, {
      onDelete: 'set null',
    }),
    userId: text('user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    // Null marks legacy/unknown provenance and intentionally fails closed.
    resultVisibility:
      text('result_visibility').$type<AutomationResultVisibility>(),
    automationName: text('automation_name').notNull(),
    content: text('content').notNull(),
    launchCriteriaSnapshot: jsonb(
      'launch_criteria_snapshot',
    ).$type<CustomAutomationLaunchCriteriaSnapshot | null>(),
    launchCriteriaAnswers: jsonb(
      'launch_criteria_answers',
    ).$type<CustomAutomationLaunchCriteriaAnswers | null>(),
    launchCriteriaOutcome: jsonb(
      'launch_criteria_outcome',
    ).$type<CustomAutomationLaunchCriteriaOutcomes | null>(),
    resultKind: text('result_kind')
      .notNull()
      .default('outcome')
      .$type<import('@roomote/types').AutomationResultKind>(),
    headline: text('headline'),
    decisionContext: text('decision_context'),
    selectedReferenceKeys: jsonb('selected_reference_keys')
      .notNull()
      .default(sql`'[]'::jsonb`)
      .$type<string[]>(),
    preparationStatus: text('preparation_status')
      .notNull()
      .default('pending')
      .$type<import('@roomote/types').AutomationResultPreparationStatus>(),
    preparationAttempts: integer('preparation_attempts').notNull().default(0),
    preparationVersion: integer('preparation_version').notNull().default(1),
    preparedAt: timestamp('prepared_at'),
    preparationErrorCode: text('preparation_error_code'),
    priority: text('priority')
      .notNull()
      .default('normal')
      .$type<AutomationResultPriority>(),
    dedupeKey: text('dedupe_key').notNull(),
    acceptedAt: timestamp('accepted_at'),
    acceptanceReason: text('acceptance_reason').$type<
      'manual' | 'pull_request_merged'
    >(),
    ignoredAt: timestamp('ignored_at'),
    supersededAt: timestamp('superseded_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('automation_results_dedupe_key_unique_idx').on(table.dedupeKey),
    index('automation_results_inbox_idx').on(table.priority, table.createdAt),
    index('automation_results_user_id_idx').on(table.userId),
    index('automation_results_source_task_id_idx').on(table.sourceTaskId),
    index('automation_results_source_run_id_idx').on(table.sourceRunId),
    index('automation_results_source_session_id_idx').on(table.sourceSessionId),
    index('automation_results_preparation_status_created_at_idx').on(
      table.preparationStatus,
      table.createdAt,
    ),
    check(
      'automation_results_result_kind_check',
      sql`${table.resultKind} in ('outcome', 'input_request')`,
    ),
    check(
      'automation_results_preparation_status_check',
      sql`${table.preparationStatus} in ('pending', 'ready', 'failed')`,
    ),
  ],
);

export const customAutomationsRelations = relations(
  customAutomations,
  ({ one }) => ({
    environment: one(environments, {
      fields: [customAutomations.environmentId],
      references: [environments.id],
    }),
    createdByUser: one(users, {
      fields: [customAutomations.createdByUserId],
      references: [users.id],
    }),
    lastLaunchedTask: one(tasks, {
      fields: [customAutomations.lastLaunchedTaskId],
      references: [tasks.id],
    }),
  }),
);

export type ManagerMcpSetupNotificationReason =
  | 'deployment_disabled'
  | 'deployment_auth_required';

export type SuggestionType =
  | 'setup_onboarding'
  | 'suggested_tasks'
  | 'sentry_triage'
  | 'dependabot_triage'
  | 'codeql_triage'
  | 'security_auditor'
  | 'code_quality_auditor'
  | 'ci_failure_triage'
  | 'setup_mcp_recommendation';

/**
 * tracked_messages
 *
 * Stage 4 registry merging agent_suggestion_messages +
 * background_automation_slack_threads + mcp_setup_manager_notifications. This
 * is a PURE registry of chat coordinates: launch state lives on work_items and
 * the reaction-launch claim CAS runs against work_items via workItemId.
 *
 * UNIQUE (kind, dedupeKey) enforces per-kind idempotency. dedupeKey formats:
 * - suggestion_card:    `${channelId}:${messageTs}` (the same suggestion may
 *                        legitimately post to multiple surfaces/channels, so
 *                        the channel is part of the key — not the workItemId).
 * - automation_thread:  `${channelId}:${threadTs}`
 * - mcp_setup_nudge:    serviceId
 */

export const trackedMessages = pgTable(
  'tracked_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    surface: text('surface').notNull().$type<TrackedMessageSurface>(),
    kind: text('kind').notNull().$type<TrackedMessageKind>(),
    dedupeKey: text('dedupe_key').notNull(),
    channelId: text('channel_id').notNull(),
    messageTs: text('message_ts'),
    threadTs: text('thread_ts'),
    // The launched-from work item (suggestion_card, mcp_setup_nudge, act
    // late-bind). Nullable: automation_thread / announcement rows have none.
    workItemId: uuid('work_item_id').references(() => workItems.id, {
      onDelete: 'set null',
    }),
    automationKey: text('automation_key')
      .$type<BackgroundAutomationKey>()
      .references(() => automations.key, { onDelete: 'set null' }),
    // Human who triggered the post (suggestion_card creator, nudge trigger).
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    summaryText: text('summary_text').notNull().default(''),
    // Per-kind extras: suggestion_card { suggestionType, suggestionId };
    // mcp_setup_nudge { reason, serviceId, triggeredBySlackUserId,
    // dismissedBySlackUserId, dismissedByUserId }; automation_thread details.
    metadata: jsonb('metadata')
      .notNull()
      .default(sql`'{}'::jsonb`)
      .$type<Record<string, unknown>>(),
    postedAt: timestamp('posted_at').notNull().defaultNow(),
    // Dismissal state (mcp_setup_nudge "No, thanks").
    dismissedAt: timestamp('dismissed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('tracked_messages_kind_dedupe_key_unique').on(
      table.kind,
      table.dedupeKey,
    ),
    index('tracked_messages_work_item_id_idx').on(table.workItemId),
    index('tracked_messages_channel_message_idx').on(
      table.channelId,
      table.messageTs,
    ),
    index('tracked_messages_automation_channel_posted_idx').on(
      table.automationKey,
      table.channelId,
      table.postedAt,
    ),
  ],
);

export const trackedMessagesRelations = relations(
  trackedMessages,
  ({ one }) => ({
    workItem: one(workItems, {
      fields: [trackedMessages.workItemId],
      references: [workItems.id],
    }),
    automation: one(automations, {
      fields: [trackedMessages.automationKey],
      references: [automations.key],
    }),
    createdByUser: one(users, {
      fields: [trackedMessages.createdByUserId],
      references: [users.id],
    }),
  }),
);

/**
 * environment_variables
 */

export const environmentVariables = pgTable(
  'environment_variables',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    value: encryptedJson<string>('value').notNull(),
    // Null denotes a system/bootstrap write performed before a user exists.
    createdByUserId: text('created_by_user_id').references(() => users.id),
    lastUpdatedByUserId: text('last_updated_by_user_id').references(
      () => users.id,
    ),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('environment_variables_user_id_idx').on(table.userId),
    uniqueIndex('environment_variables_name_unique').on(table.name),
  ],
);

export const environmentVariablesRelations = relations(
  environmentVariables,
  ({ one }) => ({
    user: one(users, {
      fields: [environmentVariables.userId],
      references: [users.id],
    }),
  }),
);

/**
 * deployment_secrets
 *
 * Deployment-owned secrets that Roomote generates and persists itself, such
 * as the auto-generated job/preview auth keypairs created at first boot when
 * `R_AUTO_GENERATE_KEYS=true`. Unlike `environment_variables`, rows here
 * are written by the runtime before any user exists, so there is no user
 * attribution.
 */

export const deploymentSecrets = pgTable(
  'deployment_secrets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    value: encryptedJson<string>('value').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [uniqueIndex('deployment_secrets_name_unique').on(table.name)],
);

/**
 * webhooks
 *
 * Records incoming webhooks from external providers (GitHub, Slack, etc.)
 * for auditing and debugging purposes.
 */

export const webhooks = pgTable(
  'webhooks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    deliveryId: text('delivery_id').notNull(),
    provider: text('provider').notNull(),
    event: text('event').notNull(),
    payload: jsonb('payload').notNull(),
    succeededAt: timestamp('succeeded_at'),
    failedAt: timestamp('failed_at'),
    error: text('error'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    // Delivery ids are only unique within a provider (GitHub GUIDs, Linear
    // delivery ids, sha256-of-body fallbacks, ...), so dedupe per provider
    // instead of globally. The recordWebhook helpers rely on this via an
    // untargeted ON CONFLICT DO NOTHING.
    uniqueIndex('webhooks_provider_delivery_id_unique').on(
      table.provider,
      table.deliveryId,
    ),
    // No separate provider index: the unique index above leads with provider
    // and serves provider-only scans.
    index('webhooks_event_idx').on(table.event),
    index('webhooks_created_at_idx').on(table.createdAt),
    check(
      'webhooks_status_exclusive',
      sql`(
        (succeeded_at IS NOT NULL)::int +
        (failed_at IS NOT NULL)::int
      ) <= 1`,
    ),
  ],
);

/**
 * environments
 *
 * Multi-repository workspace configurations that allow the deployment
 * to define environments containing multiple repositories with their
 * own services, commands, and settings.
 */

export const environments = pgTable(
  'environments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    // Null when the environment was provisioned by the system (for example
    // the declarative startup loader) before any user existed.
    createdByUserId: text('created_by_user_id').references(() => users.id),
    name: text('name').notNull(),
    description: text('description'),
    config: jsonb('config').notNull().$type<EnvironmentConfig>(),
    isEval: boolean('is_eval').notNull().default(false),
    // Source label for declaratively provisioned environments (file basename
    // or inline-env-var document reference). Null for manually managed
    // environments; cleared when the definition disappears from the
    // declarative set.
    declarativeSource: text('declarative_source'),

    // Verification state. "Configured" means the environment definition exists
    // but its current runtime configuration has not been confirmed to work by a
    // follow-up verification task. "Verified" means a verification task
    // explicitly reported success. Migration 0013 preserved existing rows as
    // verified; new environments start unverified. Any
    // runtime-affecting edit clears verification through
    // updateEnvironmentDefinition, so these fields cannot drift across the API,
    // Settings, agent, and declarative write paths.
    isVerified: boolean('is_verified').notNull().default(false),
    // Roomote task id of the verification task that most recently ran (or is
    // running) for the current configuration. Not a task-run id.
    verificationTaskId: text('verification_task_id'),
    verifiedAt: timestamp('verified_at'),
    // Latest user-safe verification failure message. Never stores secrets or
    // full environment YAML.
    verificationError: text('verification_error'),

    snapshotId: text('snapshot_id'),
    snapshotCreatedAt: timestamp('snapshot_created_at'),
    snapshotExpiresAt: timestamp('snapshot_expires_at'),
    snapshotStatus: text('snapshot_status').$type<
      'pending' | 'ready' | 'expired' | 'failed'
    >(),

    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('environments_user_id_idx').on(table.userId),
    index('environments_created_by_user_id_idx').on(table.createdByUserId),
    index('environments_snapshot_expires_at_idx').on(table.snapshotExpiresAt),
    uniqueIndex('environments_name_unique').on(table.name),
  ],
);

export const environmentConfigVersionSources = [
  'user',
  'agent',
  'api',
  'setup',
  'file',
] as const;

export type EnvironmentConfigVersionSource =
  (typeof environmentConfigVersionSources)[number];

export const environmentConfigVersions = pgTable(
  'environment_config_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    config: jsonb('config').notNull().$type<EnvironmentConfig>(),
    name: text('name').notNull(),
    description: text('description'),
    source: text('source').notNull().$type<EnvironmentConfigVersionSource>(),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('environment_config_versions_environment_id_idx').on(
      table.environmentId,
    ),
    uniqueIndex('environment_config_versions_environment_version_unique').on(
      table.environmentId,
      table.version,
    ),
  ],
);

export const environmentConfigVersionsRelations = relations(
  environmentConfigVersions,
  ({ one }) => ({
    environment: one(environments, {
      fields: [environmentConfigVersions.environmentId],
      references: [environments.id],
    }),
    createdByUser: one(users, {
      fields: [environmentConfigVersions.createdByUserId],
      references: [users.id],
    }),
  }),
);

export const environmentSnapshots = pgTable(
  'environment_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull().$type<ComputeProvider>(),
    snapshotId: text('snapshot_id'),
    snapshotCreatedAt: timestamp('snapshot_created_at'),
    snapshotExpiresAt: timestamp('snapshot_expires_at'),
    snapshotStatus: text('snapshot_status').$type<
      'pending' | 'ready' | 'expired' | 'failed'
    >(),
    // Worker release that built the snapshot. The snapshot bakes that release's
    // worker image, and install-worker.sh rejects a worker from another release,
    // so launches only reuse snapshots built by the running release.
    workerVersion: text('worker_version'),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('environment_snapshots_environment_id_idx').on(table.environmentId),
    uniqueIndex('environment_snapshots_env_provider_unique')
      .on(table.environmentId, table.provider)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

export const environmentSnapshotsRelations = relations(
  environmentSnapshots,
  ({ one }) => ({
    environment: one(environments, {
      fields: [environmentSnapshots.environmentId],
      references: [environments.id],
    }),
  }),
);

export const environmentsRelations = relations(
  environments,
  ({ one, many }) => ({
    user: one(users, {
      fields: [environments.userId],
      references: [users.id],
    }),
    createdByUser: one(users, {
      fields: [environments.createdByUserId],
      references: [users.id],
    }),
    configVersions: many(environmentConfigVersions),
    snapshots: many(environmentSnapshots),
    repositoryMappings: many(environmentRepositoryMappings),
    workItems: many(workItems),
  }),
);

/**
 * environment_repository_mappings
 */

export const environmentRepositoryMappings = pgTable(
  'environment_repository_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('env_repo_mappings_env_id_idx').on(table.environmentId),
    index('env_repo_mappings_repo_id_idx').on(table.repositoryId),
    unique('env_repo_mappings_unique').on(
      table.environmentId,
      table.repositoryId,
    ),
  ],
);

export const environmentRepositoryMappingsRelations = relations(
  environmentRepositoryMappings,
  ({ one }) => ({
    environment: one(environments, {
      fields: [environmentRepositoryMappings.environmentId],
      references: [environments.id],
    }),
    repository: one(repositories, {
      fields: [environmentRepositoryMappings.repositoryId],
      references: [repositories.id],
    }),
  }),
);

/**
 * sandbox_oidc_targets
 *
 * Tracks externally refreshed OIDC token files written into active sandboxes.
 * Rows are keyed by compute provider instance and token path so task-run-owned
 * sandboxes can keep the sandbox-local file contract stable across refreshes.
 */

export const sandboxOidcTargets = pgTable(
  'sandbox_oidc_targets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    runId: integer('run_id').references(() => taskRuns.id, {
      onDelete: 'cascade',
    }),
    computeProvider: text('compute_provider')
      .notNull()
      .$type<ComputeProvider>(),
    computeProviderId: text('compute_provider_id').notNull(),
    targetKind: text('target_kind').notNull().$type<'aws' | 'custom'>(),
    audience: text('audience').notNull(),
    tokenFile: text('token_file').notNull(),
    awsRoleArn: text('aws_role_arn'),
    awsRegion: text('aws_region'),
    refreshAt: timestamp('refresh_at').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('sandbox_oidc_targets_environment_id_idx').on(table.environmentId),
    index('sandbox_oidc_targets_run_id_idx').on(table.runId),
    index('sandbox_oidc_targets_refresh_at_idx').on(table.refreshAt),
    uniqueIndex('sandbox_oidc_targets_provider_target_file_unique').on(
      table.computeProvider,
      table.computeProviderId,
      table.tokenFile,
    ),
    check('sandbox_oidc_targets_owner_required', sql`run_id IS NOT NULL`),
  ],
);

export const sandboxOidcTargetsRelations = relations(
  sandboxOidcTargets,
  ({ one }) => ({
    environment: one(environments, {
      fields: [sandboxOidcTargets.environmentId],
      references: [environments.id],
    }),
    run: one(taskRuns, {
      fields: [sandboxOidcTargets.runId],
      references: [taskRuns.id],
    }),
  }),
);

/**
 * user_api_keys
 *
 * Stores user-specific API keys for external services.
 * Keys are encrypted at rest using the encryptedText custom type.
 */

export const userApiKeys = pgTable(
  'user_api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    apiKey: encryptedText('api_key').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('user_api_keys_user_id_idx').on(table.userId),
    uniqueIndex('user_api_keys_user_deployment_provider_unique').on(
      table.userId,
      table.provider,
    ),
  ],
);

export const userApiKeysRelations = relations(userApiKeys, ({ one }) => ({
  user: one(users, {
    fields: [userApiKeys.userId],
    references: [users.id],
  }),
}));

export const deploymentMcpEnablements = pgTable(
  'deployment_mcp_enablements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mcpId: text('mcp_id').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    enabledByUserId: text('enabled_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    disabledTools: text('disabled_tools').array(),
    // N-1 rollback: retained for the previous release's Notion access-mode code.
    toolAccessMode: text('tool_access_mode').$type<McpToolAccessMode>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [unique('deployment_mcp_enablements_mcp_unique').on(table.mcpId)],
);

export const deploymentMcpEnablementsRelations = relations(
  deploymentMcpEnablements,
  ({ one }) => ({
    enabledByUser: one(users, {
      fields: [deploymentMcpEnablements.enabledByUserId],
      references: [users.id],
    }),
  }),
);

/**
 * customMcpServers
 *
 * Deployment-scoped custom MCP servers managed by admins in Settings.
 *
 * Remote servers are never handed to sandboxes directly: they are delivered as
 * authenticated proxy URLs (`/api/mcp/custom/<id>`) and the API proxy injects
 * credentials per request. `headers` values are individually encrypted by the
 * command layer before persisting (admin_configured connection precedent), so
 * header *names* can round-trip to the browser while values never do.
 *
 * OAuth connections for these servers live in `mcpConnections` under the
 * `custom:<id>` mcpId namespace (see customMcpConnectionId in
 * packages/types), reusing oauth_state and the encrypted token columns.
 * Previous-release code ignores those rows because every curated query
 * filters mcpId against the catalog id list.
 *
 * `url` is null for stdio servers and `stdio` is null for remote servers;
 * the command layer enforces exactly one transport per row.
 */
export const customMcpServers = pgTable(
  'custom_mcp_servers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    url: text('url'),
    authType: text('auth_type')
      .notNull()
      .default('none')
      .$type<CustomMcpServerAuthType>(),
    headers: jsonb('headers').$type<Record<string, string>>(),
    stdio: jsonb('stdio').$type<CustomMcpServerStdioConfig>(),
    disabledTools: text('disabled_tools').array(),
    manualClientId: text('manual_client_id'),
    manualClientSecret: encryptedText('manual_client_secret'),
    oauthServerMetadata: jsonb(
      'oauth_server_metadata',
    ).$type<OAuthServerMetadata>(),
    oauthServerMetadataFetchedAt: timestamp('oauth_server_metadata_fetched_at'),
    oauthResourceIndicatorDisabled: boolean('oauth_resource_indicator_disabled')
      .notNull()
      .default(false),
    enabled: boolean('enabled').notNull().default(true),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [unique('custom_mcp_servers_name_unique').on(table.name)],
);

export const customMcpServersRelations = relations(
  customMcpServers,
  ({ one }) => ({
    createdByUser: one(users, {
      fields: [customMcpServers.createdByUserId],
      references: [users.id],
    }),
  }),
);

/**
 * personalMcpServers
 *
 * Remote MCP servers private to the member who added them ("Only me"),
 * shown under Personal settings. They are a separate table from
 * customMcpServers on purpose: every deployment-scoped query, the N-1
 * release included, keeps seeing only deployment rows, so a code path that
 * has not been taught about ownership fails closed instead of handing one
 * member's credentials to another. Names are unique per owner.
 *
 * A row keeps its id when its visibility changes, so it moves between this
 * table and customMcpServers without breaking its proxy URL
 * (`/api/mcp/custom/<id>`) or its `custom:<id>` connection. The OAuth
 * connection for a personal server is the mcpConnections row whose userId is
 * the owner. Remote transport only: a stdio server would put the owner's env
 * values inside a sandbox.
 */
export const personalMcpServers = pgTable(
  'personal_mcp_servers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    url: text('url').notNull(),
    authType: text('auth_type')
      .notNull()
      .default('none')
      .$type<CustomMcpServerAuthType>(),
    headers: jsonb('headers').$type<Record<string, string>>(),
    disabledTools: text('disabled_tools').array(),
    manualClientId: text('manual_client_id'),
    manualClientSecret: encryptedText('manual_client_secret'),
    oauthServerMetadata: jsonb(
      'oauth_server_metadata',
    ).$type<OAuthServerMetadata>(),
    oauthServerMetadataFetchedAt: timestamp('oauth_server_metadata_fetched_at'),
    oauthResourceIndicatorDisabled: boolean('oauth_resource_indicator_disabled')
      .notNull()
      .default(false),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('personal_mcp_servers_owner_name_unique').on(
      table.ownerUserId,
      table.name,
    ),
  ],
);

export const personalMcpServersRelations = relations(
  personalMcpServers,
  ({ one }) => ({
    owner: one(users, {
      fields: [personalMcpServers.ownerUserId],
      references: [users.id],
    }),
  }),
);

/**
 * mcpConnections
 */

export const mcpConnections = pgTable(
  'mcp_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    mcpId: text('mcp_id').notNull(),
    connectionRole: text('connection_role')
      .notNull()
      .default('default')
      .$type<McpConnectionRole>(),
    authConfig: jsonb('auth_config').$type<McpConnectionAuthConfig>(),
    enabled: boolean('enabled').notNull().default(true),
    authStatus: text('auth_status').$type<
      'pending' | 'authenticated' | 'error'
    >(),
    accessToken: encryptedText('access_token'),
    refreshToken: encryptedText('refresh_token'),
    tokenExpiresAt: timestamp('token_expires_at'),
    scopes: jsonb('scopes').$type<string[]>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('mcp_connections_user_id_idx').on(table.userId),
    index('mcp_connections_role_idx').on(table.mcpId, table.connectionRole),
    unique('mcp_connections_user_mcp_id_unique')
      .on(table.userId, table.mcpId, table.connectionRole)
      .nullsNotDistinct(),
  ],
);

export const mcpConnectionsRelations = relations(mcpConnections, ({ one }) => ({
  user: one(users, {
    fields: [mcpConnections.userId],
    references: [users.id],
  }),
}));

/**
 * oauthState
 */

export const oauthState = pgTable(
  'oauth_state',
  {
    id: text('id').primaryKey(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => mcpConnections.id, {
        onDelete: 'cascade',
      }),
    codeVerifier: encryptedText('code_verifier').notNull(),
    replayToken: text('replay_token'),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('oauth_state_connection_id_idx').on(table.connectionId),
    index('oauth_state_replay_token_idx').on(table.replayToken),
    index('oauth_state_expires_at_idx').on(table.expiresAt),
  ],
);

export const oauthStateRelations = relations(oauthState, ({ one }) => ({
  connection: one(mcpConnections, {
    fields: [oauthState.connectionId],
    references: [mcpConnections.id],
  }),
}));

export const mcpOauthReplays = pgTable(
  'mcp_oauth_replays',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    token: text('token').notNull().unique(),
    connectionId: uuid('connection_id').references(() => mcpConnections.id, {
      onDelete: 'cascade',
    }),
    userId: text('user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    mcpId: text('mcp_id').notNull(),
    connectionRole: text('connection_role')
      .notNull()
      .default('default')
      .$type<McpConnectionRole>(),
    sessionId: text('session_id'),
    payload: jsonb('payload'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    redirectTo: text('redirect_to'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('mcp_oauth_replays_connection_id_idx').on(table.connectionId),
    index('mcp_oauth_replays_user_id_idx').on(table.userId),
    index('mcp_oauth_replays_expires_at_idx').on(table.expiresAt),
  ],
);

export const mcpOauthReplaysRelations = relations(
  mcpOauthReplays,
  ({ one }) => ({
    connection: one(mcpConnections, {
      fields: [mcpOauthReplays.connectionId],
      references: [mcpConnections.id],
    }),
    user: one(users, {
      fields: [mcpOauthReplays.userId],
      references: [users.id],
    }),
  }),
);

/**
 * brainMemoryEvents
 *
 * Transactional outbox for task-memory ingestion. A row is inserted in the
 * same transaction that marks a run Completed (finish-run.ts), then drained
 * asynchronously by the bullmq worker; ingestion upserts by runId so replays
 * are idempotent. Never fire-and-forget: the unique(runId) row is the durable
 * record that a completed task still owes the brain a memory.
 */
export const brainMemoryEvents = pgTable(
  'brain_memory_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: integer('run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<'pending' | 'processing' | 'done' | 'skipped' | 'failed'>(),
    /**
     * Narrative the agent wrote about its own work (decisions, rationale,
     * reusable facts). The agent authors it; the server still places it: the
     * drainer remains the only writer to the brain, so the slug, redaction,
     * and provenance stay server-controlled and an agent cannot reach any
     * other page.
     */
    agentSummary: text('agent_summary'),
    /**
     * Bumped whenever saveBrainAgentSummary updates the row's content. The
     * drainer fences its completion on the revision it claimed, so a summary
     * that lands while a page write is in flight forces a re-ingest of the
     * newer content instead of being stranded behind an already-written older
     * snapshot.
     */
    revision: integer('revision').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    processedAt: timestamp('processed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('brain_memory_events_run_unique').on(table.runId),
    index('brain_memory_events_status_created_idx').on(
      table.status,
      table.createdAt,
    ),
  ],
);

/**
 * fast_agent_memory_events
 *
 * Transactional outbox for Fast conversation memories, the conversational
 * sibling of brain_memory_events. One row per conversation accumulates the
 * facts Fast was asked to remember; the ingestion drainer is the only writer
 * to the Brain, so the slug, redaction, and provenance stay server-controlled
 * and Fast never holds a Brain write credential. A separate table (rather
 * than a nullable run_id on brain_memory_events) keeps the N-1 release's
 * drainer, which claims rows without filtering, from ever seeing runless rows.
 */
export const fastAgentMemoryEvents = pgTable(
  'fast_agent_memory_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => fastAgentConversations.id, { onDelete: 'cascade' }),
    /** Accumulated `- fact` markdown lines, newest appended last. */
    memory: text('memory').notNull(),
    /**
     * Bumped on every appended fact. The drainer fences its completion on the
     * revision it claimed, so a save that lands while a page write is in
     * flight forces a re-ingest of the newer content instead of being
     * stranded behind an already-written older snapshot.
     */
    revision: integer('revision').notNull().default(0),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<'pending' | 'processing' | 'done' | 'skipped' | 'failed'>(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    processedAt: timestamp('processed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('fast_agent_memory_events_conversation_unique').on(
      table.conversationId,
    ),
    index('fast_agent_memory_events_status_created_idx').on(
      table.status,
      table.createdAt,
    ),
  ],
);

/**
 * Durable exact-page retirement requests for direct Roomote memories. Rows are
 * retained after success as tombstones so an ingestion write that races a
 * deletion can re-arm the same slug without widening deletion to a namespace.
 */
export const brainPageRetirements = pgTable(
  'brain_page_retirements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<'pending' | 'processing' | 'done' | 'skipped' | 'failed'>(),
    revision: integer('revision').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    processedAt: timestamp('processed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    unique('brain_page_retirements_slug_unique').on(table.slug),
    index('brain_page_retirements_status_created_idx').on(
      table.status,
      table.createdAt,
    ),
  ],
);

/**
 * brainSyncState
 *
 * Durable per-collector sync state for Brain memory sources. `watermark`
 * drives the steady-state incremental sync; `backfillCursor` and
 * `backfillCompletedAt` drive the one-time deep historical backfill, which
 * pages older history across ticks and must survive process restarts (an
 * in-process cursor would re-page old history after every deploy).
 */
export const brainSyncState = pgTable('brain_sync_state', {
  id: uuid('id').primaryKey().defaultRandom(),
  collectorId: text('collector_id').notNull().unique(),
  watermark: timestamp('watermark'),
  backfillCursor: text('backfill_cursor'),
  backfillCompletedAt: timestamp('backfill_completed_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

/**
 * Durable inventory of upstream objects written by Brain collectors. A
 * completed source sweep can compare its observation timestamp with this
 * inventory and tombstone objects that disappeared because access was
 * revoked upstream.
 */
export const brainCollectorItems = pgTable(
  'brain_collector_items',
  {
    collectorId: text('collector_id').notNull(),
    itemId: text('item_id').notNull(),
    slug: text('slug').notNull(),
    lastSeenAt: timestamp('last_seen_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.collectorId, table.itemId],
      name: 'brain_collector_items_collector_item_pk',
    }),
    index('brain_collector_items_collector_seen_idx').on(
      table.collectorId,
      table.lastSeenAt,
    ),
  ],
);

export const brainMemoryEventsRelations = relations(
  brainMemoryEvents,
  ({ one }) => ({
    run: one(taskRuns, {
      fields: [brainMemoryEvents.runId],
      references: [taskRuns.id],
    }),
  }),
);

/**
 * N-1 ROLLBACK: legacy Session-secret and Session-egress tables.
 *
 * Release 1.9.2 still selects from and inserts into these seven tables. The
 * rename to `service_credentials` / `credential_egress_*` (migration 0093)
 * dropped them, which broke the upgrade-compatibility guarantee; migration
 * 0094 recreates them, empty, with their 1.9.2 shapes so a rollback keeps
 * working. No current code reads or writes them. Drop them (and delete these
 * definitions) in the release after 1.9.3 ships.
 */
export const legacySessionSecrets = pgTable(
  'session_secrets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    origin: text('origin').notNull(),
    // Any lowercase RFC 7230 token; validated by the shared credential header
    // schema at prepare time, never constrained here.
    headerName: text('header_name').notNull(),
    headerPrefix: text('header_prefix')
      .notNull()
      .$type<'' | 'Bearer ' | 'Basic ' | 'Token '>(),
    // Method policy enforced by the egress gateway authorize path. Additive
    // with a read-only default so grants approved before it existed stay
    // GET/HEAD-only; N-1 code ignores the column.
    allowedMethods: text('allowed_methods')
      .array()
      .notNull()
      .default(sql`'{GET,HEAD}'::text[]`)
      .$type<CredentialEgressMethod[]>(),
    value: encryptedText('value'),
    expiresAt: timestamp('expires_at').notNull(),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('session_secrets_session_owner_idx').on(
      table.sessionId,
      table.ownerUserId,
    ),
  ],
);

export const legacySessionSecretApprovals = pgTable(
  'session_secret_approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    origin: text('origin').notNull(),
    // Any lowercase RFC 7230 token; validated by the shared credential header
    // schema at prepare time, never constrained here.
    headerName: text('header_name').notNull(),
    headerPrefix: text('header_prefix')
      .notNull()
      .$type<'' | 'Bearer ' | 'Basic ' | 'Token '>(),
    allowedMethods: text('allowed_methods')
      .array()
      .notNull()
      .default(sql`'{GET,HEAD}'::text[]`)
      .$type<CredentialEgressMethod[]>(),
    expiresAt: timestamp('expires_at').notNull(),
    consumedAt: timestamp('consumed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('session_secret_approvals_session_owner_idx').on(
      table.sessionId,
      table.ownerUserId,
    ),
  ],
);

export const legacySessionSecretAudit = pgTable('session_secret_audit', {
  id: uuid('id').primaryKey().defaultRandom(),
  actorUserId: text('actor_user_id'),
  secretRef: uuid('secret_ref'),
  method: text('method').$type<'GET' | 'HEAD'>(),
  destination: text('destination'),
  outcome: text('outcome')
    .notNull()
    .$type<'started' | 'succeeded' | 'denied' | 'failed'>(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const legacySessionEgressWorkloads = pgTable(
  'session_egress_workloads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    taskRunId: integer('task_run_id')
      .notNull()
      .references(() => taskRuns.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    connectorIdentity: text('connector_identity').notNull(),
    // Bumped on re-registration (resume, actor change, connector rotation).
    // Substitutes are bound to the generation they were minted in.
    generation: integer('generation').notNull().default(1),
    status: text('status')
      .notNull()
      .default('active')
      .$type<'active' | 'terminated'>(),
    // Controller-renewed lease; never extended on a sandbox's say-so.
    expiresAt: timestamp('expires_at').notNull(),
    terminatedAt: timestamp('terminated_at'),
    terminationReason: text('termination_reason'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_egress_workloads_active_run_unique')
      .on(table.taskRunId)
      .where(sql`${table.status} = 'active'`),
    uniqueIndex('session_egress_workloads_active_connector_unique')
      .on(table.connectorIdentity)
      .where(sql`${table.status} = 'active'`),
    index('session_egress_workloads_session_idx').on(table.sessionId),
    check(
      'session_egress_workloads_status_check',
      sql`${table.status} in ('active', 'terminated')`,
    ),
  ],
);

export const legacySessionEgressSubstitutes = pgTable(
  'session_egress_substitutes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workloadId: uuid('workload_id')
      .notNull()
      .references(() => legacySessionEgressWorkloads.id, {
        onDelete: 'cascade',
      }),
    secretId: uuid('secret_id')
      .notNull()
      .references(() => legacySessionSecrets.id, { onDelete: 'cascade' }),
    generation: integer('generation').notNull(),
    tokenHash: text('token_hash').notNull(),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('session_egress_substitutes_token_hash_unique').on(
      table.tokenHash,
    ),
    uniqueIndex(
      'session_egress_substitutes_workload_secret_generation_unique',
    ).on(table.workloadId, table.secretId, table.generation),
  ],
);

export const legacySessionEgressAudit = pgTable('session_egress_audit', {
  id: uuid('id').primaryKey().defaultRandom(),
  authorizationId: uuid('authorization_id'),
  workloadId: uuid('workload_id'),
  sessionId: uuid('session_id'),
  actorUserId: text('actor_user_id'),
  secretRef: uuid('secret_ref'),
  phase: text('phase').notNull().$type<CredentialEgressPhase>(),
  method: text('method').$type<CredentialEgressMethod>(),
  destination: text('destination'),
  decision: text('decision').notNull().$type<'allowed' | 'denied'>(),
  reason: text('reason').$type<CredentialEgressDenialReason>(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const legacySessionEgressRevocations = pgTable(
  'session_egress_revocations',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    kind: text('kind').notNull().$type<CredentialEgressRevocationKind>(),
    workloadId: uuid('workload_id'),
    secretRef: uuid('secret_ref'),
    generation: integer('generation'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
);
