import {
  AUTOMATION_DESTINATION_DESCRIPTORS,
  SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST,
  type AutomationDestinationProvider,
  type ChannelAutoStartLaunchMode,
  type ConflictResolverMaxPrAgeDays,
  type ScheduleOnlyBackgroundAutomationFrequency,
  type ScheduleOnlyBackgroundAutomationFrequencyField,
  type ScheduleOnlyBackgroundAutomationId,
} from '@roomote/types';
import type { AutomationDestinationValue } from './AutomationDestinationPicker';

export type ConflictResolverFrequency =
  | 'off'
  | 'on_demand'
  | 'every_hour'
  | 'every_6_hours'
  | 'daily';
export type SuggesterFrequency = 'off' | 'on_demand' | 'daily' | 'weekly';
export type AnnouncerFrequency = 'off' | 'on_demand' | 'daily' | 'weekly';
export type ManagerStatsFrequency = 'off' | 'daily' | 'weekly' | 'monthly';
export type ProviderUsageLimitFrequency = 'off' | 'on_demand' | 'every_hour';
export type SentryTriageFrequency = 'off' | 'on_demand' | 'daily' | 'weekly';
export type DependabotTriageFrequency =
  | 'off'
  | 'on_demand'
  | 'daily'
  | 'weekly';
export type CodeqlTriageFrequency = 'off' | 'on_demand' | 'daily' | 'weekly';
export type ReviewerEnvironmentScope = 'all' | 'specific';
export type ReviewerAuthorReviewMode = 'all' | 'specific' | 'none';

export type ChannelAutoStartFormRow = {
  provider: 'slack' | 'discord';
  // Canonical channel ID persisted for this row, or null for rows the user
  // just added or whose channel field they edited. For Slack rows it is the
  // resolved channel id (authoritative, so saving never has to re-resolve the
  // channel by name, which fails for archived/renamed/private channels); for
  // Discord rows it is the catalog channel id selected in the picker.
  channelId: string | null;
  /** Slack display name / free-text input; unused ('') for Discord rows. */
  slackChannel: string;
  instructions: string;
  launchMode: ChannelAutoStartLaunchMode;
  launchCriteria: string;
};

type ScheduleOnlyAutomationFormFields = Record<
  ScheduleOnlyBackgroundAutomationFrequencyField,
  ScheduleOnlyBackgroundAutomationFrequency
>;

type ScheduleOnlyAutomationFrequencyState = Pick<
  FormState,
  ScheduleOnlyBackgroundAutomationFrequencyField
>;

type DestinationDescriptor =
  (typeof AUTOMATION_DESTINATION_DESCRIPTORS)[number];
type DestinationDraftFields = {
  [K in `${DestinationDescriptor['automationId']}Destination`]: AutomationDestinationValue;
};

const DESTINATION_DRAFT_FIELDS_BY_AUTOMATION_ID = Object.fromEntries(
  AUTOMATION_DESTINATION_DESCRIPTORS.map((descriptor) => [
    descriptor.automationId,
    [`${descriptor.automationId}Destination`],
  ]),
) as Record<
  (typeof AUTOMATION_DESTINATION_DESCRIPTORS)[number]['automationId'],
  Array<keyof FormState>
>;

/** Decode the legacy provider-specific settings once, at form hydration. */
export function buildDestinationDrafts(
  settings: Record<
    | DestinationDescriptor['slackSettingsKey']
    | DestinationDescriptor['discordSettingsKey']
    | DestinationDescriptor['emailSettingsKey'],
    string | null
  > &
    Partial<
      Record<`${DestinationDescriptor['slackField']}Name`, string | null>
    > & {
      suggesterTelegramChatId?: string | null;
      suggesterTeamsChannelId?: string | null;
    },
): DestinationDraftFields {
  return Object.fromEntries(
    AUTOMATION_DESTINATION_DESCRIPTORS.map((descriptor) => {
      const email = settings[descriptor.emailSettingsKey];
      const discord = settings[descriptor.discordSettingsKey];
      const slack =
        settings[`${descriptor.slackField}Name`] ??
        settings[descriptor.slackSettingsKey];
      const provider = email
        ? 'email'
        : descriptor.automationId === 'suggester' &&
            settings.suggesterTelegramChatId
          ? 'telegram'
          : descriptor.automationId === 'suggester' &&
              settings.suggesterTeamsChannelId
            ? 'teams'
            : discord
              ? 'discord'
              : slack
                ? 'slack'
                : 'none';
      return [
        `${descriptor.automationId}Destination`,
        {
          provider,
          mode: provider === 'email' ? 'direct_message' : 'channel',
          channelId:
            provider === 'email'
              ? email
              : provider === 'discord'
                ? discord
                : provider === 'slack'
                  ? slack
                  : '',
        },
      ];
    }),
  ) as DestinationDraftFields;
}

export type FormState = {
  ciFailureTriageAdditionalRules?: string;
  suggesterAdditionalRules?: string;
  announcerAdditionalRules?: string;
  securityAuditorAdditionalRules?: string;
  codeQualityAuditorAdditionalRules?: string;
  mergeAnnouncerAdditionalRules?: string;
  callRoomoteViaEmojiEnabled: boolean;
  callRoomoteViaEmojiName: string;
  callRoomoteViaEmojiInstructions: string;
  reviewerEnabled: boolean;
  reviewerEnvironmentScope: ReviewerEnvironmentScope;
  reviewerEnvironmentIds: string[];
  reviewerAuthorReviewMode: ReviewerAuthorReviewMode;
  reviewerCollaborators: string[];
  reviewerExcludedAuthors: string;
  reviewerReviewAllPullRequestAuthors: boolean;
  reviewerReviewOnCommit: boolean;
  reviewerReviewDraftPrs: boolean;
  reviewerPublishGithubCheck: boolean;
  reviewerInstructions: string;
  reviewerRelayReviewResultsToTask: boolean;
  reviewerRelayUserIds: string[];
  conflictResolverFrequency: ConflictResolverFrequency;
  conflictResolverMaxPrAgeDays: ConflictResolverMaxPrAgeDays;
  conflictResolverLabel: string;
  conflictResolverInstructions: string;
  issueFixerInstructions: string;
  /** Merged, provider-tagged auto-respond rows (Slack and Discord). */
  channelAutoStartChannels: ChannelAutoStartFormRow[];
  channelAutoStartEnabled: boolean;
  managerSlackChannel: string;
  managerDiscordChannel: string;
  defaultDestinationProvider: 'none' | AutomationDestinationProvider;
  defaultDestinationMode: 'channel' | 'direct_message';
  defaultDestinationChannelId: string;
  managerStatsFrequency: ManagerStatsFrequency;
  providerUsageLimitFrequency: ProviderUsageLimitFrequency;
  providerUsageLimitThreshold: number;
  sentryTriageFrequency: SentryTriageFrequency;
  sentryTriageProjectSlugs: string;
  dependabotTriageFrequency: DependabotTriageFrequency;
  codeqlTriageFrequency: CodeqlTriageFrequency;
  suggesterFrequency: SuggesterFrequency;
  suggesterInstructions: string;
  announcerFrequency: AnnouncerFrequency;
  announcerInstructions: string;
  platformIssueAlertsEnabled: boolean;
  releaseAnnouncementsEnabled?: boolean;
  releaseAnnouncementsTargetProvider: 'none' | AutomationDestinationProvider;
  releaseAnnouncementsTargetMode: 'channel' | 'direct_message';
  releaseAnnouncementsTargetChannelId: string;
  mergeAnnouncerTargetProvider: 'none' | AutomationDestinationProvider;
  mergeAnnouncerTargetMode: 'channel' | 'direct_message';
  mergeAnnouncerTargetChannelId: string;
} & DestinationDraftFields &
  ScheduleOnlyAutomationFormFields;

export type AutomationId =
  | 'callRoomoteViaEmoji'
  | 'channelAutoStart'
  | 'managerChannel'
  | 'managerStats'
  | 'providerUsageLimit'
  | 'sentryTriage'
  | 'dependabotTriage'
  | 'codeqlTriage'
  | ScheduleOnlyBackgroundAutomationId
  | 'reviewer'
  | 'conflictResolver'
  | 'suggester'
  | 'announcer'
  | 'platformIssueAlerts'
  | 'releaseAnnouncements';

const REVIEWER_FIELDS: Array<keyof FormState> = [
  'reviewerEnabled',
  'reviewerEnvironmentScope',
  'reviewerEnvironmentIds',
  'reviewerAuthorReviewMode',
  'reviewerCollaborators',
  'reviewerExcludedAuthors',
  'reviewerReviewAllPullRequestAuthors',
  'reviewerReviewOnCommit',
  'reviewerReviewDraftPrs',
  'reviewerPublishGithubCheck',
  'reviewerInstructions',
  'reviewerRelayReviewResultsToTask',
  'reviewerRelayUserIds',
];

const CALL_ROOMOTE_VIA_EMOJI_FIELDS: Array<keyof FormState> = [
  'callRoomoteViaEmojiEnabled',
  'callRoomoteViaEmojiName',
  'callRoomoteViaEmojiInstructions',
];

const CONFLICT_RESOLVER_FIELDS: Array<keyof FormState> = [
  'conflictResolverFrequency',
  'conflictResolverMaxPrAgeDays',
  'conflictResolverLabel',
  'conflictResolverInstructions',
];

const CHANNEL_AUTO_START_FIELDS: Array<keyof FormState> = [
  'channelAutoStartEnabled',
  'channelAutoStartChannels',
];

const MANAGER_CHANNEL_FIELDS: Array<keyof FormState> = [
  'managerSlackChannel',
  'managerDiscordChannel',
  'defaultDestinationProvider',
  'defaultDestinationMode',
  'defaultDestinationChannelId',
];

const MANAGER_STATS_FIELDS: Array<keyof FormState> = [
  'managerStatsFrequency',
  ...DESTINATION_DRAFT_FIELDS_BY_AUTOMATION_ID.managerStats,
];

const PROVIDER_USAGE_LIMIT_FIELDS: Array<keyof FormState> = [
  'providerUsageLimitFrequency',
  'providerUsageLimitThreshold',
  ...DESTINATION_DRAFT_FIELDS_BY_AUTOMATION_ID.providerUsageLimit,
];

const SENTRY_TRIAGE_FIELDS: Array<keyof FormState> = [
  'sentryTriageFrequency',
  ...DESTINATION_DRAFT_FIELDS_BY_AUTOMATION_ID.sentryTriage,
  'sentryTriageProjectSlugs',
];

const DEPENDABOT_TRIAGE_FIELDS: Array<keyof FormState> = [
  'dependabotTriageFrequency',
  ...DESTINATION_DRAFT_FIELDS_BY_AUTOMATION_ID.dependabotTriage,
];

const CODEQL_TRIAGE_FIELDS: Array<keyof FormState> = [
  'codeqlTriageFrequency',
  ...DESTINATION_DRAFT_FIELDS_BY_AUTOMATION_ID.codeqlTriage,
];

const SUGGESTER_FIELDS: Array<keyof FormState> = [
  'suggesterFrequency',
  ...DESTINATION_DRAFT_FIELDS_BY_AUTOMATION_ID.suggester,
  'suggesterInstructions',
  'suggesterAdditionalRules',
];

const ANNOUNCER_FIELDS: Array<keyof FormState> = [
  'announcerFrequency',
  ...DESTINATION_DRAFT_FIELDS_BY_AUTOMATION_ID.announcer,
  'announcerInstructions',
  'announcerAdditionalRules',
];

const PLATFORM_ISSUE_ALERT_FIELDS: Array<keyof FormState> = [
  'platformIssueAlertsEnabled',
  ...DESTINATION_DRAFT_FIELDS_BY_AUTOMATION_ID.platformIssueAlerts,
];

const RELEASE_ANNOUNCEMENT_FIELDS: Array<keyof FormState> = [
  'releaseAnnouncementsEnabled',
  'releaseAnnouncementsTargetProvider',
  'releaseAnnouncementsTargetMode',
  'releaseAnnouncementsTargetChannelId',
];

const SCHEDULE_ONLY_AUTOMATION_FIELDS = Object.fromEntries(
  SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST.map((automation) => [
    automation.id,
    [
      automation.frequencyField,
      ...(automation.id === 'ciFailureTriage'
        ? (['ciFailureTriageAdditionalRules'] as const)
        : []),
      ...(automation.id === 'securityAuditor'
        ? (['securityAuditorAdditionalRules'] as const)
        : []),
      ...(automation.id === 'codeQualityAuditor'
        ? (['codeQualityAuditorAdditionalRules'] as const)
        : []),
      ...(DESTINATION_DRAFT_FIELDS_BY_AUTOMATION_ID[
        automation.id as keyof typeof DESTINATION_DRAFT_FIELDS_BY_AUTOMATION_ID
      ] ?? []),
      ...(automation.id === 'issueFixer'
        ? (['issueFixerInstructions'] as const)
        : []),
      ...(automation.id === 'mergeAnnouncer'
        ? ([
            'mergeAnnouncerTargetProvider',
            'mergeAnnouncerTargetMode',
            'mergeAnnouncerTargetChannelId',
            'mergeAnnouncerAdditionalRules',
          ] as const)
        : []),
    ],
  ]),
) as Record<ScheduleOnlyBackgroundAutomationId, Array<keyof FormState>>;

const AUTOMATION_FIELDS: Record<AutomationId, Array<keyof FormState>> = {
  callRoomoteViaEmoji: CALL_ROOMOTE_VIA_EMOJI_FIELDS,
  channelAutoStart: CHANNEL_AUTO_START_FIELDS,
  managerChannel: MANAGER_CHANNEL_FIELDS,
  managerStats: MANAGER_STATS_FIELDS,
  providerUsageLimit: PROVIDER_USAGE_LIMIT_FIELDS,
  sentryTriage: SENTRY_TRIAGE_FIELDS,
  dependabotTriage: DEPENDABOT_TRIAGE_FIELDS,
  codeqlTriage: CODEQL_TRIAGE_FIELDS,
  ...SCHEDULE_ONLY_AUTOMATION_FIELDS,
  reviewer: REVIEWER_FIELDS,
  conflictResolver: CONFLICT_RESOLVER_FIELDS,
  suggester: SUGGESTER_FIELDS,
  announcer: ANNOUNCER_FIELDS,
  platformIssueAlerts: PLATFORM_ISSUE_ALERT_FIELDS,
  releaseAnnouncements: RELEASE_ANNOUNCEMENT_FIELDS,
};

export function isAutomationDirty(
  formState: FormState,
  savedState: FormState,
  automationId: AutomationId,
): boolean {
  return AUTOMATION_FIELDS[automationId].some((field) => {
    const current = formState[field];
    const saved = savedState[field];
    if (
      current &&
      saved &&
      typeof current === 'object' &&
      typeof saved === 'object' &&
      'provider' in current &&
      'provider' in saved
    ) {
      return (
        current.provider !== saved.provider ||
        current.mode !== saved.mode ||
        current.channelId !== saved.channelId
      );
    }
    return current !== saved;
  });
}

export function resetAutomationFields(
  formState: FormState,
  savedState: FormState,
  automationId: AutomationId,
): FormState {
  const updated = { ...formState };
  for (const field of AUTOMATION_FIELDS[automationId]) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (updated as any)[field] = savedState[field];
  }
  return updated;
}

export function mergeAutomationFields(
  currentState: FormState,
  nextState: FormState,
  automationId: AutomationId,
): FormState {
  const updated = { ...currentState };
  for (const field of AUTOMATION_FIELDS[automationId]) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (updated as any)[field] = nextState[field];
  }
  return updated;
}

export function buildSaveStateForAutomation(
  formState: FormState,
  savedState: FormState,
  automationId: AutomationId,
): FormState {
  return mergeAutomationFields(savedState, formState, automationId);
}

function buildScheduleOnlyAutomationSaveInput(
  formState: FormState,
): ScheduleOnlyAutomationFrequencyState {
  return Object.fromEntries(
    SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST.map((automation) => [
      automation.frequencyField,
      formState[automation.frequencyField],
    ]),
  ) as ScheduleOnlyAutomationFrequencyState;
}

function buildDestinationChannelSaveInput(formState: FormState) {
  return Object.fromEntries(
    AUTOMATION_DESTINATION_DESCRIPTORS.flatMap((descriptor) => {
      const destination = formState[`${descriptor.automationId}Destination`];
      const channelId = destination.channelId.trim() || null;
      return [
        [
          descriptor.slackField,
          destination.provider === 'slack' ? channelId : null,
        ],
        [
          descriptor.discordField,
          destination.provider === 'discord' ? channelId : null,
        ],
        [
          descriptor.emailField,
          destination.provider === 'email' ? channelId : null,
        ],
      ];
    }),
  ) as Record<
    | (typeof AUTOMATION_DESTINATION_DESCRIPTORS)[number]['slackField']
    | (typeof AUTOMATION_DESTINATION_DESCRIPTORS)[number]['discordField']
    | (typeof AUTOMATION_DESTINATION_DESCRIPTORS)[number]['emailField'],
    string | null
  >;
}

export function buildAutomationSettingsSaveInput(
  formState: FormState,
  savedState: FormState,
  automationId: AutomationId,
) {
  const stateToSave = buildSaveStateForAutomation(
    formState,
    savedState,
    automationId,
  );

  return {
    savingAutomation: automationId,
    ciFailureTriageAdditionalRules:
      stateToSave.ciFailureTriageAdditionalRules ?? '',
    suggesterAdditionalRules: stateToSave.suggesterAdditionalRules ?? '',
    announcerAdditionalRules: stateToSave.announcerAdditionalRules ?? '',
    securityAuditorAdditionalRules:
      stateToSave.securityAuditorAdditionalRules ?? '',
    codeQualityAuditorAdditionalRules:
      stateToSave.codeQualityAuditorAdditionalRules ?? '',
    mergeAnnouncerAdditionalRules:
      stateToSave.mergeAnnouncerAdditionalRules ?? '',
    callRoomoteViaEmojiEnabled: stateToSave.callRoomoteViaEmojiEnabled,
    callRoomoteViaEmojiName: stateToSave.callRoomoteViaEmojiName.trim() || null,
    callRoomoteViaEmojiInstructions:
      stateToSave.callRoomoteViaEmojiInstructions.trim() || null,
    reviewerEnabled: stateToSave.reviewerEnabled,
    reviewerEnvironmentScope: 'all' as const,
    reviewerEnvironmentIds: [],
    reviewerAuthorReviewMode: stateToSave.reviewerAuthorReviewMode,
    reviewerCollaborators: stateToSave.reviewerCollaborators,
    reviewerExcludedAuthors: stateToSave.reviewerExcludedAuthors.trim() || null,
    reviewerReviewAllPullRequestAuthors:
      stateToSave.reviewerReviewAllPullRequestAuthors,
    reviewerReviewOnCommit: stateToSave.reviewerReviewOnCommit,
    reviewerReviewDraftPrs: stateToSave.reviewerReviewDraftPrs,
    reviewerPublishGithubCheck: stateToSave.reviewerPublishGithubCheck,
    reviewerInstructions: stateToSave.reviewerInstructions.trim() || null,
    reviewerRelayReviewResultsToTask:
      stateToSave.reviewerRelayReviewResultsToTask,
    reviewerRelayUserIds: stateToSave.reviewerRelayUserIds,
    conflictResolverFrequency: stateToSave.conflictResolverFrequency,
    conflictResolverMaxPrAgeDays: stateToSave.conflictResolverMaxPrAgeDays,
    conflictResolverLabel: stateToSave.conflictResolverLabel,
    conflictResolverInstructions:
      stateToSave.conflictResolverInstructions.trim() || null,
    channelAutoStartSlackChannels: stateToSave.channelAutoStartChannels
      .filter((row) => row.provider === 'slack')
      .map((row) => ({
        channelId: row.channelId,
        slackChannel: row.slackChannel.trim() || null,
        instructions: row.instructions.trim() || null,
        launchMode: row.launchMode,
        launchCriteria: row.launchCriteria.trim() || null,
      })),
    channelAutoStartEnabled: stateToSave.channelAutoStartEnabled,
    // Always sent (even empty) — only legacy clients omit it, which the API
    // treats as "preserve the persisted Discord rows".
    channelAutoStartDiscordChannels: stateToSave.channelAutoStartChannels
      .filter((row) => row.provider === 'discord')
      .map((row) => ({
        channelId: row.channelId,
        instructions: row.instructions.trim() || null,
        launchMode: row.launchMode,
        launchCriteria: row.launchCriteria.trim() || null,
      })),
    managerSlackChannel: stateToSave.managerSlackChannel.trim() || null,
    managerDiscordChannel: stateToSave.managerDiscordChannel.trim() || null,
    defaultDestinationProvider:
      stateToSave.defaultDestinationProvider === 'none'
        ? null
        : stateToSave.defaultDestinationProvider,
    defaultDestinationMode: stateToSave.defaultDestinationMode,
    defaultDestinationChannelId:
      stateToSave.defaultDestinationChannelId.trim() || null,
    managerStatsFrequency: stateToSave.managerStatsFrequency,
    providerUsageLimitFrequency: stateToSave.providerUsageLimitFrequency,
    providerUsageLimitThreshold: stateToSave.providerUsageLimitThreshold,
    sentryTriageFrequency: stateToSave.sentryTriageFrequency,
    sentryTriageProjectSlugs:
      stateToSave.sentryTriageProjectSlugs.trim() || null,
    dependabotTriageFrequency: stateToSave.dependabotTriageFrequency,
    codeqlTriageFrequency: stateToSave.codeqlTriageFrequency,
    ...buildScheduleOnlyAutomationSaveInput(stateToSave),
    issueFixerInstructions: stateToSave.issueFixerInstructions.trim() || null,
    mergeAnnouncerTargetProvider:
      stateToSave.mergeAnnouncerTargetProvider === 'none'
        ? null
        : stateToSave.mergeAnnouncerTargetProvider,
    mergeAnnouncerTargetMode: stateToSave.mergeAnnouncerTargetMode,
    mergeAnnouncerTargetChannelId:
      stateToSave.mergeAnnouncerTargetChannelId.trim() || null,
    suggesterFrequency: stateToSave.suggesterFrequency,
    suggesterInstructions: stateToSave.suggesterInstructions.trim() || null,
    suggesterUseTelegram:
      stateToSave.suggesterDestination.provider === 'telegram',
    suggesterUseTeams: stateToSave.suggesterDestination.provider === 'teams',
    announcerFrequency: stateToSave.announcerFrequency,
    announcerInstructions: stateToSave.announcerInstructions.trim() || null,
    platformIssueAlertsEnabled: stateToSave.platformIssueAlertsEnabled,
    releaseAnnouncementsEnabled:
      stateToSave.releaseAnnouncementsEnabled ?? true,
    releaseAnnouncementsTargetProvider:
      stateToSave.releaseAnnouncementsTargetProvider === 'none'
        ? null
        : stateToSave.releaseAnnouncementsTargetProvider,
    releaseAnnouncementsTargetMode: stateToSave.releaseAnnouncementsTargetMode,
    releaseAnnouncementsTargetChannelId:
      stateToSave.releaseAnnouncementsTargetChannelId.trim() || null,
    ...buildDestinationChannelSaveInput(stateToSave),
  };
}

export function mergeServerStatePreservingDirtySections(
  currentFormState: FormState,
  currentSavedState: FormState,
  incomingState: FormState,
): {
  formState: FormState;
  savedState: FormState;
} {
  let nextFormState = { ...incomingState };
  let nextSavedState = { ...incomingState };

  for (const automationId of Object.keys(AUTOMATION_FIELDS) as AutomationId[]) {
    if (isAutomationDirty(currentFormState, currentSavedState, automationId)) {
      nextFormState = mergeAutomationFields(
        nextFormState,
        currentFormState,
        automationId,
      );
      nextSavedState = mergeAutomationFields(
        nextSavedState,
        currentSavedState,
        automationId,
      );
    }
  }

  return {
    formState: nextFormState,
    savedState: nextSavedState,
  };
}
