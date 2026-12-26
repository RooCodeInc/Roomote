'use client';

import Link from 'next/link';
import type { ComponentType } from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AUTOMATION_DESTINATION_DESCRIPTORS,
  type AutomationDestinationProvider,
  type AutomationDestinationEmailField,
  type AutomationTarget,
  type BackgroundAutomationKey,
  type CommunicationProvider,
  communicationProviders,
  CONFLICT_RESOLUTION_MAX_PR_AGE_DAYS_OPTIONS,
  DEFAULT_CHANNEL_AUTO_START_LAUNCH_MODE,
  DEFAULT_PROVIDER_USAGE_LIMIT_THRESHOLD,
  DEFAULT_CONFLICT_RESOLUTION_MAX_PR_AGE_DAYS,
  getCommunicationProviderDisplayName,
  getSourceControlProviderLabel,
  getTriggerableBackgroundAutomationDescriptorByKey,
  isBuiltInWebhookAutomationKey,
  sourceControlProviders,
  type ChannelAutoStartLaunchMode,
  type ConflictResolverMaxPrAgeDays,
  PRODUCT_NAME,
  SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST,
  type ScheduleOnlyBackgroundAutomationFrequency,
  type ScheduleOnlyBackgroundAutomationFrequencyField,
  type ScheduleOnlyBackgroundAutomationId,
  type SourceControlProvider,
  type TaskState,
  type TaskTrigger,
  type TriggerableBackgroundAutomationKey,
} from '@roomote/types';
import { GitMergeIcon } from '@primer/octicons-react';

import { useConnectSlack } from '@/hooks/slack';
import { formatDistanceToNowCompact } from '@/lib/formatters';
import { SETTINGS_PATHS } from '@/lib/settings';
import { cn } from '@/lib/utils';
import { useTRPC } from '@/trpc/client';

import {
  type AutomationId,
  type AnnouncerFrequency,
  buildAutomationSettingsSaveInput,
  type ChannelAutoStartFormRow,
  type ConflictResolverFrequency,
  type DependabotTriageFrequency,
  type CodeqlTriageFrequency,
  type FormState,
  isAutomationDirty,
  type ManagerStatsFrequency,
  type ProviderUsageLimitFrequency,
  mergeAutomationFields,
  mergeServerStatePreservingDirtySections,
  resetAutomationFields,
  type ReviewerEnvironmentScope,
  type SentryTriageFrequency,
  type SuggesterFrequency,
} from './formState';
import {
  ChannelAutoStartEditor,
  type ChannelAutoStartLaunchModeOption,
  getAvailableAutoRespondChannelTemplates,
} from './ChannelAutoStartEditor';
import {
  ScheduleOnlyAutomationContent,
  SCHEDULE_ONLY_AUTOMATION_UI_DEFINITIONS,
} from './ScheduleOnlyAutomationContent';
import { CustomAutomationsSection } from './CustomAutomationsSection';
import { VulnerabilityWatch } from './VulnerabilityWatch';
import { AutomationListRow, type AutomationListFilter } from './AutomationList';
import {
  AutomationDestinationPicker,
  type AutomationDestinationProvider as PickerDestinationProvider,
  destinationValueFromAutomationTarget,
} from './AutomationDestinationPicker';
import { AutomationDefaultDestinationSetting } from './AutomationDefaultDestinationSetting';
import { AutomationAdditionalRules } from './CiFailureTriageAdditionalRules';
import { SettingSummaryRow } from '@/components/settings';
import {
  buildAutomationDiscordDestinationOptions,
  buildManagerSlackChannelOptions,
  shouldShowManagerSlackChannelWarning,
} from './channelOptions';

import {
  Alert,
  AlertCircle,
  AlertDescription,
  AlertTitle,
  BasicTooltip,
  BellElectric,
  BatteryWarning,
  BrandIcon,
  Button,
  Calendar,
  Card,
  CardHeader,
  ChartColumnIncreasing,
  Check,
  CircleAlert,
  CopyIconButton,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  GitMergeConflict,
  GitPullRequest,
  Info,
  Input,
  Label,
  Lightbulb,
  Play,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Smile,
  MessagesSquare,
  PackageCheck,
  RadioTower,
  RefreshCw,
  Rss,
  Skeleton,
  Slack,
  Slider,
  Spinner,
  Switch,
  Textarea,
  TriangleAlert,
  Users,
  Wrench,
  type LucideIcon,
} from '@/components/system';

type FieldErrors = Partial<
  Record<
    | 'general'
    | 'ciFailureTriageAdditionalRules'
    | 'suggesterAdditionalRules'
    | 'announcerAdditionalRules'
    | 'securityAuditorAdditionalRules'
    | 'codeQualityAuditorAdditionalRules'
    | 'mergeAnnouncerAdditionalRules'
    | 'reviewerEnvironmentIds'
    | 'reviewerCollaborators'
    | 'reviewerExcludedAuthors'
    | 'conflictResolverLabel'
    | 'conflictResolverMaxPrAgeDays'
    | 'conflictResolverInstructions'
    | 'callRoomoteViaEmojiName'
    | 'callRoomoteViaEmojiInstructions'
    | 'channelAutoStartSlackChannels'
    | 'channelAutoStartDiscordChannels'
    | 'channelAutoStartInstructions'
    | 'managerSlackChannel'
    | 'managerDiscordChannel'
    | 'managerStatsSlackChannel'
    | 'providerUsageLimitSlackChannel'
    | 'suggesterSlackChannel'
    | 'announcerSlackChannel'
    | 'platformIssueSlackChannel'
    | 'sentryTriageSlackChannel'
    | 'dependabotTriageSlackChannel'
    | 'codeqlTriageSlackChannel'
    | 'securityAuditorSlackChannel'
    | 'codeQualityAuditorSlackChannel'
    | 'ciFailureTriageSlackChannel'
    | 'managerStatsDiscordChannel'
    | 'providerUsageLimitDiscordChannel'
    | 'sentryTriageDiscordChannel'
    | 'dependabotTriageDiscordChannel'
    | 'codeqlTriageDiscordChannel'
    | 'securityAuditorDiscordChannel'
    | 'codeQualityAuditorDiscordChannel'
    | 'ciFailureTriageDiscordChannel'
    | AutomationDestinationEmailField
    | 'suggesterDiscordChannel'
    | 'announcerDiscordChannel'
    | 'platformIssueDiscordChannel'
    | 'suggesterUseTelegram'
    | 'suggesterUseTeams'
    | 'sentryTriageProjectSlugs'
    | 'suggesterInstructions'
    | 'announcerInstructions'
    | 'reviewerInstructions'
    | 'issueFixerInstructions',
    string
  >
>;

type SlackChannelAccessWarnings = {
  channelAutoStartSlackChannels: string[];
  managerSlackChannel: string | null;
  managerStatsSlackChannel: string | null;
  providerUsageLimitSlackChannel: string | null;
  suggesterSlackChannel: string | null;
  announcerSlackChannel: string | null;
  platformIssueSlackChannel: string | null;
  sentryTriageSlackChannel: string | null;
  dependabotTriageSlackChannel: string | null;
  codeqlTriageSlackChannel: string | null;
  securityAuditorSlackChannel: string | null;
  codeQualityAuditorSlackChannel: string | null;
  ciFailureTriageSlackChannel: string | null;
};

type AutomationSlackDestinationField =
  (typeof AUTOMATION_DESTINATION_DESCRIPTORS)[number]['slackField'];

const SLACK_DESTINATION_FIELD_AUTOMATION_IDS = Object.fromEntries(
  AUTOMATION_DESTINATION_DESCRIPTORS.map((descriptor) => [
    descriptor.slackField,
    descriptor.automationId,
  ]),
) as Record<AutomationSlackDestinationField, AutomationId>;

type AutomationDiscordDestinationField =
  (typeof AUTOMATION_DESTINATION_DESCRIPTORS)[number]['discordField'];
type AutomationEmailDestinationField =
  (typeof AUTOMATION_DESTINATION_DESCRIPTORS)[number]['emailField'];

// The form field holding the same automation's Discord destination; the
// destination picker is one-of, so selecting one provider clears the other.
const SLACK_TO_DISCORD_DESTINATION_FIELDS = Object.fromEntries(
  AUTOMATION_DESTINATION_DESCRIPTORS.map((descriptor) => [
    descriptor.slackField,
    descriptor.discordField,
  ]),
) as Record<AutomationSlackDestinationField, AutomationDiscordDestinationField>;
const SLACK_TO_EMAIL_DESTINATION_FIELDS = Object.fromEntries(
  AUTOMATION_DESTINATION_DESCRIPTORS.map((descriptor) => [
    descriptor.slackField,
    descriptor.emailField,
  ]),
) as Record<AutomationSlackDestinationField, AutomationEmailDestinationField>;

type AutomationDefinition = {
  id: AutomationId;
  label: string;
  description: string;
  icon: ComponentType<{ className?: string }>;
  category: AutomationCategory;
  searchTerms?: string[];
  /** Compact label for the chat surfaces the automation can report to. */
  commsBadge?: string;
  /** Compact label for the source-control providers the automation supports. */
  scmBadge?: string;
};

type AutomationCategory = 'source-code' | 'communication' | 'operations';

/**
 * A launched-task entry in an automation's run history
 * (tasks.initiator_automation = key).
 */
type AutomationRunSummary = {
  taskId: string;
  title: string | null;
  trigger: TaskTrigger;
  state: TaskState;
  createdAt: Date | string;
};

/**
 * lastRunAt/lastError status from the automations row, shown for automations
 * that post directly to Slack instead of launching tasks.
 */
type AutomationStatusSummary = {
  enabled: boolean;
  lastRunAt: Date | string | null;
  lastSucceededAt: Date | string | null;
  lastFailedAt: Date | string | null;
  lastError: string | null;
};

const EMPTY_SLACK_CHANNEL_ACCESS_WARNINGS: SlackChannelAccessWarnings = {
  channelAutoStartSlackChannels: [],
  managerSlackChannel: null,
  managerStatsSlackChannel: null,
  providerUsageLimitSlackChannel: null,
  suggesterSlackChannel: null,
  announcerSlackChannel: null,
  platformIssueSlackChannel: null,
  sentryTriageSlackChannel: null,
  dependabotTriageSlackChannel: null,
  codeqlTriageSlackChannel: null,
  securityAuditorSlackChannel: null,
  codeQualityAuditorSlackChannel: null,
  ciFailureTriageSlackChannel: null,
};

const CHANNEL_AUTO_START_LAUNCH_MODE_OPTIONS: ChannelAutoStartLaunchModeOption[] =
  [
    {
      value: 'always_start',
      label: 'Always start a task',
      description:
        'Best for bug triage channels where every message should launch investigation.',
      instructionsLabel: 'Task instructions (optional)',
      instructionsHint:
        'These instructions are prepended before the Slack message when the task starts.',
      instructionsPlaceholder:
        'Example: Treat each message as a bug report. Reproduce the issue, identify the likely cause, and propose a fix.',
    },
  ];

const TRIGGERABLE_AUTOMATION_DESCRIPTIONS = {
  conflict_resolver: 'Fix merge conflicts in open PRs.',
  suggester: 'Suggest valuable coding work to do.',
  announcer: 'Post a recurring digest of recently merged PRs.',
  manager_stats: "Summary of Roomote's activity for the selected period.",
  provider_usage_limit:
    'Alert when a configured AI provider approaches its usage limit.',
  sentry_triage: 'Scan Sentry issues and post a prioritized triage report.',
  dependabot_triage:
    'Scan open Dependabot alerts and suggest the safest updates.',
  codeql_triage:
    'Scan open CodeQL/code-scanning alerts and launch focused remediation tasks.',
  security_auditor:
    'Review recently merged PRs for concrete security issues and secure-by-default gaps.',
  code_quality_auditor:
    'Review recently merged PRs for maintainability, design, and readability issues worth follow-up work.',
} as const;

const TRIGGERABLE_AUTOMATION_SCHEDULE_LABELS = {
  off: 'Off',
  on_demand: 'On-demand',
  every_hour: 'Every hour',
  every_15_minutes: 'Every 15 minutes',
  every_6_hours: 'Every 6 hours',
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
} as const;

/**
 * Exception-only capability badges derived from the automation descriptor:
 * a badge appears only when an automation is LIMITED relative to full
 * provider coverage. Full coverage (or no applicable surface at all) shows
 * nothing — the absence of a warning is the signal.
 */
function getAutomationCapabilityBadges(
  automationKey: BackgroundAutomationKey,
): Pick<AutomationDefinition, 'commsBadge' | 'scmBadge' | 'searchTerms'> {
  const descriptor =
    getTriggerableBackgroundAutomationDescriptorByKey(automationKey);

  if (!descriptor) {
    return { searchTerms: [] };
  }

  const comms: readonly CommunicationProvider[] =
    descriptor.supportedCommunicationProviders;
  // Built-in automations post broadcast-style to chat only (Email is a
  // custom-automation destination), so full coverage is measured against
  // the automation-capable chat providers.
  const automationCapableProviderCount = communicationProviders.filter(
    (provider) => provider !== 'agentmail',
  ).length;
  const commsLimited =
    comms.length > 0 && comms.length < automationCapableProviderCount;
  const commsBadge = commsLimited
    ? comms.length === 1 && comms[0] === 'slack'
      ? 'Slack only'
      : `${comms.map(getCommunicationProviderDisplayName).join(' · ')} only`
    : undefined;

  const scm: readonly SourceControlProvider[] =
    descriptor.supportedSourceControlProviders;
  const scmLimited =
    scm.length > 0 && scm.length < sourceControlProviders.length;
  const scmBadge = scmLimited
    ? scm.length === 1 && scm[0] === 'github'
      ? 'GitHub only'
      : `${scm.map(getSourceControlProviderLabel).join(' · ')} only`
    : undefined;

  return {
    searchTerms: [
      ...comms.map(getCommunicationProviderDisplayName),
      ...scm.map(getSourceControlProviderLabel),
    ],
    ...(commsBadge ? { commsBadge } : {}),
    ...(scmBadge ? { scmBadge } : {}),
  };
}

function getAutomationDefinition(
  automationId: AutomationId,
  automationKey: keyof typeof TRIGGERABLE_AUTOMATION_DESCRIPTIONS,
  icon: ComponentType<{ className?: string }>,
): AutomationDefinition {
  const descriptor =
    getTriggerableBackgroundAutomationDescriptorByKey(automationKey);

  if (!descriptor) {
    throw new Error(`Missing automation descriptor for ${automationKey}.`);
  }

  return {
    id: automationId,
    label: descriptor.label,
    description: TRIGGERABLE_AUTOMATION_DESCRIPTIONS[automationKey],
    icon,
    category: automationKey === 'sentry_triage' ? 'operations' : 'source-code',
    ...getAutomationCapabilityBadges(automationKey),
  };
}

function DependabotIcon({ className }: { className?: string }) {
  return (
    <BrandIcon icon="dependabot" name="Dependabot" className={className} />
  );
}

function CodeqlIcon({ className }: { className?: string }) {
  return <BrandIcon icon="github" name="CodeQL" className={className} />;
}

function SentryIcon({ className }: { className?: string }) {
  return <BrandIcon icon="sentry" name="Sentry" className={className} />;
}

function getScheduleOptions<TFrequency extends string>(
  automationKey: TriggerableBackgroundAutomationKey,
) {
  const descriptor =
    getTriggerableBackgroundAutomationDescriptorByKey(automationKey);

  if (!descriptor) {
    throw new Error(`Missing automation descriptor for ${automationKey}.`);
  }

  return descriptor.scheduleModes.map((value) => ({
    value: value as TFrequency,
    label:
      TRIGGERABLE_AUTOMATION_SCHEDULE_LABELS[
        value as keyof typeof TRIGGERABLE_AUTOMATION_SCHEDULE_LABELS
      ],
  }));
}

const CONFLICT_RESOLVER_FREQUENCY_OPTIONS =
  getScheduleOptions<ConflictResolverFrequency>('conflict_resolver');
const CONFLICT_RESOLVER_MAX_PR_AGE_OPTIONS =
  CONFLICT_RESOLUTION_MAX_PR_AGE_DAYS_OPTIONS.map((value) => ({
    value,
    label: value === 1 ? '1 day' : `${value} days`,
  }));
const SUGGESTER_FREQUENCY_OPTIONS =
  getScheduleOptions<SuggesterFrequency>('suggester');
const ANNOUNCER_FREQUENCY_OPTIONS =
  getScheduleOptions<AnnouncerFrequency>('announcer');
const MANAGER_STATS_FREQUENCY_OPTIONS =
  getScheduleOptions<ManagerStatsFrequency>('manager_stats');
const PROVIDER_USAGE_LIMIT_FREQUENCY_OPTIONS =
  getScheduleOptions<ProviderUsageLimitFrequency>('provider_usage_limit');
const SENTRY_TRIAGE_FREQUENCY_OPTIONS =
  getScheduleOptions<SentryTriageFrequency>('sentry_triage');
const SCHEDULE_ONLY_AUTOMATION_FREQUENCY_OPTIONS =
  getScheduleOptions<ScheduleOnlyBackgroundAutomationFrequency>(
    'security_auditor',
  );

const SCHEDULE_ONLY_AUTOMATION_DEFINITIONS = Object.fromEntries(
  SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST.map((automation) => [
    automation.id,
    {
      id: automation.id,
      label: automation.label,
      description:
        SCHEDULE_ONLY_AUTOMATION_UI_DEFINITIONS[automation.id].description,
      icon: SCHEDULE_ONLY_AUTOMATION_UI_DEFINITIONS[automation.id].icon,
      category: 'source-code',
      ...getAutomationCapabilityBadges(automation.automationKey),
    },
  ]),
) as unknown as Record<
  ScheduleOnlyBackgroundAutomationId,
  AutomationDefinition
>;

const SCHEDULE_ONLY_AUTOMATIONS_BY_ID = Object.fromEntries(
  SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST.map((automation) => [
    automation.id,
    automation,
  ]),
) as Record<
  ScheduleOnlyBackgroundAutomationId,
  (typeof SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST)[number]
>;

const AUTOMATION_DEFINITIONS: Record<AutomationId, AutomationDefinition> = {
  callRoomoteViaEmoji: {
    id: 'callRoomoteViaEmoji',
    label: 'Call Roomote via emoji',
    description:
      'Start or continue work in a Slack, Discord, or Teams thread by reacting with an emoji.',
    icon: Smile,
    category: 'communication',
    searchTerms: ['Slack', 'Discord', 'Teams'],
  },
  channelAutoStart: {
    id: 'channelAutoStart',
    label: 'Auto-respond to channels',
    description:
      'Start tasks from selected Slack or Discord channels, each with its own custom instructions.',
    icon: MessagesSquare,
    category: 'communication',
    searchTerms: ['Slack', 'Discord'],
  },
  managerChannel: {
    id: 'managerChannel',
    label: 'Default destination',
    description:
      'Shared Slack or Discord channel for manager-facing Roomote asks, summaries, and alerts.',
    icon: Users,
    category: 'communication',
    searchTerms: ['Slack', 'Discord'],
  },
  managerStats: {
    ...getAutomationDefinition(
      'managerStats',
      'manager_stats',
      ChartColumnIncreasing,
    ),
    category: 'communication',
  },
  providerUsageLimit: {
    ...getAutomationDefinition(
      'providerUsageLimit',
      'provider_usage_limit',
      BatteryWarning,
    ),
    category: 'operations',
  },
  sentryTriage: {
    ...getAutomationDefinition('sentryTriage', 'sentry_triage', SentryIcon),
  },
  dependabotTriage: {
    ...getAutomationDefinition(
      'dependabotTriage',
      'dependabot_triage',
      DependabotIcon,
    ),
  },
  codeqlTriage: {
    ...getAutomationDefinition('codeqlTriage', 'codeql_triage', CodeqlIcon),
  },
  ...SCHEDULE_ONLY_AUTOMATION_DEFINITIONS,
  reviewer: {
    id: 'reviewer',
    label: 'Review Code',
    description: `Review PRs automatically and on-demand.`,
    icon: GitPullRequest,
    category: 'source-code',
    searchTerms: sourceControlProviders.map(getSourceControlProviderLabel),
  },
  conflictResolver: {
    ...getAutomationDefinition(
      'conflictResolver',
      'conflict_resolver',
      GitMergeConflict,
    ),
  },
  suggester: {
    ...getAutomationDefinition('suggester', 'suggester', Lightbulb),
    category: 'communication',
  },
  announcer: {
    ...getAutomationDefinition('announcer', 'announcer', GitMergeIcon),
    category: 'communication',
  },
  platformIssueAlerts: {
    id: 'platformIssueAlerts',
    label: 'Alert on Config Errors',
    description:
      'Alert on Slack or Discord when a task runs into admin-fixable issues.',
    icon: BellElectric,
    category: 'operations',
    searchTerms: ['Slack', 'Discord'],
  },
  releaseAnnouncements: {
    id: 'releaseAnnouncements',
    label: 'Announce Roomote Updates',
    description:
      'Post release highlights after this deployment successfully updates.',
    icon: PackageCheck,
    category: 'operations',
    searchTerms: ['release', 'update', 'Slack', 'Discord'],
  },
};

const AutomationListContext = createContext<{
  summaries: Partial<Record<AutomationId, string>>;
  pendingAutomation: AutomationId | null;
  onToggle: (automationId: AutomationId, enabled: boolean) => void;
}>({
  summaries: {},
  pendingAutomation: null,
  onToggle: () => undefined,
});

const HASH_ALIAS_TO_AUTOMATION_ID: Record<string, AutomationId> = {
  ...Object.fromEntries(
    Object.keys(AUTOMATION_DEFINITIONS).map((automationId) => [
      automationId.toLowerCase(),
      automationId,
    ]),
  ),
  'auto-respond-channels': 'channelAutoStart',
  'call-roomote-via-emoji': 'callRoomoteViaEmoji',
  'emoji-trigger': 'callRoomoteViaEmoji',
  autorespondchannels: 'channelAutoStart',
  'auto-start-tasks': 'channelAutoStart',
  channelautostart: 'channelAutoStart',
  'channel-auto-start': 'channelAutoStart',
  'roomote-managers': 'managerChannel',
  managerchannel: 'managerChannel',
  'manager-channel': 'managerChannel',
  'weekly-manager-stats': 'managerStats',
  managerstats: 'managerStats',
  'provider-usage-limit': 'providerUsageLimit',
  providerusagelimit: 'providerUsageLimit',
  'triage-sentry-issues': 'sentryTriage',
  'sentry-triage': 'sentryTriage',
  sentrytriage: 'sentryTriage',
  'triage-dependabot-alerts': 'dependabotTriage',
  'dependabot-triage': 'dependabotTriage',
  dependabottriage: 'dependabotTriage',
  'triage-codeql-alerts': 'codeqlTriage',
  'codeql-triage': 'codeqlTriage',
  codeqltriage: 'codeqlTriage',
  ...Object.fromEntries(
    SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST.flatMap((automation) =>
      automation.hashAliases.map((hashAlias) => [hashAlias, automation.id]),
    ),
  ),
  'review-code': 'reviewer',
  reviewer: 'reviewer',
  'resolve-pr-conflicts': 'conflictResolver',
  'merge-resolver': 'conflictResolver',
  conflictresolver: 'conflictResolver',
  'suggest-ideas': 'suggester',
  suggester: 'suggester',
  'summarize-merged-prs': 'announcer',
  announcer: 'announcer',
  'alert-on-config-errors': 'platformIssueAlerts',
  'platform-issue-alerts': 'platformIssueAlerts',
  'release-announcements': 'releaseAnnouncements',
};

const AUTOMATION_RUN_KEYS_BY_ID: Partial<
  Record<AutomationId, BackgroundAutomationKey>
> = {
  conflictResolver: 'conflict_resolver',
  suggester: 'suggester',
  announcer: 'announcer',
  managerStats: 'manager_stats',
  providerUsageLimit: 'provider_usage_limit',
  sentryTriage: 'sentry_triage',
  dependabotTriage: 'dependabot_triage',
  codeqlTriage: 'codeql_triage',
  ...Object.fromEntries(
    SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST.map((automation) => [
      automation.id,
      automation.automationKey,
    ]),
  ),
};

type ScheduleOnlyAutomationFrequencyState = Pick<
  FormState,
  ScheduleOnlyBackgroundAutomationFrequencyField
>;

function mapScheduleOnlyAutomationFormState(
  settings: ScheduleOnlyAutomationFrequencyState,
): ScheduleOnlyAutomationFrequencyState {
  return Object.fromEntries(
    SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST.map((automation) => [
      automation.frequencyField,
      settings[automation.frequencyField],
    ]),
  ) as ScheduleOnlyAutomationFrequencyState;
}

function buildScheduleOnlyAutomationEnabledState(
  formState: ScheduleOnlyAutomationFrequencyState | null | undefined,
): Record<ScheduleOnlyBackgroundAutomationId, boolean> {
  return Object.fromEntries(
    SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST.map((automation) => {
      const frequency =
        formState?.[automation.frequencyField] ?? automation.defaultFrequency;
      const descriptor = getTriggerableBackgroundAutomationDescriptorByKey(
        automation.automationKey,
      );
      return [
        automation.id,
        frequency !== 'off' &&
          Boolean(descriptor?.scheduleModes.some((mode) => mode === frequency)),
      ];
    }),
  ) as Record<ScheduleOnlyBackgroundAutomationId, boolean>;
}

function buildScheduleOnlyAutomationDirtyState(params: {
  formState: FormState | null;
  savedState: FormState | null;
}): Record<ScheduleOnlyBackgroundAutomationId, boolean> {
  return Object.fromEntries(
    SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST.map((automation) => [
      automation.id,
      params.formState && params.savedState
        ? isAutomationDirty(params.formState, params.savedState, automation.id)
        : false,
    ]),
  ) as Record<ScheduleOnlyBackgroundAutomationId, boolean>;
}

function asDate(value: Date | string | null | undefined): Date | null {
  if (!value) {
    return null;
  }

  return value instanceof Date ? value : new Date(value);
}

function getAutomationRunStatusClasses(state: TaskState) {
  switch (state) {
    case 'failed':
      return 'border-destructive/30 bg-destructive/10 text-destructive';
    case 'completed':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
    case 'active':
      return 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300';
    case 'canceled':
      return 'border-border bg-muted text-muted-foreground';
  }
}

function mapSettingsToFormState(
  settings: {
    reviewer: {
      enabled: boolean;
      environmentScope: ReviewerEnvironmentScope;
      environmentIds: string[];
      reviewAllPullRequestAuthors: boolean;
      reviewOnCommit: boolean;
      reviewDraftPrs: boolean;
      publishGithubCheck: boolean;
      relayReviewResultsToTask: boolean;
      relayUsers: Array<{
        userId: string;
        name: string;
        email: string | null;
        imageUrl: string | null;
        relayEnabled: boolean;
      }>;
    };
    reviewCodeInstructions: string | null;
    callRoomoteViaEmojiEnabled: boolean;
    callRoomoteViaEmojiName: string | null;
    callRoomoteViaEmojiInstructions: string | null;
    conflictResolverFrequency: ConflictResolverFrequency;
    conflictResolverMaxPrAgeDays: ConflictResolverMaxPrAgeDays;
    conflictResolverLabel: string;
    conflictResolverInstructions: string | null;
    channelAutoStartSlackChannels: Array<{
      channelId: string;
      instructions: string | null;
      launchMode?: ChannelAutoStartLaunchMode | null;
      launchCriteria?: string | null;
    }>;
    channelAutoStartDiscordChannels: Array<{
      channelId: string;
      instructions: string | null;
      launchMode?: ChannelAutoStartLaunchMode | null;
      launchCriteria?: string | null;
    }>;
    channelAutoStartEnabled: boolean;
    channelAutoStartSlackChannelNames?: Record<string, string | null>;
    managerSlackChannelId: string | null;
    managerSlackChannelName?: string | null;
    managerDiscordChannelId: string | null;
    defaultAutomationTarget: AutomationTarget | null;
    managerStatsFrequency: ManagerStatsFrequency;
    managerStatsSlackChannelId: string | null;
    managerStatsSlackChannelName?: string | null;
    managerStatsDiscordChannelId: string | null;
    providerUsageLimitFrequency: ProviderUsageLimitFrequency;
    providerUsageLimitThreshold: number;
    providerUsageLimitSlackChannelId: string | null;
    providerUsageLimitSlackChannelName?: string | null;
    providerUsageLimitDiscordChannelId: string | null;
    sentryTriageFrequency: SentryTriageFrequency;
    sentryTriageSlackChannelId: string | null;
    sentryTriageSlackChannelName?: string | null;
    sentryTriageDiscordChannelId: string | null;
    sentryTriageProjectSlugs: string | null;
    dependabotTriageFrequency: DependabotTriageFrequency;
    dependabotTriageSlackChannelId: string | null;
    dependabotTriageSlackChannelName?: string | null;
    dependabotTriageDiscordChannelId: string | null;
    codeqlTriageFrequency: CodeqlTriageFrequency;
    codeqlTriageSlackChannelId: string | null;
    codeqlTriageSlackChannelName?: string | null;
    codeqlTriageDiscordChannelId: string | null;
    suggesterFrequency: SuggesterFrequency;
    suggesterSlackChannelId: string | null;
    suggesterSlackChannelName?: string | null;
    suggesterDiscordChannelId: string | null;
    suggesterTelegramChatId: string | null;
    suggesterTeamsChannelId: string | null;
    suggesterInstructions: string | null;
    suggesterAdditionalRules?: string;
    announcerFrequency: AnnouncerFrequency;
    announcerSlackChannelId: string | null;
    announcerSlackChannelName?: string | null;
    announcerDiscordChannelId: string | null;
    announcerInstructions: string | null;
    announcerAdditionalRules?: string;
    platformIssueAlertsEnabled: boolean;
    platformIssueSlackChannelId: string | null;
    platformIssueSlackChannelName?: string | null;
    platformIssueDiscordChannelId: string | null;
    releaseAnnouncementsEnabled?: boolean;
    releaseAnnouncementsTargetProvider?: AutomationDestinationProvider | null;
    releaseAnnouncementsTargetMode?: 'channel' | 'direct_message' | null;
    releaseAnnouncementsTargetChannelId?: string | null;
    securityAuditorSlackChannelId: string | null;
    securityAuditorSlackChannelName?: string | null;
    securityAuditorDiscordChannelId: string | null;
    securityAuditorAdditionalRules?: string;
    codeQualityAuditorSlackChannelId: string | null;
    codeQualityAuditorSlackChannelName?: string | null;
    codeQualityAuditorDiscordChannelId: string | null;
    codeQualityAuditorAdditionalRules?: string;
    ciFailureTriageSlackChannelId: string | null;
    ciFailureTriageSlackChannelName?: string | null;
    ciFailureTriageDiscordChannelId: string | null;
    ciFailureTriageAdditionalRules?: string;
    mergeAnnouncerTargetProvider: AutomationDestinationProvider | null;
    mergeAnnouncerTargetMode: 'channel' | 'direct_message' | null;
    mergeAnnouncerTargetChannelId: string | null;
    mergeAnnouncerAdditionalRules?: string;
  } & ScheduleOnlyAutomationFrequencyState & {
      issueFixerInstructions: string | null;
    } & {
      [K in (typeof AUTOMATION_DESTINATION_DESCRIPTORS)[number]['emailSettingsKey']]:
        | string
        | null;
    },
): FormState {
  const defaultDestination = destinationValueFromAutomationTarget(
    settings.defaultAutomationTarget,
  );

  return {
    callRoomoteViaEmojiEnabled: settings.callRoomoteViaEmojiEnabled,
    callRoomoteViaEmojiName: settings.callRoomoteViaEmojiName ?? '',
    callRoomoteViaEmojiInstructions:
      settings.callRoomoteViaEmojiInstructions ?? '',
    reviewerEnabled: settings.reviewer.enabled,
    reviewerEnvironmentScope: 'all',
    reviewerEnvironmentIds: [],
    reviewerAuthorReviewMode: 'specific',
    reviewerCollaborators: [],
    reviewerExcludedAuthors: '',
    reviewerReviewAllPullRequestAuthors:
      settings.reviewer.reviewAllPullRequestAuthors,
    reviewerReviewOnCommit: settings.reviewer.reviewOnCommit,
    reviewerReviewDraftPrs: settings.reviewer.reviewDraftPrs,
    reviewerPublishGithubCheck: settings.reviewer.publishGithubCheck,
    reviewerInstructions: settings.reviewCodeInstructions ?? '',
    reviewerRelayReviewResultsToTask:
      settings.reviewer.relayReviewResultsToTask,
    reviewerRelayUserIds: settings.reviewer.relayUsers
      .filter((relayUser) => relayUser.relayEnabled)
      .map((relayUser) => relayUser.userId),
    conflictResolverFrequency: settings.conflictResolverFrequency,
    conflictResolverMaxPrAgeDays:
      settings.conflictResolverMaxPrAgeDays ??
      DEFAULT_CONFLICT_RESOLUTION_MAX_PR_AGE_DAYS,
    conflictResolverLabel: settings.conflictResolverLabel,
    conflictResolverInstructions: settings.conflictResolverInstructions ?? '',
    issueFixerInstructions: settings.issueFixerInstructions ?? '',
    channelAutoStartChannels: [
      ...settings.channelAutoStartSlackChannels.map(
        ({ channelId, instructions, launchMode, launchCriteria }) => ({
          provider: 'slack' as const,
          channelId,
          slackChannel:
            settings.channelAutoStartSlackChannelNames?.[channelId] ??
            channelId ??
            '',
          instructions: instructions ?? '',
          launchMode: launchMode ?? DEFAULT_CHANNEL_AUTO_START_LAUNCH_MODE,
          launchCriteria: launchCriteria ?? '',
        }),
      ),
      ...settings.channelAutoStartDiscordChannels.map(
        ({ channelId, instructions, launchMode, launchCriteria }) => ({
          provider: 'discord' as const,
          channelId,
          slackChannel: '',
          instructions: instructions ?? '',
          launchMode: launchMode ?? DEFAULT_CHANNEL_AUTO_START_LAUNCH_MODE,
          launchCriteria: launchCriteria ?? '',
        }),
      ),
    ],
    channelAutoStartEnabled: settings.channelAutoStartEnabled,
    managerSlackChannel:
      settings.managerSlackChannelName ?? settings.managerSlackChannelId ?? '',
    managerDiscordChannel: settings.managerDiscordChannelId ?? '',
    defaultDestinationProvider: defaultDestination.provider,
    defaultDestinationMode: defaultDestination.mode,
    defaultDestinationChannelId: defaultDestination.channelId,
    managerStatsFrequency: settings.managerStatsFrequency,
    managerStatsSlackChannel:
      settings.managerStatsSlackChannelName ??
      settings.managerStatsSlackChannelId ??
      '',
    managerStatsDiscordChannel: settings.managerStatsDiscordChannelId ?? '',
    providerUsageLimitFrequency: settings.providerUsageLimitFrequency,
    providerUsageLimitThreshold:
      settings.providerUsageLimitThreshold ??
      DEFAULT_PROVIDER_USAGE_LIMIT_THRESHOLD,
    providerUsageLimitSlackChannel:
      settings.providerUsageLimitSlackChannelName ??
      settings.providerUsageLimitSlackChannelId ??
      '',
    providerUsageLimitDiscordChannel: '',
    sentryTriageFrequency: settings.sentryTriageFrequency,
    sentryTriageSlackChannel:
      settings.sentryTriageSlackChannelName ??
      settings.sentryTriageSlackChannelId ??
      '',
    sentryTriageDiscordChannel: settings.sentryTriageDiscordChannelId ?? '',
    sentryTriageProjectSlugs: settings.sentryTriageProjectSlugs ?? '',
    dependabotTriageFrequency: settings.dependabotTriageFrequency,
    dependabotTriageSlackChannel:
      settings.dependabotTriageSlackChannelName ??
      settings.dependabotTriageSlackChannelId ??
      '',
    dependabotTriageDiscordChannel:
      settings.dependabotTriageDiscordChannelId ?? '',
    codeqlTriageFrequency: settings.codeqlTriageFrequency,
    codeqlTriageSlackChannel:
      settings.codeqlTriageSlackChannelName ??
      settings.codeqlTriageSlackChannelId ??
      '',
    codeqlTriageDiscordChannel: settings.codeqlTriageDiscordChannelId ?? '',
    ...mapScheduleOnlyAutomationFormState(settings),
    suggesterFrequency: settings.suggesterFrequency,
    suggesterSlackChannel:
      settings.suggesterSlackChannelName ??
      settings.suggesterSlackChannelId ??
      '',
    suggesterDiscordChannel: settings.suggesterDiscordChannelId ?? '',
    suggesterUseTelegram: Boolean(settings.suggesterTelegramChatId),
    suggesterUseTeams: Boolean(settings.suggesterTeamsChannelId),
    suggesterInstructions: settings.suggesterInstructions ?? '',
    suggesterAdditionalRules: settings.suggesterAdditionalRules ?? '',
    announcerFrequency: settings.announcerFrequency,
    announcerSlackChannel:
      settings.announcerSlackChannelName ??
      settings.announcerSlackChannelId ??
      '',
    announcerDiscordChannel: settings.announcerDiscordChannelId ?? '',
    announcerInstructions: settings.announcerInstructions ?? '',
    announcerAdditionalRules: settings.announcerAdditionalRules ?? '',
    platformIssueAlertsEnabled: settings.platformIssueAlertsEnabled,
    platformIssueSlackChannel:
      settings.platformIssueSlackChannelName ??
      settings.platformIssueSlackChannelId ??
      '',
    platformIssueDiscordChannel: settings.platformIssueDiscordChannelId ?? '',
    releaseAnnouncementsEnabled: settings.releaseAnnouncementsEnabled ?? true,
    releaseAnnouncementsTargetProvider:
      settings.releaseAnnouncementsTargetProvider ?? 'none',
    releaseAnnouncementsTargetMode:
      settings.releaseAnnouncementsTargetMode ?? 'channel',
    releaseAnnouncementsTargetChannelId:
      settings.releaseAnnouncementsTargetChannelId ?? '',
    securityAuditorSlackChannel:
      settings.securityAuditorSlackChannelName ??
      settings.securityAuditorSlackChannelId ??
      '',
    securityAuditorDiscordChannel:
      settings.securityAuditorDiscordChannelId ?? '',
    securityAuditorAdditionalRules:
      settings.securityAuditorAdditionalRules ?? '',
    codeQualityAuditorSlackChannel:
      settings.codeQualityAuditorSlackChannelName ??
      settings.codeQualityAuditorSlackChannelId ??
      '',
    codeQualityAuditorDiscordChannel:
      settings.codeQualityAuditorDiscordChannelId ?? '',
    codeQualityAuditorAdditionalRules:
      settings.codeQualityAuditorAdditionalRules ?? '',
    ciFailureTriageSlackChannel:
      settings.ciFailureTriageSlackChannelName ??
      settings.ciFailureTriageSlackChannelId ??
      '',
    ciFailureTriageDiscordChannel:
      settings.ciFailureTriageDiscordChannelId ?? '',
    ciFailureTriageAdditionalRules: settings.ciFailureTriageAdditionalRules,
    mergeAnnouncerTargetProvider:
      settings.mergeAnnouncerTargetProvider ?? 'none',
    mergeAnnouncerTargetMode: settings.mergeAnnouncerTargetMode ?? 'channel',
    mergeAnnouncerTargetChannelId: settings.mergeAnnouncerTargetChannelId ?? '',
    mergeAnnouncerAdditionalRules: settings.mergeAnnouncerAdditionalRules ?? '',
    ...Object.fromEntries(
      AUTOMATION_DESTINATION_DESCRIPTORS.map((descriptor) => [
        descriptor.emailField,
        settings[descriptor.emailSettingsKey] ?? '',
      ]),
    ),
  };
}

export function resolveAutomationHashTarget(hash: string): AutomationId | null {
  const normalized = hash.trim().replace(/^#/, '').toLowerCase();

  if (!normalized) {
    return null;
  }

  return HASH_ALIAS_TO_AUTOMATION_ID[normalized] ?? null;
}

export function buildSlackWorkflowLaunchUrl(
  slackWorkspaceDomain: string | null | undefined,
): string {
  const normalizedDomain = slackWorkspaceDomain
    ?.trim()
    .replace(/^https?:\/\//, '')
    .replace(/\.slack\.com(?:\/.*)?$/i, '')
    .replace(/\/.*$/, '');

  return normalizedDomain
    ? `https://${normalizedDomain}.slack.com/launch-workflows`
    : 'https://slack.com/launch-workflows';
}

export function isPlatformIssueAlertsEnabled(
  formState: Pick<FormState, 'platformIssueAlertsEnabled'> | null | undefined,
): boolean {
  return formState?.platformIssueAlertsEnabled ?? true;
}

function isReleaseAnnouncementsEnabled(
  formState: Pick<FormState, 'releaseAnnouncementsEnabled'> | null | undefined,
): boolean {
  return formState?.releaseAnnouncementsEnabled ?? true;
}

export function canSelectSentryTriageFrequency({
  sentryConnected,
  frequency,
}: {
  sentryConnected: boolean;
  frequency: SentryTriageFrequency;
}): boolean {
  return sentryConnected || frequency === 'off';
}

export function canSaveSentryTriageSettings({
  sentryConnected,
  frequency,
}: {
  sentryConnected: boolean;
  frequency: SentryTriageFrequency;
}): boolean {
  return sentryConnected || frequency === 'off';
}

export function isAutomationRunDisabled({
  isEnabled,
  isDirty,
  isSaving,
  isTriggering,
  isBlocked = false,
}: {
  isEnabled: boolean;
  isDirty: boolean;
  isSaving: boolean;
  isTriggering: boolean;
  isBlocked?: boolean;
}): boolean {
  return isTriggering || !isEnabled || isDirty || isSaving || isBlocked;
}

export function getAutomationRunTooltip({
  isEnabled,
  isDirty,
  isSaving,
  blockedReason,
}: {
  isEnabled: boolean;
  isDirty: boolean;
  isSaving: boolean;
  blockedReason?: string | null;
}): string {
  if (blockedReason) {
    return blockedReason;
  }

  if (!isEnabled) {
    return 'Enable first';
  }

  if (isSaving) {
    return 'Saving...';
  }

  if (isDirty) {
    return 'Save settings first';
  }

  return 'Run now';
}

function hasConfiguredChannelAutoStartRows(
  rows: ChannelAutoStartFormRow[] | null | undefined,
): boolean {
  return (rows ?? []).some((row) =>
    row.provider === 'discord'
      ? Boolean(row.channelId)
      : Boolean(row.slackChannel.trim()),
  );
}

function shouldShowChannelAutoStartWarning(params: {
  formRows: ChannelAutoStartFormRow[] | null | undefined;
  savedChannelIds: string[];
  warningChannelIds: string[];
  isDirty: boolean;
}): boolean {
  if (params.warningChannelIds.length === 0) {
    return false;
  }

  const formChannelValues = new Set(
    (params.formRows ?? [])
      .map((row) => row.slackChannel.trim().toLowerCase())
      .filter(Boolean),
  );
  const warningIds = new Set(
    params.warningChannelIds.map((channelId) => channelId.toLowerCase()),
  );

  for (const channelValue of formChannelValues) {
    if (warningIds.has(channelValue)) {
      return true;
    }
  }

  if (params.isDirty) {
    return false;
  }

  return params.savedChannelIds.some((channelId) =>
    warningIds.has(channelId.toLowerCase()),
  );
}

function LoadingSkeleton() {
  return (
    <div
      className="grid gap-4 md:grid-cols-2"
      data-testid="built-in-automations-skeleton"
    >
      <Skeleton className="col-span-full h-5 w-20" />
      {Array.from({ length: 4 }).map((_, index) => (
        <Card key={index} className="gap-0 overflow-hidden py-4">
          <CardHeader className="p-0">
            <div className="flex items-start gap-3">
              <Skeleton className="mt-1 size-3 rounded-md" />
              <Skeleton className="mt-1 size-8 rounded-sm" />
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-5 w-48" />
                <Skeleton className="h-4 w-full max-w-xl" />
              </div>
            </div>
          </CardHeader>
        </Card>
      ))}
    </div>
  );
}

function AutomationFooter({
  isDirty,
  isPending,
  saveDisabled = false,
  onSave,
  onReset,
}: {
  isDirty: boolean;
  isPending: boolean;
  saveDisabled?: boolean;
  onSave: () => void;
  onReset: () => void;
}) {
  if (!isDirty && !isPending) {
    return null;
  }

  return (
    <div className="flex items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        onClick={onReset}
        disabled={isPending}
      >
        Reset
      </Button>
      <Button size="sm" onClick={onSave} disabled={isPending || saveDisabled}>
        {isPending ? (
          <>
            <Spinner />
            Saving...
            <Check />
          </>
        ) : (
          <>
            Save <Check />
          </>
        )}
      </Button>
    </div>
  );
}

function SlackChannelAccessWarning({
  slackAppMention,
}: {
  slackAppMention: string;
}) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <TriangleAlert className="size-3.5 shrink-0" />
      Make sure {slackAppMention} is added to that channel.
    </span>
  );
}

function AutomationRunsDebugPanel({
  runs,
  status,
}: {
  runs: AutomationRunSummary[];
  status: AutomationStatusSummary | null;
}) {
  const lastRunAt = asDate(status?.lastRunAt);

  return (
    <div className="space-y-2 rounded-md border border-dashed border-border/70 px-3 py-3">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Info className="size-3.5 shrink-0" />
        Recent runs
      </div>
      {status ? (
        <div className="text-xs text-muted-foreground">
          {lastRunAt ? (
            <span title={lastRunAt.toLocaleString()}>
              Last ran{' '}
              {formatDistanceToNowCompact(lastRunAt, { addSuffix: true })}
            </span>
          ) : (
            'Never ran yet.'
          )}
        </div>
      ) : null}
      {status?.lastError ? (
        <p className="max-w-xl text-xs text-destructive">{status.lastError}</p>
      ) : null}
      {runs.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No launched tasks recorded yet.
        </p>
      ) : (
        <div className="space-y-2">
          {runs.map((run) => {
            const timestamp = asDate(run.createdAt);

            return (
              <div
                key={run.taskId}
                className="flex flex-wrap items-start justify-between gap-3 rounded-sm border border-border/60 px-3 py-2"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cn(
                        'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide',
                        getAutomationRunStatusClasses(run.state),
                      )}
                    >
                      {run.state}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {run.trigger}
                    </span>
                    {run.title ? (
                      <span className="max-w-96 truncate text-xs text-muted-foreground">
                        {run.title}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {timestamp ? (
                      <span title={timestamp.toLocaleString()}>
                        {formatDistanceToNowCompact(timestamp, {
                          addSuffix: true,
                        })}
                      </span>
                    ) : (
                      'No timestamp'
                    )}
                  </div>
                </div>
                <Button asChild variant="outline" size="sm">
                  <Link href={`/task/${run.taskId}`}>Open task</Link>
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

type BuiltInSelectOption<T extends string> = {
  value: T;
  label: string;
  disabled?: boolean;
};

function BuiltInSelectSetting<T extends string>({
  icon: Icon,
  label,
  value,
  summary,
  options,
  id,
  selectAriaLabel,
  disabled = false,
  onChange,
}: {
  icon: LucideIcon;
  label: string;
  value: T;
  summary: React.ReactNode;
  options: readonly BuiltInSelectOption<T>[];
  id?: string;
  selectAriaLabel: string;
  disabled?: boolean;
  onChange: (value: T) => void | boolean;
}) {
  const [editing, setEditing] = useState(false);

  if (!editing) {
    return (
      <SettingSummaryRow
        icon={Icon}
        label={label}
        value={summary}
        onEdit={() => setEditing(true)}
      />
    );
  }

  return (
    <div className="space-y-2">
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(nextValue) => {
          const accepted = onChange(nextValue as T);
          if (accepted !== false) setEditing(false);
        }}
      >
        <SelectTrigger
          id={id}
          aria-label={selectAriaLabel}
          className="w-full sm:w-56"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              disabled={option.disabled}
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto p-0"
        onClick={() => setEditing(false)}
      >
        Done
      </Button>
    </div>
  );
}

function BuiltInToggleSetting({
  icon: Icon,
  label,
  enabled,
  onChange,
}: {
  icon: LucideIcon;
  label: string;
  enabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);

  if (!editing) {
    return (
      <SettingSummaryRow
        icon={Icon}
        label={label}
        value={enabled ? 'Enabled' : 'Disabled'}
        onEdit={() => setEditing(true)}
      />
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <Switch
          checked={enabled}
          onCheckedChange={onChange}
          aria-label={`${label} enabled`}
        />
        <span className="text-sm text-muted-foreground">
          {enabled ? 'Enabled' : 'Disabled'}
        </span>
      </div>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto p-0"
        onClick={() => setEditing(false)}
      >
        Done
      </Button>
    </div>
  );
}

function BuiltInDestinationSetting({
  summary,
  picker,
  warning,
  error,
}: {
  summary: React.ReactNode;
  picker: React.ReactNode;
  warning?: React.ReactNode;
  error?: React.ReactNode;
}) {
  const [editing, setEditing] = useState(false);

  return (
    <div className="space-y-2">
      {editing ? (
        <>
          {picker}
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0"
            onClick={() => setEditing(false)}
          >
            Done
          </Button>
        </>
      ) : (
        <SettingSummaryRow
          icon={Rss}
          label="Destination"
          value={summary}
          actionLabel="Edit destination"
          onEdit={() => setEditing(true)}
        />
      )}
      {warning}
      {error}
    </div>
  );
}

function BuiltInWebhookSetting({
  automationKey,
  automationEnabled,
}: {
  automationKey: TriggerableBackgroundAutomationKey;
  automationEnabled: boolean;
}) {
  const trpc = useTRPC();
  const [editing, setEditing] = useState(false);
  const [retryingAfterError, setRetryingAfterError] = useState(false);
  const [webhookState, setWebhookState] = useState<{
    enabled: boolean;
    url: string | null;
  }>({ enabled: false, url: null });
  const webhookQuery = useQuery(
    trpc.automations.getBuiltInAutomationWebhook.queryOptions({
      automationKey,
    }),
  );
  const setMutation = useMutation(
    trpc.automations.setBuiltInAutomationWebhookEnabled.mutationOptions({
      onSuccess: (result) => {
        setWebhookState(result);
      },
      onError: (error) => toast.error(error.message),
    }),
  );
  const rotateMutation = useMutation(
    trpc.automations.rotateBuiltInAutomationWebhook.mutationOptions({
      onSuccess: (result) => {
        setWebhookState(result);
        toast.success('Webhook URL rotated; the previous URL no longer works');
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  useEffect(() => {
    if (webhookQuery.data) setWebhookState(webhookQuery.data);
  }, [webhookQuery.data]);

  if (!isBuiltInWebhookAutomationKey(automationKey)) return null;

  const initialLoadFailed =
    webhookQuery.data === undefined &&
    (webhookQuery.isError || retryingAfterError);

  if (!editing) {
    return (
      <SettingSummaryRow
        icon={RadioTower}
        label="Webhooks"
        value={
          initialLoadFailed
            ? 'Unavailable'
            : webhookQuery.isPending
              ? 'Loading...'
              : webhookState.enabled
                ? 'Enabled'
                : 'Disabled'
        }
        onEdit={() => setEditing(true)}
      />
    );
  }

  const busy = setMutation.isPending || rotateMutation.isPending;
  return (
    <div className="space-y-3">
      {initialLoadFailed ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1 text-sm"
        >
          <p className="text-muted-foreground">
            Failed to load webhook settings.
          </p>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0"
            disabled={webhookQuery.isFetching || retryingAfterError}
            onClick={() => {
              setRetryingAfterError(true);
              void webhookQuery
                .refetch()
                .finally(() => setRetryingAfterError(false));
            }}
          >
            Retry
          </Button>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-3">
            <Switch
              id={`${automationKey}-webhook-enabled`}
              checked={webhookState.enabled}
              disabled={!automationEnabled || busy || webhookQuery.isPending}
              aria-label={`${automationKey} webhook enabled`}
              onCheckedChange={(enabled) =>
                setMutation.mutate({ automationKey, enabled })
              }
            />
            <Label htmlFor={`${automationKey}-webhook-enabled`}>
              Enable webhook
            </Label>
          </div>
          {webhookState.enabled && webhookState.url ? (
            <div className="relative min-w-0">
              <Input
                type="url"
                aria-label="Webhook URL"
                autoComplete="off"
                spellCheck={false}
                readOnly
                value={webhookState.url}
                className="min-w-0 w-full pr-20 font-mono text-xs"
              />
              <div className="absolute inset-y-1 right-1 flex items-center gap-1">
                <CopyIconButton
                  className="size-7"
                  content={webhookState.url}
                  tooltip="Copy webhook URL"
                  aria-label="Copy webhook URL"
                  disabled={busy}
                />
                <BasicTooltip content="Rotate webhook URL; revoke the old URL">
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-7"
                    aria-label="Rotate webhook URL"
                    disabled={busy}
                    onClick={() => rotateMutation.mutate({ automationKey })}
                  >
                    <RefreshCw />
                  </Button>
                </BasicTooltip>
              </div>
            </div>
          ) : null}
          {!automationEnabled ? (
            <p className="text-xs text-muted-foreground">
              Enable the automation from its list switch before enabling this
              webhook.
            </p>
          ) : null}
        </>
      )}
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto p-0"
        onClick={() => setEditing(false)}
      >
        Done
      </Button>
    </div>
  );
}

function AutomationCard({
  automation,
  isOpen,
  onOpenChange,
  iconEnabled,
  isAvailableMatch = true,
  runAction,
  debugSection,
  footer,
  disabled = false,
  alwaysOpen = false,
  children,
}: {
  automation: AutomationDefinition;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  iconEnabled: boolean;
  isAvailableMatch?: boolean;
  runAction?: React.ReactNode;
  debugSection?: React.ReactNode;
  footer?: React.ReactNode;
  disabled?: boolean;
  alwaysOpen?: boolean;
  children: React.ReactNode;
}) {
  const Icon = automation.icon;
  const automationKey = AUTOMATION_RUN_KEYS_BY_ID[automation.id];
  const webhookAutomationKey =
    automationKey && isBuiltInWebhookAutomationKey(automationKey)
      ? automationKey
      : null;
  const open = !disabled && (alwaysOpen || isOpen);
  const actionLabel = iconEnabled
    ? `Configure ${automation.label}`
    : `Set up ${automation.label}`;
  const automationList = useContext(AutomationListContext);
  const togglePending = automationList.pendingAutomation === automation.id;

  if (!isAvailableMatch) {
    return null;
  }

  return (
    <div
      id={automation.id}
      className="scroll-mt-24"
      aria-disabled={disabled || undefined}
    >
      <AutomationListRow
        icon={Icon}
        name={automation.label}
        description={automation.description}
        summary={
          <>
            <span>
              {automationList.summaries[automation.id] ??
                (iconEnabled ? 'Enabled' : 'Off')}
            </span>
            {automation.commsBadge || automation.scmBadge ? (
              <span>
                ·{' '}
                {[automation.commsBadge, automation.scmBadge]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            ) : null}
          </>
        }
        enabledControl={
          <Switch
            checked={iconEnabled}
            disabled={disabled || togglePending}
            aria-busy={togglePending || undefined}
            className="border-border data-[state=unchecked]:bg-muted"
            aria-label={`${iconEnabled ? 'Disable' : 'Enable'} ${automation.label}`}
            onCheckedChange={(enabled) =>
              automationList.onToggle(automation.id, enabled)
            }
          />
        }
        actions={
          <>
            {runAction && iconEnabled && !disabled ? runAction : null}
            <BasicTooltip content={actionLabel}>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={actionLabel}
                disabled={disabled}
                onClick={() => onOpenChange(true)}
              >
                <Wrench />
              </Button>
            </BasicTooltip>
          </>
        }
      />

      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!disabled) {
            onOpenChange(nextOpen);
          }
        }}
      >
        <DialogContent size="4xl">
          <DialogHeader>
            <DialogTitle>{automation.label}</DialogTitle>
            <DialogDescription>{automation.description}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {children}
            {webhookAutomationKey ? (
              <BuiltInWebhookSetting
                automationKey={webhookAutomationKey}
                automationEnabled={iconEnabled}
              />
            ) : null}
            {debugSection}
            {footer ? <div className="flex items-center">{footer}</div> : null}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ScheduledAutomationCard<TFrequency extends string>({
  automation,
  isOpen,
  onOpenChange,
  iconEnabled,
  isAvailableMatch,
  disabled = false,
  debugSection,
  runTooltip,
  runDisabled,
  onRun,
  isDirty,
  isPending,
  saveDisabled = false,
  onSave,
  onReset,
  frequency,
  onFrequencyChange,
  scheduleOptions,
  selectId,
  selectAriaLabel,
  children,
}: {
  automation: AutomationDefinition;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  iconEnabled: boolean;
  isAvailableMatch: boolean;
  disabled?: boolean;
  debugSection?: React.ReactNode;
  runTooltip: string;
  runDisabled: boolean;
  onRun: () => void;
  isDirty: boolean;
  isPending: boolean;
  saveDisabled?: boolean;
  onSave: () => void;
  onReset: () => void;
  frequency: TFrequency;
  onFrequencyChange: (value: TFrequency) => void;
  scheduleOptions: Array<{ value: TFrequency; label: string }>;
  selectId: string;
  selectAriaLabel: string;
  children?: React.ReactNode;
}) {
  return (
    <AutomationCard
      automation={automation}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      iconEnabled={iconEnabled}
      isAvailableMatch={isAvailableMatch}
      disabled={disabled}
      debugSection={debugSection}
      runAction={
        <BasicTooltip content={runTooltip}>
          <Button
            variant="ghost"
            size="icon"
            onClick={onRun}
            disabled={runDisabled}
          >
            <Play />
          </Button>
        </BasicTooltip>
      }
      footer={
        <AutomationFooter
          isDirty={isDirty}
          isPending={isPending}
          saveDisabled={saveDisabled}
          onSave={onSave}
          onReset={onReset}
        />
      }
    >
      <div className="space-y-5">
        <BuiltInSelectSetting
          icon={Calendar}
          label="Schedule"
          value={frequency}
          summary={
            scheduleOptions.find((option) => option.value === frequency)
              ?.label ?? frequency
          }
          options={scheduleOptions}
          id={selectId}
          selectAriaLabel={selectAriaLabel}
          onChange={(value) => onFrequencyChange(value)}
        />

        {iconEnabled ? children : null}
      </div>
    </AutomationCard>
  );
}

export function AutomationsSettings({
  toolbarLeading,
}: {
  toolbarLeading?: React.ReactNode;
} = {}) {
  const showAutomationDebugRuns = false;
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [formState, setFormState] = useState<FormState | null>(null);
  const [savedState, setSavedState] = useState<FormState | null>(null);
  // A provider picked before its channel is chosen. The form stores only the
  // channel, so without this the picker would snap back to Default.
  const [pendingDestinationProviders, setPendingDestinationProviders] =
    useState<
      Partial<
        Record<AutomationSlackDestinationField, PickerDestinationProvider>
      >
    >({});
  const clearPendingDestinationProviders = useCallback(
    (automationId: AutomationId) =>
      setPendingDestinationProviders((current) =>
        Object.fromEntries(
          Object.entries(current).filter(
            ([field]) =>
              SLACK_DESTINATION_FIELD_AUTOMATION_IDS[
                field as AutomationSlackDestinationField
              ] !== automationId,
          ),
        ),
      ),
    [],
  );
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [retryingInitialSettings, setRetryingInitialSettings] = useState(false);
  const [slackChannelAccessWarnings, setSlackChannelAccessWarnings] =
    useState<SlackChannelAccessWarnings>(EMPTY_SLACK_CHANNEL_ACCESS_WARNINGS);
  const [managerSlackChannelId, setManagerSlackChannelId] = useState<
    string | null
  >(null);
  const [managerDiscordChannelId, setManagerDiscordChannelId] = useState<
    string | null
  >(null);
  const [savingAutomation, setSavingAutomation] = useState<AutomationId | null>(
    null,
  );
  const [togglingAutomation, setTogglingAutomation] =
    useState<AutomationId | null>(null);
  const [openAutomationIds, setOpenAutomationIds] = useState<Set<AutomationId>>(
    () => new Set(),
  );
  const [automationFilter, setAutomationFilter] =
    useState<AutomationListFilter>('all');
  const [automationSearch, setAutomationSearch] = useState('');
  const formStateRef = useRef<FormState | null>(null);
  const savedStateRef = useRef<FormState | null>(null);
  const savingAutomationRef = useRef<AutomationId | null>(null);
  const togglingAutomationRef = useRef<AutomationId | null>(null);
  const scheduledEnableSetupRef = useRef<AutomationId | null>(null);
  const didApplyInitialHashRef = useRef(false);

  const connectSlack = useConnectSlack(SETTINGS_PATHS.automations, {
    onSuccess: (url) => {
      window.location.href = url;
    },
    onError: () => {
      toast.error('Failed to connect Slack. Please try again.');
    },
  });

  const settingsQuery = useQuery(trpc.automations.getSettings.queryOptions());
  const hasInitialSettingsError =
    settingsQuery.data === undefined &&
    (settingsQuery.isError || retryingInitialSettings);
  const retryInitialSettings = () => {
    if (settingsQuery.isFetching || retryingInitialSettings) return;
    setRetryingInitialSettings(true);
    void settingsQuery
      .refetch()
      .finally(() => setRetryingInitialSettings(false));
  };
  const commsStatus = useQuery(trpc.comms.status.queryOptions());
  const slackChannelsQuery = useQuery(
    trpc.automations.listSlackChannels.queryOptions(undefined, {
      enabled: settingsQuery.data?.capabilities.slackConnected ?? false,
    }),
  );
  const discordChannelsQuery = useQuery(
    trpc.automations.listDiscordChannels.queryOptions(undefined, {
      enabled: settingsQuery.data?.capabilities.discordConnected ?? false,
    }),
  );

  useEffect(() => {
    formStateRef.current = formState;
    savedStateRef.current = savedState;
  }, [formState, savedState]);

  useEffect(() => {
    if (!settingsQuery.data) {
      return;
    }

    const mapped = mapSettingsToFormState({
      ...settingsQuery.data.settings,
      channelAutoStartSlackChannelNames:
        settingsQuery.data.slackChannelDisplayNames
          .channelAutoStartSlackChannels,
      managerSlackChannelName:
        settingsQuery.data.slackChannelDisplayNames.managerSlackChannel,
      managerStatsSlackChannelName:
        settingsQuery.data.slackChannelDisplayNames.managerStatsSlackChannel,
      providerUsageLimitSlackChannelName:
        settingsQuery.data.slackChannelDisplayNames
          .providerUsageLimitSlackChannel,
      sentryTriageSlackChannelName:
        settingsQuery.data.slackChannelDisplayNames.sentryTriageSlackChannel,
      dependabotTriageSlackChannelName:
        settingsQuery.data.slackChannelDisplayNames
          .dependabotTriageSlackChannel,
      codeqlTriageSlackChannelName:
        settingsQuery.data.slackChannelDisplayNames.codeqlTriageSlackChannel,
      suggesterSlackChannelName:
        settingsQuery.data.slackChannelDisplayNames.suggesterSlackChannel,
      announcerSlackChannelName:
        settingsQuery.data.slackChannelDisplayNames.announcerSlackChannel,
      platformIssueSlackChannelName:
        settingsQuery.data.slackChannelDisplayNames.platformIssueSlackChannel,
      securityAuditorSlackChannelName:
        settingsQuery.data.slackChannelDisplayNames.securityAuditorSlackChannel,
      codeQualityAuditorSlackChannelName:
        settingsQuery.data.slackChannelDisplayNames
          .codeQualityAuditorSlackChannel,
      ciFailureTriageSlackChannelName:
        settingsQuery.data.slackChannelDisplayNames.ciFailureTriageSlackChannel,
      reviewer: settingsQuery.data.reviewer,
    });
    const currentFormState = formStateRef.current;
    const currentSavedState = savedStateRef.current;

    if (!currentFormState || !currentSavedState) {
      setFormState(mapped);
      setSavedState(mapped);
      setSlackChannelAccessWarnings({
        ...EMPTY_SLACK_CHANNEL_ACCESS_WARNINGS,
        ...settingsQuery.data.slackChannelAccessWarnings,
      });
      setManagerSlackChannelId(
        settingsQuery.data.settings.managerSlackChannelId,
      );
      setManagerDiscordChannelId(
        settingsQuery.data.settings.managerDiscordChannelId,
      );
      return;
    }

    const merged = mergeServerStatePreservingDirtySections(
      currentFormState,
      currentSavedState,
      mapped,
    );
    setFormState(merged.formState);
    setSavedState(merged.savedState);
    setSlackChannelAccessWarnings({
      ...EMPTY_SLACK_CHANNEL_ACCESS_WARNINGS,
      ...settingsQuery.data.slackChannelAccessWarnings,
    });
    setManagerSlackChannelId(settingsQuery.data.settings.managerSlackChannelId);
    setManagerDiscordChannelId(
      settingsQuery.data.settings.managerDiscordChannelId,
    );
  }, [settingsQuery.data]);

  const updateMutation = useMutation(
    trpc.automations.updateSettings.mutationOptions({
      onSuccess: (result) => {
        const savedAutomation = savingAutomationRef.current;
        const toggledAutomation = togglingAutomationRef.current;
        const automationLabel = savedAutomation
          ? AUTOMATION_DEFINITIONS[savedAutomation].label
          : null;
        setSavingAutomation(null);
        setTogglingAutomation(null);
        savingAutomationRef.current = null;
        togglingAutomationRef.current = null;

        if (!result.success) {
          if (toggledAutomation) {
            setFormState((current) =>
              current && savedStateRef.current
                ? resetAutomationFields(
                    current,
                    savedStateRef.current,
                    toggledAutomation,
                  )
                : current,
            );
          }
          setFieldErrors(result.fieldErrors);
          const firstFieldError = Object.values(result.fieldErrors).find(
            (message): message is string => Boolean(message),
          );

          if (firstFieldError) {
            toast.error(firstFieldError);
          }

          if (
            result.fieldErrors.managerSlackChannel ||
            result.fieldErrors.managerDiscordChannel
          ) {
            setOpenAutomationIds((prev) => {
              if (prev.has('managerChannel')) {
                return prev;
              }

              const next = new Set(prev);
              next.add('managerChannel');
              return next;
            });
          }

          if (
            result.fieldErrors.channelAutoStartSlackChannels ||
            result.fieldErrors.channelAutoStartDiscordChannels ||
            result.fieldErrors.channelAutoStartInstructions
          ) {
            setOpenAutomationIds((prev) => {
              if (prev.has('channelAutoStart')) {
                return prev;
              }

              const next = new Set(prev);
              next.add('channelAutoStart');
              return next;
            });
          }

          if (
            result.fieldErrors.callRoomoteViaEmojiName ||
            result.fieldErrors.callRoomoteViaEmojiInstructions
          ) {
            setOpenAutomationIds((prev) => {
              const next = new Set(prev);
              next.add('callRoomoteViaEmoji');
              return next;
            });
          }
          return;
        }

        setFieldErrors({});
        setSlackChannelAccessWarnings({
          ...EMPTY_SLACK_CHANNEL_ACCESS_WARNINGS,
          ...result.slackChannelAccessWarnings,
        });
        setManagerSlackChannelId(result.settings.managerSlackChannelId);
        setManagerDiscordChannelId(result.settings.managerDiscordChannelId);
        const mapped = mapSettingsToFormState({
          ...result.settings,
          channelAutoStartSlackChannelNames:
            result.slackChannelDisplayNames.channelAutoStartSlackChannels,
          managerSlackChannelName:
            result.slackChannelDisplayNames.managerSlackChannel,
          managerStatsSlackChannelName:
            result.slackChannelDisplayNames.managerStatsSlackChannel,
          providerUsageLimitSlackChannelName:
            result.slackChannelDisplayNames.providerUsageLimitSlackChannel,
          sentryTriageSlackChannelName:
            result.slackChannelDisplayNames.sentryTriageSlackChannel,
          dependabotTriageSlackChannelName:
            result.slackChannelDisplayNames.dependabotTriageSlackChannel,
          codeqlTriageSlackChannelName:
            result.slackChannelDisplayNames.codeqlTriageSlackChannel,
          suggesterSlackChannelName:
            result.slackChannelDisplayNames.suggesterSlackChannel,
          announcerSlackChannelName:
            result.slackChannelDisplayNames.announcerSlackChannel,
          platformIssueSlackChannelName:
            result.slackChannelDisplayNames.platformIssueSlackChannel,
          securityAuditorSlackChannelName:
            result.slackChannelDisplayNames.securityAuditorSlackChannel,
          codeQualityAuditorSlackChannelName:
            result.slackChannelDisplayNames.codeQualityAuditorSlackChannel,
          ciFailureTriageSlackChannelName:
            result.slackChannelDisplayNames.ciFailureTriageSlackChannel,
          reviewer: result.reviewer,
        });
        setFormState((prev) =>
          savedAutomation && prev
            ? mergeAutomationFields(prev, mapped, savedAutomation)
            : mapped,
        );
        setSavedState((prev) =>
          savedAutomation && prev
            ? mergeAutomationFields(prev, mapped, savedAutomation)
            : mapped,
        );
        if (scheduledEnableSetupRef.current === savedAutomation) {
          scheduledEnableSetupRef.current = null;
        }

        void queryClient.invalidateQueries({
          queryKey: trpc.automations.getSettings.queryKey(),
        });

        toast.success(
          savedAutomation === 'managerChannel'
            ? 'Default destination saved.'
            : automationLabel
              ? `Saved settings for the ${automationLabel} automation.`
              : 'Automation settings saved.',
        );
      },
      onError: (error) => {
        const savedAutomation = savingAutomationRef.current;
        const toggledAutomation = togglingAutomationRef.current;
        const automationLabel = savedAutomation
          ? AUTOMATION_DEFINITIONS[savedAutomation].label
          : null;
        setSavingAutomation(null);
        setTogglingAutomation(null);
        savingAutomationRef.current = null;
        togglingAutomationRef.current = null;
        if (toggledAutomation) {
          setFormState((current) =>
            current && savedStateRef.current
              ? resetAutomationFields(
                  current,
                  savedStateRef.current,
                  toggledAutomation,
                )
              : current,
          );
        }
        toast.error(
          savedAutomation === 'managerChannel'
            ? `Failed to save the default destination: ${error.message}`
            : automationLabel
              ? `Failed to save ${automationLabel} settings: ${error.message}`
              : error.message,
        );
      },
    }),
  );

  const triggerMutation = useMutation(
    trpc.automations.triggerAutomation.mutationOptions({
      onSuccess: (data, variables) => {
        const automationLabel =
          getTriggerableBackgroundAutomationDescriptorByKey(
            variables.automationKey as TriggerableBackgroundAutomationKey,
          )?.label ?? variables.automationKey;
        void queryClient.invalidateQueries({
          queryKey: trpc.automations.getSettings.queryKey(),
        });

        switch (data.outcome) {
          case 'launched':
            toast.success(`Running ${automationLabel} now ·`, {
              action: {
                label: 'Follow session',
                onClick: () =>
                  window.open(`/sessions/${data.sessionId}`, '_blank'),
              },
            });
            break;
          case 'queued':
            toast.success(`${automationLabel} was queued to run.`);
            break;
          case 'completed':
            toast.success(`${automationLabel} ran successfully.`);
            break;
          case 'skipped':
            toast.info(`${automationLabel} had nothing to do: ${data.reason}`);
            break;
          case 'failed':
            toast.error(`${automationLabel} failed: ${data.error}`);
            break;
        }
      },
      onError: (error, variables) => {
        const automationLabel =
          getTriggerableBackgroundAutomationDescriptorByKey(
            variables.automationKey as TriggerableBackgroundAutomationKey,
          )?.label ?? variables.automationKey;
        toast.error(`Failed to run ${automationLabel}: ${error.message}`);
      },
    }),
  );

  const isDirty = useMemo(() => {
    const scheduleOnlyAutomationDirtyState =
      buildScheduleOnlyAutomationDirtyState({
        formState,
        savedState,
      });

    if (!formState || !savedState) {
      return {
        callRoomoteViaEmoji: false,
        channelAutoStart: false,
        managerChannel: false,
        managerStats: false,
        providerUsageLimit: false,
        sentryTriage: false,
        dependabotTriage: false,
        codeqlTriage: false,
        ...scheduleOnlyAutomationDirtyState,
        reviewer: false,
        conflictResolver: false,
        suggester: false,
        announcer: false,
        platformIssueAlerts: false,
        releaseAnnouncements: false,
      };
    }

    return {
      callRoomoteViaEmoji: isAutomationDirty(
        formState,
        savedState,
        'callRoomoteViaEmoji',
      ),
      channelAutoStart: isAutomationDirty(
        formState,
        savedState,
        'channelAutoStart',
      ),
      managerChannel: isAutomationDirty(
        formState,
        savedState,
        'managerChannel',
      ),
      managerStats: isAutomationDirty(formState, savedState, 'managerStats'),
      providerUsageLimit: isAutomationDirty(
        formState,
        savedState,
        'providerUsageLimit',
      ),
      sentryTriage: isAutomationDirty(formState, savedState, 'sentryTriage'),
      dependabotTriage: isAutomationDirty(
        formState,
        savedState,
        'dependabotTriage',
      ),
      codeqlTriage: isAutomationDirty(formState, savedState, 'codeqlTriage'),
      ...scheduleOnlyAutomationDirtyState,
      reviewer: isAutomationDirty(formState, savedState, 'reviewer'),
      conflictResolver: isAutomationDirty(
        formState,
        savedState,
        'conflictResolver',
      ),
      suggester: isAutomationDirty(formState, savedState, 'suggester'),
      announcer: isAutomationDirty(formState, savedState, 'announcer'),
      platformIssueAlerts: isAutomationDirty(
        formState,
        savedState,
        'platformIssueAlerts',
      ),
      releaseAnnouncements: isAutomationDirty(
        formState,
        savedState,
        'releaseAnnouncements',
      ),
    };
  }, [formState, savedState]);

  const recentRunsByAutomation = settingsQuery.data?.recentRuns;

  const automationStatusByKey = settingsQuery.data?.automationStatus;

  const renderDebugRunsSection = useCallback(
    (automationId: AutomationId) => {
      if (!showAutomationDebugRuns) {
        return null;
      }

      const automationKey = AUTOMATION_RUN_KEYS_BY_ID[automationId];

      if (!automationKey) {
        return null;
      }

      return (
        <AutomationRunsDebugPanel
          runs={recentRunsByAutomation?.[automationKey] ?? []}
          status={automationStatusByKey?.[automationKey] ?? null}
        />
      );
    },
    [automationStatusByKey, recentRunsByAutomation, showAutomationDebugRuns],
  );

  const saveAgent = useCallback(
    (automationId: AutomationId, onSaved?: () => void) => {
      if (!formState || !savedState) {
        return;
      }

      setFieldErrors({});
      setSavingAutomation(automationId);
      savingAutomationRef.current = automationId;

      updateMutation.mutate(
        buildAutomationSettingsSaveInput(formState, savedState, automationId),
        {
          onSuccess: (result) => {
            if (!result.success) return;
            clearPendingDestinationProviders(automationId);
            onSaved?.();
          },
        },
      );
    },
    [clearPendingDestinationProviders, formState, savedState, updateMutation],
  );

  const resetAgent = useCallback(
    (automationId: AutomationId) => {
      if (!formState || !savedState) {
        return;
      }

      setFormState(resetAutomationFields(formState, savedState, automationId));
      clearPendingDestinationProviders(automationId);
    },
    [clearPendingDestinationProviders, formState, savedState],
  );

  const setAutomationOpen = useCallback(
    (automationId: AutomationId, open: boolean) => {
      if (!open && scheduledEnableSetupRef.current === automationId) {
        setFormState((current) =>
          current && savedStateRef.current
            ? resetAutomationFields(
                current,
                savedStateRef.current,
                automationId,
              )
            : current,
        );
        scheduledEnableSetupRef.current = null;
      }

      setOpenAutomationIds((prev) => {
        const next = new Set(prev);
        if (open) {
          next.add(automationId);
        } else {
          next.delete(automationId);
        }
        return next;
      });

      if (typeof window !== 'undefined') {
        const nextUrl = open
          ? `${window.location.pathname}${window.location.search}#${automationId}`
          : `${window.location.pathname}${window.location.search}`;
        window.history.replaceState(null, '', nextUrl);
      }
    },
    [],
  );

  const setScheduleOnlyAutomationFrequency = useCallback(
    (
      automationId: ScheduleOnlyBackgroundAutomationId,
      frequency: ScheduleOnlyBackgroundAutomationFrequency,
    ) => {
      const automation = SCHEDULE_ONLY_AUTOMATIONS_BY_ID[automationId];

      setFormState((prev) =>
        prev
          ? {
              ...prev,
              [automation.frequencyField]: frequency,
            }
          : prev,
      );
    },
    [],
  );

  const openHashTarget = useCallback((behavior: ScrollBehavior) => {
    if (typeof window === 'undefined') {
      return;
    }

    const target = resolveAutomationHashTarget(window.location.hash);

    if (!target) {
      return;
    }

    setOpenAutomationIds((prev) => {
      if (prev.has(target)) {
        return prev;
      }
      const next = new Set(prev);
      next.add(target);
      return next;
    });

    window.requestAnimationFrame(() => {
      document
        .getElementById(target)
        ?.scrollIntoView({ behavior, block: 'start' });
    });
  }, []);

  useEffect(() => {
    if (
      settingsQuery.isPending ||
      !formState ||
      didApplyInitialHashRef.current
    ) {
      return;
    }

    didApplyInitialHashRef.current = true;
    openHashTarget('auto');
  }, [formState, openHashTarget, settingsQuery.isPending]);

  useEffect(() => {
    const handleHashChange = () => {
      openHashTarget('smooth');
    };

    window.addEventListener('hashchange', handleHashChange);

    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, [openHashTarget]);

  const capabilities = settingsQuery.data?.capabilities;
  const slackInvocationIdentity =
    commsStatus.data?.invocationIdentities.find(
      (identity) => identity.provider === 'slack',
    ) ?? null;
  const slackAppMention =
    slackInvocationIdentity?.mentionText ??
    slackInvocationIdentity?.nativeMention ??
    'the Slack app';
  const channelAutoStartLaunchModeOptions =
    CHANNEL_AUTO_START_LAUNCH_MODE_OPTIONS;
  const showChannelAutoStartLaunchModePicker = false;
  const reviewerIsEnabled = formState?.reviewerEnabled ?? false;
  const callRoomoteViaEmojiIsEnabled =
    formState?.callRoomoteViaEmojiEnabled ?? false;
  const conflictResolverIsEnabled =
    formState?.conflictResolverFrequency !== 'off';
  const channelAutoStartIsEnabled =
    (formState?.channelAutoStartEnabled ?? false) &&
    hasConfiguredChannelAutoStartRows(formState?.channelAutoStartChannels);
  const availableAutoRespondChannelTemplates = useMemo(
    () =>
      getAvailableAutoRespondChannelTemplates(
        formState?.channelAutoStartChannels,
      ),
    [formState?.channelAutoStartChannels],
  );
  const managerChannelIsEnabled =
    formState?.defaultDestinationProvider !== 'none';
  const managerChannelConfigured = Boolean(
    settingsQuery.data?.settings.defaultAutomationTarget,
  );
  const slackChannelChoices = useMemo(
    () => slackChannelsQuery.data?.channels ?? [],
    [slackChannelsQuery.data?.channels],
  );
  const emailOptions = useMemo(
    () =>
      (settingsQuery.data?.emailIdentities ?? []).map((identity) => ({
        id: identity.id,
        name: identity.emailAddress,
        label: `${identity.emailAddress} · Account email`,
      })),
    [settingsQuery.data?.emailIdentities],
  );
  const availableDestinationProviders = useMemo(
    () => [
      ...communicationProviders.flatMap((provider) =>
        provider !== 'agentmail' &&
        capabilities?.[`${provider}Connected` as keyof typeof capabilities] ===
          true
          ? [provider]
          : [],
      ),
      ...(capabilities?.emailConnected ? (['email'] as const) : []),
    ],
    [capabilities],
  );
  const managerStatsIsEnabled = formState?.managerStatsFrequency !== 'off';
  const providerUsageLimitIsEnabled =
    formState?.providerUsageLimitFrequency !== 'off';
  const sentryConnected = capabilities?.sentryConnected === true;
  const sentryTriageIsEnabled = formState?.sentryTriageFrequency !== 'off';
  const dependabotTriageIsEnabled =
    formState?.dependabotTriageFrequency !== 'off';
  const codeqlTriageIsEnabled = formState?.codeqlTriageFrequency !== 'off';
  const scheduleOnlyAutomationEnabledState =
    buildScheduleOnlyAutomationEnabledState(formState);
  const sentryTriageSaveDisabled = !canSaveSentryTriageSettings({
    sentryConnected: sentryConnected,
    frequency: formState?.sentryTriageFrequency ?? 'off',
  });
  const suggesterIsEnabled = formState?.suggesterFrequency !== 'off';
  const announcerIsEnabled = formState?.announcerFrequency !== 'off';
  const toggleAutomation = useCallback(
    (automationId: AutomationId, enabled: boolean) => {
      if (!formState || !savedState || updateMutation.isPending) return;

      const nextState = { ...formState };
      const openScheduledSetup = (setDefaultFrequency: () => void) => {
        if (!enabled) return false;

        setDefaultFrequency();
        setFieldErrors({});
        setFormState(nextState);
        scheduledEnableSetupRef.current = automationId;
        setAutomationOpen(automationId, true);
        return true;
      };
      switch (automationId) {
        case 'callRoomoteViaEmoji':
          nextState.callRoomoteViaEmojiEnabled = enabled;
          break;
        case 'channelAutoStart':
          nextState.channelAutoStartEnabled = enabled;
          break;
        case 'reviewer':
          nextState.reviewerEnabled = enabled;
          break;
        case 'managerStats':
          if (
            openScheduledSetup(() => {
              nextState.managerStatsFrequency = 'weekly';
            })
          )
            return;
          nextState.managerStatsFrequency = 'off';
          break;
        case 'providerUsageLimit':
          if (
            openScheduledSetup(() => {
              nextState.providerUsageLimitFrequency = 'every_hour';
            })
          )
            return;
          nextState.providerUsageLimitFrequency = 'off';
          break;
        case 'sentryTriage':
          if (
            openScheduledSetup(() => {
              nextState.sentryTriageFrequency = 'daily';
            })
          )
            return;
          nextState.sentryTriageFrequency = 'off';
          break;
        case 'dependabotTriage':
          if (
            openScheduledSetup(() => {
              nextState.dependabotTriageFrequency = 'daily';
            })
          )
            return;
          nextState.dependabotTriageFrequency = 'off';
          break;
        case 'codeqlTriage':
          if (
            openScheduledSetup(() => {
              nextState.codeqlTriageFrequency = 'daily';
            })
          )
            return;
          nextState.codeqlTriageFrequency = 'off';
          break;
        case 'conflictResolver':
          if (
            openScheduledSetup(() => {
              nextState.conflictResolverFrequency = 'every_hour';
            })
          )
            return;
          nextState.conflictResolverFrequency = 'off';
          break;
        case 'suggester':
          if (
            openScheduledSetup(() => {
              nextState.suggesterFrequency = 'daily';
            })
          )
            return;
          nextState.suggesterFrequency = 'off';
          break;
        case 'announcer':
          if (
            openScheduledSetup(() => {
              nextState.announcerFrequency = 'daily';
            })
          )
            return;
          nextState.announcerFrequency = 'off';
          break;
        case 'platformIssueAlerts':
          nextState.platformIssueAlertsEnabled = enabled;
          break;
        case 'releaseAnnouncements':
          nextState.releaseAnnouncementsEnabled = enabled;
          break;
        case 'securityAuditor':
        case 'codeQualityAuditor': {
          const automation = SCHEDULE_ONLY_AUTOMATIONS_BY_ID[automationId];
          if (
            openScheduledSetup(() => {
              nextState[automation.frequencyField] = 'every_hour';
            })
          )
            return;
          nextState[automation.frequencyField] = 'off';
          break;
        }
        case 'ciFailureTriage':
        case 'issueFixer':
        case 'mergeAnnouncer': {
          const automation = SCHEDULE_ONLY_AUTOMATIONS_BY_ID[automationId];
          const control =
            SCHEDULE_ONLY_AUTOMATION_UI_DEFINITIONS[automationId].control;
          nextState[automation.frequencyField] = enabled
            ? control.kind === 'toggle'
              ? control.enabledFrequency
              : 'every_hour'
            : 'off';
          break;
        }
        case 'managerChannel':
          if (enabled) {
            toast.error('Configure an automation output destination first.');
            return;
          }
          nextState.managerSlackChannel = '';
          nextState.managerDiscordChannel = '';
          break;
      }

      setFieldErrors({});
      setFormState(nextState);
      setSavingAutomation(automationId);
      setTogglingAutomation(automationId);
      savingAutomationRef.current = automationId;
      togglingAutomationRef.current = automationId;
      updateMutation.mutate(
        buildAutomationSettingsSaveInput(nextState, savedState, automationId),
      );
    },
    [formState, savedState, setAutomationOpen, updateMutation],
  );
  const showChannelAutoStartSlackChannelWarning =
    shouldShowChannelAutoStartWarning({
      // Access warnings are a Slack concept (the bot must be invited);
      // Discord rows come from the catalog of channels the bot can see.
      formRows: formState?.channelAutoStartChannels.filter(
        (row) => row.provider === 'slack',
      ),
      savedChannelIds:
        settingsQuery.data?.settings.channelAutoStartSlackChannels.map(
          ({ channelId }) => channelId,
        ) ?? [],
      warningChannelIds:
        slackChannelAccessWarnings.channelAutoStartSlackChannels,
      isDirty: isDirty.channelAutoStart,
    });
  const buildSlackDestinationOptions = useCallback(
    (selectedValue: string | null | undefined) =>
      buildManagerSlackChannelOptions({
        channels: slackChannelChoices,
        selectedValue,
      }),
    [slackChannelChoices],
  );
  const buildEmailDestinationOptions = useCallback(
    (selectedIdentityId: string | null) =>
      selectedIdentityId &&
      !emailOptions.some((option) => option.id === selectedIdentityId)
        ? [
            ...emailOptions,
            {
              id: selectedIdentityId,
              name: 'Email',
              label: 'Email · No longer available',
            },
          ]
        : emailOptions,
    [emailOptions],
  );
  const discordConnected = capabilities?.discordConnected === true;
  const defaultDestinationDiscordOptions = useMemo(() => {
    const options = (discordChannelsQuery.data?.channels ?? []).map(
      (channel) => ({
        id: channel.id,
        name: channel.name,
        label: channel.label,
      }),
    );
    const selectedChannelId =
      formState?.defaultDestinationProvider === 'discord'
        ? formState.defaultDestinationChannelId
        : '';
    return selectedChannelId &&
      !options.some((option) => option.id === selectedChannelId)
      ? [
          ...options,
          {
            id: selectedChannelId,
            name: selectedChannelId,
            label: selectedChannelId,
          },
        ]
      : options;
  }, [
    discordChannelsQuery.data?.channels,
    formState?.defaultDestinationChannelId,
    formState?.defaultDestinationProvider,
  ]);
  // Unprefixed catalog options for the auto-respond editor's Discord rows
  // (provider is explicit per row, unlike the shared destination combobox).
  // A persisted channel missing from the catalog stays selectable by raw id.
  const channelAutoStartDiscordOptions = useMemo(() => {
    const catalog = (discordChannelsQuery.data?.channels ?? []).map(
      (channel) => ({
        id: channel.id,
        name: channel.name,
        label: channel.label,
      }),
    );
    const knownIds = new Set(catalog.map((option) => option.id));
    const persistedFallbacks = (formState?.channelAutoStartChannels ?? [])
      .filter(
        (row): row is typeof row & { channelId: string } =>
          row.provider === 'discord' &&
          Boolean(row.channelId) &&
          !knownIds.has(row.channelId ?? ''),
      )
      .map((row) => ({
        id: row.channelId,
        name: row.channelId,
        label: row.channelId,
      }));
    return [...catalog, ...persistedFallbacks];
  }, [
    discordChannelsQuery.data?.channels,
    formState?.channelAutoStartChannels,
  ]);
  const mergeAnnouncerDiscordOptions = useMemo(() => {
    const selectedChannelId =
      formState?.mergeAnnouncerTargetProvider === 'discord'
        ? formState.mergeAnnouncerTargetChannelId
        : '';
    if (
      !selectedChannelId ||
      channelAutoStartDiscordOptions.some(
        (option) => option.id === selectedChannelId,
      )
    ) {
      return channelAutoStartDiscordOptions;
    }

    return [
      ...channelAutoStartDiscordOptions,
      {
        id: selectedChannelId,
        name: selectedChannelId,
        label: selectedChannelId,
      },
    ];
  }, [
    channelAutoStartDiscordOptions,
    formState?.mergeAnnouncerTargetChannelId,
    formState?.mergeAnnouncerTargetProvider,
  ]);
  const renderSlackDestinationField = useCallback(
    ({
      field,
      inputId,
      label,
      helperText: _helperText,
      savedChannelId,
      savedDiscordChannelId: _savedDiscordChannelId,
      warningChannelId,
      reportsToFallbackText: _reportsToFallbackText,
      allowTelegram = false,
      savedTelegramSelected = false,
      allowTeams = false,
      savedTeamsSelected = false,
    }: {
      field: AutomationSlackDestinationField;
      inputId: string;
      label: string;
      helperText?: string;
      savedChannelId: string | null;
      savedDiscordChannelId: string | null;
      warningChannelId: string | null;
      reportsToFallbackText?: string;
      /** Suggest Ideas: offer sticky Telegram primary-chat topic. */
      allowTelegram?: boolean;
      savedTelegramSelected?: boolean;
      /** Suggest Ideas: offer primary Teams conversation. */
      allowTeams?: boolean;
      savedTeamsSelected?: boolean;
    }) => {
      void label;
      void _helperText;
      void _reportsToFallbackText;
      const discordField = SLACK_TO_DISCORD_DESTINATION_FIELDS[field];
      const emailField = SLACK_TO_EMAIL_DESTINATION_FIELDS[field];
      const value = formState?.[field] ?? '';
      const discordValue = formState?.[discordField] ?? '';
      const emailValue = formState?.[emailField] ?? '';
      const useTelegram =
        allowTelegram && (formState?.suggesterUseTelegram ?? false);
      const useTeams = allowTeams && (formState?.suggesterUseTeams ?? false);
      const telegramConnected =
        settingsQuery.data?.capabilities.telegramConnected ?? false;
      const teamsConnected =
        settingsQuery.data?.capabilities.teamsConnected ?? false;
      const showTelegramOption =
        allowTelegram &&
        (telegramConnected || useTelegram || savedTelegramSelected);
      const showTeamsOption =
        allowTeams && (teamsConnected || useTeams || savedTeamsSelected);
      const pendingProvider = pendingDestinationProviders[field];
      const selectedProvider: PickerDestinationProvider = emailValue
        ? 'email'
        : useTelegram
          ? 'telegram'
          : useTeams
            ? 'teams'
            : discordValue
              ? 'discord'
              : value
                ? 'slack'
                : pendingProvider === 'slack' ||
                    pendingProvider === 'discord' ||
                    pendingProvider === 'email'
                  ? pendingProvider
                  : 'none';
      const selectedChannelId = emailValue || discordValue || value;
      const visibleEmailOptions =
        emailValue && !emailOptions.some((option) => option.id === emailValue)
          ? [
              ...emailOptions,
              {
                id: emailValue,
                name: 'Email',
                label: 'Email · No longer available',
              },
            ]
          : emailOptions;
      const destinationProviders = availableDestinationProviders.filter(
        (provider) =>
          (provider !== 'telegram' || allowTelegram) &&
          (provider !== 'teams' || allowTeams),
      );

      const slackOptions = buildSlackDestinationOptions(value);
      const discordOptions = buildAutomationDiscordDestinationOptions({
        channels: discordChannelsQuery.data?.channels ?? [],
        selectedChannelId: discordValue || null,
        includeProviderSuffix: false,
      });
      const summary =
        selectedProvider === 'none'
          ? 'Default'
          : selectedProvider === 'email'
            ? (visibleEmailOptions.find((option) => option.id === emailValue)
                ?.label ?? 'Email · Select an address')
            : selectedProvider === 'slack'
              ? `Slack ${slackOptions.find((option) => option.id === value)?.label ?? (value || '· Select a channel')}`
              : selectedProvider === 'discord'
                ? `Discord ${discordOptions.find((option) => option.id === discordValue)?.label ?? (discordValue || '· Select a channel')}`
                : selectedProvider === 'teams'
                  ? 'Teams primary conversation'
                  : 'Telegram recurring topic';
      const warning =
        !discordValue &&
        !emailValue &&
        !useTelegram &&
        !useTeams &&
        shouldShowManagerSlackChannelWarning({
          formValue: value,
          savedChannelId,
          warningChannelId,
          isDirty: isDirty[SLACK_DESTINATION_FIELD_AUTOMATION_IDS[field]],
        }) ? (
          <SlackChannelAccessWarning slackAppMention={slackAppMention} />
        ) : null;
      const error =
        fieldErrors[field] ??
        fieldErrors[discordField] ??
        fieldErrors[emailField] ??
        fieldErrors.suggesterUseTelegram ??
        fieldErrors.suggesterUseTeams;

      return (
        <BuiltInDestinationSetting
          summary={summary}
          warning={warning}
          error={
            error ? <p className="text-xs text-destructive">{error}</p> : null
          }
          picker={
            <AutomationDestinationPicker
              id={inputId}
              label="Destination"
              value={{
                provider: selectedProvider,
                mode:
                  selectedProvider === 'email' ? 'direct_message' : 'channel',
                channelId: selectedChannelId,
              }}
              availableProviders={destinationProviders}
              slackOptions={slackOptions}
              discordOptions={discordOptions}
              emailOptions={visibleEmailOptions}
              defaultSlackChannelId={managerSlackChannelId ?? ''}
              defaultDiscordChannelId={managerDiscordChannelId ?? ''}
              defaultEmailIdentityId={emailOptions[0]?.id ?? ''}
              fixedDestinationLabels={{
                ...(showTeamsOption
                  ? { teams: 'Uses the primary Teams conversation.' }
                  : {}),
                ...(showTelegramOption
                  ? { telegram: 'Uses the recurring Suggest Ideas topic.' }
                  : {}),
              }}
              allowDirectMessage={false}
              noneLabel="Default"
              noneDescription=""
              disabled={
                (slackChannelsQuery.isFetching ||
                  discordChannelsQuery.isFetching) &&
                selectedProvider === 'none'
              }
              onChange={(destination) => {
                setPendingDestinationProviders((current) => ({
                  ...current,
                  [field]: destination.provider,
                }));
                setFormState((prev) =>
                  prev
                    ? {
                        ...prev,
                        [field]:
                          destination.provider === 'slack'
                            ? destination.channelId
                            : '',
                        [discordField]:
                          destination.provider === 'discord'
                            ? destination.channelId
                            : '',
                        [emailField]:
                          destination.provider === 'email'
                            ? destination.channelId
                            : '',
                        ...(allowTelegram
                          ? {
                              suggesterUseTelegram:
                                destination.provider === 'telegram',
                            }
                          : {}),
                        ...(allowTeams
                          ? {
                              suggesterUseTeams:
                                destination.provider === 'teams',
                            }
                          : {}),
                      }
                    : prev,
                );
              }}
            />
          }
        />
      );
    },
    [
      buildSlackDestinationOptions,
      availableDestinationProviders,
      discordChannelsQuery.data?.channels,
      discordChannelsQuery.isFetching,
      fieldErrors,
      emailOptions,
      formState,
      isDirty,
      settingsQuery.data,
      slackAppMention,
      managerDiscordChannelId,
      managerSlackChannelId,
      pendingDestinationProviders,
      slackChannelsQuery.isFetching,
    ],
  );

  const iconEnabled = {
    callRoomoteViaEmoji: callRoomoteViaEmojiIsEnabled,
    channelAutoStart: channelAutoStartIsEnabled,
    managerChannel: managerChannelIsEnabled,
    managerStats: managerStatsIsEnabled,
    providerUsageLimit: providerUsageLimitIsEnabled,
    sentryTriage: sentryTriageIsEnabled,
    dependabotTriage: dependabotTriageIsEnabled,
    codeqlTriage: codeqlTriageIsEnabled,
    ...scheduleOnlyAutomationEnabledState,
    reviewer: reviewerIsEnabled,
    conflictResolver: conflictResolverIsEnabled,
    suggester: suggesterIsEnabled,
    announcer: announcerIsEnabled,
    platformIssueAlerts: isPlatformIssueAlertsEnabled(formState),
    releaseAnnouncements: isReleaseAnnouncementsEnabled(formState),
  } satisfies Record<AutomationId, boolean>;

  const resolvedDestinationLabel = (
    automationKey: keyof NonNullable<
      typeof settingsQuery.data
    >['resolvedDestinations'],
  ): string => {
    const destination = settingsQuery.data?.resolvedDestinations[automationKey];
    if (!destination) return 'No report destination';

    return `${getCommunicationProviderDisplayName(destination.provider)} ${destination.displayName ?? destination.channelId}`;
  };
  const scheduledSummary = (
    frequency: keyof typeof TRIGGERABLE_AUTOMATION_SCHEDULE_LABELS | undefined,
    destination?: string,
  ): string => {
    const schedule = frequency
      ? TRIGGERABLE_AUTOMATION_SCHEDULE_LABELS[frequency]
      : 'Off';
    return destination ? `${schedule} → ${destination}` : schedule;
  };
  const scheduleOnlySummaries = Object.fromEntries(
    SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST.map((automation) => {
      const definition = SCHEDULE_ONLY_AUTOMATION_UI_DEFINITIONS[automation.id];
      const frequency = formState?.[automation.frequencyField];
      const trigger =
        definition.control.kind === 'toggle'
          ? automation.id === 'issueFixer'
            ? 'Issue opened or reopened'
            : automation.id === 'mergeAnnouncer'
              ? 'Default-branch push'
              : 'CI failure event'
          : frequency && frequency !== 'off'
            ? TRIGGERABLE_AUTOMATION_SCHEDULE_LABELS[frequency]
            : 'Off';
      return [
        automation.id,
        `${definition.control.kind === 'toggle' && frequency === 'off' ? 'Off · ' : ''}${trigger} → ${
          automation.id === 'issueFixer'
            ? 'source control issue'
            : resolvedDestinationLabel(automation.automationKey)
        }`,
      ];
    }),
  ) as Record<ScheduleOnlyBackgroundAutomationId, string>;
  const automationSummaries = {
    callRoomoteViaEmoji: 'Emoji reaction → source thread',
    channelAutoStart: `${formState?.channelAutoStartChannels.length ?? 0} configured channel${formState?.channelAutoStartChannels.length === 1 ? '' : 's'} → Sessions`,
    managerChannel: managerChannelConfigured
      ? 'Default destination configured'
      : 'No default destination',
    managerStats: scheduledSummary(
      formState?.managerStatsFrequency,
      resolvedDestinationLabel('manager_stats'),
    ),
    providerUsageLimit: scheduledSummary(
      formState?.providerUsageLimitFrequency,
      resolvedDestinationLabel('provider_usage_limit'),
    ),
    sentryTriage: scheduledSummary(
      formState?.sentryTriageFrequency,
      resolvedDestinationLabel('sentry_triage'),
    ),
    dependabotTriage: scheduledSummary(
      formState?.dependabotTriageFrequency,
      resolvedDestinationLabel('dependabot_triage'),
    ),
    codeqlTriage: scheduledSummary(
      formState?.codeqlTriageFrequency,
      resolvedDestinationLabel('codeql_triage'),
    ),
    ...scheduleOnlySummaries,
    reviewer: 'Pull request events and manual runs → source control',
    conflictResolver: scheduledSummary(formState?.conflictResolverFrequency),
    suggester: scheduledSummary(
      formState?.suggesterFrequency,
      resolvedDestinationLabel('suggester'),
    ),
    announcer: scheduledSummary(
      formState?.announcerFrequency,
      resolvedDestinationLabel('announcer'),
    ),
    platformIssueAlerts: `Configuration errors → ${resolvedDestinationLabel('platform_issue_alerts')}`,
    releaseAnnouncements: `Installed updates → ${resolvedDestinationLabel('release_announcements')}`,
  } satisfies Record<AutomationId, string>;

  const normalizedAutomationSearch = automationSearch.trim().toLowerCase();
  const visibleBuiltInAutomations = new Set(
    Object.values(AUTOMATION_DEFINITIONS)
      .filter((automation) => automation.id !== 'managerChannel')
      .filter(
        (automation) =>
          !normalizedAutomationSearch ||
          [
            automation.label,
            automation.description,
            automationSummaries[automation.id],
            ...(automation.searchTerms ?? []),
          ]
            .join(' ')
            .toLowerCase()
            .includes(normalizedAutomationSearch),
      )
      .map((automation) => automation.id),
  );

  const isAutomationSaving = (automationId: AutomationId) =>
    updateMutation.isPending && savingAutomation === automationId;

  const isRunDisabled = (
    automationId: AutomationId,
    isEnabled: boolean,
    isBlocked = false,
  ) =>
    isAutomationRunDisabled({
      isEnabled,
      isDirty: isDirty[automationId],
      isSaving: isAutomationSaving(automationId),
      isTriggering: triggerMutation.isPending,
      isBlocked,
    });

  const getRunTooltip = (
    automationId: AutomationId,
    isEnabled: boolean,
    blockedReason?: string | null,
  ) =>
    getAutomationRunTooltip({
      isEnabled,
      isDirty: isDirty[automationId],
      isSaving: isAutomationSaving(automationId),
      blockedReason,
    });
  const sentryTriageBlockedReason = !sentryConnected
    ? 'Connect Sentry first'
    : null;
  const dependabotTriageBlockedReason = null;
  const codeqlTriageBlockedReason = null;
  const scheduleOnlyAutomationBlockedReasons = Object.fromEntries(
    SCHEDULE_ONLY_BACKGROUND_AUTOMATION_LIST.map((automation) => [
      automation.id,
      null,
    ]),
  ) as Record<ScheduleOnlyBackgroundAutomationId, string | null>;
  return (
    <div className="space-y-6 md:flex md:min-h-0 md:flex-1 md:flex-col md:gap-6 md:space-y-0">
      {hasInitialSettingsError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p className="text-sm">
            Could not load built-in automation settings.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Retry loading built-in automation settings"
            aria-busy={retryingInitialSettings || settingsQuery.isFetching}
            disabled={retryingInitialSettings || settingsQuery.isFetching}
            onClick={retryInitialSettings}
          >
            {retryingInitialSettings || settingsQuery.isFetching
              ? 'Retrying…'
              : 'Retry'}
          </Button>
        </div>
      ) : null}
      {!settingsQuery.isPending &&
      capabilities?.requiresSlackReconnect &&
      capabilities.missingScopes.length > 0 ? (
        <Alert>
          <AlertDescription className="space-y-3">
            <div className="flex items-center gap-3">
              <AlertCircle className="size-4" />
              <span>
                Your Slack installation is missing some permissions for
                automations to post their findings.
              </span>
              <Button
                size="sm"
                onClick={() => connectSlack.mutate()}
                disabled={connectSlack.isPending}
              >
                <Slack />
                {connectSlack.isPending ? 'Reconnecting...' : 'Reconnect Slack'}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      {fieldErrors.general ? (
        <Alert variant="destructive">
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          <AlertTitle>Unable to save settings</AlertTitle>
          <AlertDescription>{fieldErrors.general}</AlertDescription>
        </Alert>
      ) : null}

      {fieldErrors.managerSlackChannel || fieldErrors.managerDiscordChannel ? (
        <Alert variant="destructive">
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          <AlertTitle>Default destination required</AlertTitle>
          <AlertDescription>
            {fieldErrors.managerSlackChannel ??
              fieldErrors.managerDiscordChannel}
          </AlertDescription>
        </Alert>
      ) : null}

      <CustomAutomationsSection
        filter={automationFilter}
        search={automationSearch}
        onFilterChange={setAutomationFilter}
        onSearchChange={setAutomationSearch}
        toolbarLeading={
          <div className="flex flex-col gap-3 md:mr-auto">
            {toolbarLeading}
            <div id="managerChannel" className="scroll-mt-24">
              {hasInitialSettingsError ? null : settingsQuery.isPending ||
                !formState ? (
                <Skeleton className="h-5 w-64" />
              ) : (
                <AutomationDefaultDestinationSetting
                  value={{
                    provider: formState.defaultDestinationProvider,
                    mode: formState.defaultDestinationMode,
                    channelId: formState.defaultDestinationChannelId,
                  }}
                  savedValue={{
                    provider: savedState?.defaultDestinationProvider ?? 'none',
                    mode: savedState?.defaultDestinationMode ?? 'channel',
                    channelId: savedState?.defaultDestinationChannelId ?? '',
                  }}
                  savedOwner={
                    settingsQuery.data?.defaultDestinationOwner ?? null
                  }
                  error={
                    fieldErrors.managerSlackChannel ??
                    fieldErrors.managerDiscordChannel ??
                    fieldErrors.general
                  }
                  availableProviders={availableDestinationProviders}
                  slackOptions={buildSlackDestinationOptions(
                    formState.defaultDestinationProvider === 'slack'
                      ? formState.defaultDestinationChannelId
                      : null,
                  )}
                  discordOptions={defaultDestinationDiscordOptions}
                  emailOptions={buildEmailDestinationOptions(
                    formState.defaultDestinationProvider === 'email'
                      ? formState.defaultDestinationChannelId
                      : null,
                  )}
                  isDirty={isDirty.managerChannel}
                  isSaving={
                    updateMutation.isPending &&
                    savingAutomation === 'managerChannel'
                  }
                  onChange={(destination) =>
                    setFormState((prev) =>
                      prev
                        ? {
                            ...prev,
                            defaultDestinationProvider: destination.provider,
                            defaultDestinationMode: destination.mode,
                            defaultDestinationChannelId: destination.channelId,
                            managerSlackChannel:
                              destination.provider === 'slack' &&
                              destination.mode === 'channel'
                                ? destination.channelId
                                : '',
                            managerDiscordChannel:
                              destination.provider === 'discord' &&
                              destination.mode === 'channel'
                                ? destination.channelId
                                : '',
                          }
                        : prev,
                    )
                  }
                  onSave={(onSaved) => saveAgent('managerChannel', onSaved)}
                  onReset={() => resetAgent('managerChannel')}
                />
              )}
            </div>
          </div>
        }
      >
        {hasInitialSettingsError ? null : settingsQuery.isPending ||
          !formState ? (
          <LoadingSkeleton />
        ) : visibleBuiltInAutomations.size === 0 &&
          !(
            !automationSearch ||
            'vulnerability watch cve dependencies security'.includes(
              automationSearch.toLowerCase(),
            )
          ) ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">
            No built-in automations match your search.
          </p>
        ) : (
          <AutomationListContext.Provider
            value={{
              summaries: automationSummaries,
              pendingAutomation: togglingAutomation,
              onToggle: toggleAutomation,
            }}
          >
            {automationFilter !== 'custom' &&
            (!automationSearch ||
              'vulnerability watch cve dependencies security'.includes(
                automationSearch.toLowerCase(),
              )) ? (
              <VulnerabilityWatch name="Vulnerability watch" />
            ) : null}
            <AutomationCard
              automation={AUTOMATION_DEFINITIONS.callRoomoteViaEmoji}
              isAvailableMatch={visibleBuiltInAutomations.has(
                'callRoomoteViaEmoji',
              )}
              isOpen={openAutomationIds.has('callRoomoteViaEmoji')}
              onOpenChange={(open) =>
                setAutomationOpen('callRoomoteViaEmoji', open)
              }
              iconEnabled={iconEnabled.callRoomoteViaEmoji}
              footer={
                <AutomationFooter
                  isDirty={isDirty.callRoomoteViaEmoji}
                  isPending={
                    updateMutation.isPending &&
                    savingAutomation === 'callRoomoteViaEmoji'
                  }
                  onSave={() => saveAgent('callRoomoteViaEmoji')}
                  onReset={() => resetAgent('callRoomoteViaEmoji')}
                />
              }
            >
              <div className="space-y-5">
                <BuiltInToggleSetting
                  icon={Smile}
                  label="Emoji reactions"
                  enabled={formState.callRoomoteViaEmojiEnabled}
                  onChange={(callRoomoteViaEmojiEnabled) =>
                    setFormState((prev) =>
                      prev ? { ...prev, callRoomoteViaEmojiEnabled } : prev,
                    )
                  }
                />

                {callRoomoteViaEmojiIsEnabled ? (
                  <div className="space-y-5">
                    <div className="space-y-2">
                      <Label htmlFor="call-roomote-via-emoji-name">
                        Emoji name
                      </Label>
                      <Input
                        id="call-roomote-via-emoji-name"
                        value={formState.callRoomoteViaEmojiName}
                        onChange={(event) =>
                          setFormState((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  callRoomoteViaEmojiName: event.target.value,
                                }
                              : prev,
                          )
                        }
                        placeholder=":white_check_mark:"
                      />
                      <p className="text-xs text-muted-foreground">
                        Enter the reaction name, with or without surrounding
                        colons. Microsoft Teams supports its native Like, Heart,
                        Laugh, Surprised, Sad, and Angry reactions on messages
                        posted by Roomote.
                      </p>
                      {fieldErrors.callRoomoteViaEmojiName ? (
                        <p className="text-xs text-destructive">
                          {fieldErrors.callRoomoteViaEmojiName}
                        </p>
                      ) : null}
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="call-roomote-via-emoji-instructions">
                        Additional instructions
                      </Label>
                      <Textarea
                        id="call-roomote-via-emoji-instructions"
                        value={formState.callRoomoteViaEmojiInstructions}
                        onChange={(event) =>
                          setFormState((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  callRoomoteViaEmojiInstructions:
                                    event.target.value,
                                }
                              : prev,
                          )
                        }
                        rows={4}
                        placeholder={
                          'Optional guidance to add after "Act on this"'
                        }
                      />
                      {fieldErrors.callRoomoteViaEmojiInstructions ? (
                        <p className="text-xs text-destructive">
                          {fieldErrors.callRoomoteViaEmojiInstructions}
                        </p>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </AutomationCard>

            <AutomationCard
              automation={AUTOMATION_DEFINITIONS.releaseAnnouncements}
              isAvailableMatch={visibleBuiltInAutomations.has(
                'releaseAnnouncements',
              )}
              isOpen={openAutomationIds.has('releaseAnnouncements')}
              onOpenChange={(open) =>
                setAutomationOpen('releaseAnnouncements', open)
              }
              iconEnabled={iconEnabled.releaseAnnouncements}
              runAction={
                <BasicTooltip
                  content={getRunTooltip(
                    'releaseAnnouncements',
                    isReleaseAnnouncementsEnabled(formState),
                  )}
                >
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Run Announce Roomote Updates now"
                    onClick={() =>
                      triggerMutation.mutate({
                        automationKey: 'release_announcements',
                      })
                    }
                    disabled={isRunDisabled(
                      'releaseAnnouncements',
                      isReleaseAnnouncementsEnabled(formState),
                    )}
                  >
                    <Play />
                  </Button>
                </BasicTooltip>
              }
              footer={
                <AutomationFooter
                  isDirty={isDirty.releaseAnnouncements}
                  isPending={
                    updateMutation.isPending &&
                    savingAutomation === 'releaseAnnouncements'
                  }
                  onSave={() => saveAgent('releaseAnnouncements')}
                  onReset={() => resetAgent('releaseAnnouncements')}
                />
              }
            >
              <div className="space-y-5">
                <BuiltInDestinationSetting
                  summary={
                    formState.releaseAnnouncementsTargetProvider === 'none'
                      ? 'Default'
                      : formState.releaseAnnouncementsTargetProvider === 'email'
                        ? (buildEmailDestinationOptions(
                            formState.releaseAnnouncementsTargetChannelId,
                          ).find(
                            (option) =>
                              option.id ===
                              formState.releaseAnnouncementsTargetChannelId,
                          )?.label ?? 'Email')
                        : formState.releaseAnnouncementsTargetMode ===
                            'direct_message'
                          ? `${formState.releaseAnnouncementsTargetProvider} DM me`
                          : `${formState.releaseAnnouncementsTargetProvider} channel`
                  }
                  picker={
                    <AutomationDestinationPicker
                      id="release-announcements-destination"
                      label="Destination"
                      value={{
                        provider: formState.releaseAnnouncementsTargetProvider,
                        mode: formState.releaseAnnouncementsTargetMode,
                        channelId:
                          formState.releaseAnnouncementsTargetChannelId,
                      }}
                      availableProviders={availableDestinationProviders}
                      slackOptions={buildSlackDestinationOptions(
                        formState.releaseAnnouncementsTargetProvider === 'slack'
                          ? formState.releaseAnnouncementsTargetChannelId
                          : null,
                      )}
                      discordOptions={mergeAnnouncerDiscordOptions}
                      emailOptions={buildEmailDestinationOptions(
                        formState.releaseAnnouncementsTargetProvider === 'email'
                          ? formState.releaseAnnouncementsTargetChannelId
                          : null,
                      )}
                      defaultSlackChannelId={managerSlackChannelId ?? ''}
                      defaultDiscordChannelId={managerDiscordChannelId ?? ''}
                      defaultEmailIdentityId={emailOptions[0]?.id ?? ''}
                      noneLabel="Default"
                      noneDescription=""
                      onChange={(destination) =>
                        setFormState((previous) =>
                          previous
                            ? {
                                ...previous,
                                releaseAnnouncementsTargetProvider:
                                  destination.provider,
                                releaseAnnouncementsTargetMode:
                                  destination.mode,
                                releaseAnnouncementsTargetChannelId:
                                  destination.channelId,
                              }
                            : previous,
                        )
                      }
                    />
                  }
                />
              </div>
            </AutomationCard>

            <AutomationCard
              automation={AUTOMATION_DEFINITIONS.reviewer}
              isAvailableMatch={visibleBuiltInAutomations.has('reviewer')}
              isOpen={openAutomationIds.has('reviewer')}
              onOpenChange={(open) => setAutomationOpen('reviewer', open)}
              iconEnabled={iconEnabled.reviewer}
              footer={
                <AutomationFooter
                  isDirty={isDirty.reviewer}
                  isPending={
                    updateMutation.isPending && savingAutomation === 'reviewer'
                  }
                  onSave={() => saveAgent('reviewer')}
                  onReset={() => resetAgent('reviewer')}
                />
              }
            >
              <div className="space-y-5">
                <BuiltInToggleSetting
                  icon={GitPullRequest}
                  label="Review PRs"
                  enabled={formState.reviewerEnabled}
                  onChange={(reviewerEnabled) =>
                    setFormState((prev) =>
                      prev ? { ...prev, reviewerEnabled } : prev,
                    )
                  }
                />

                {reviewerIsEnabled ? (
                  <div className="space-y-6 pt-1">
                    <div className="flex items-start gap-2">
                      <Switch
                        className="mt-1"
                        checked={formState.reviewerReviewOnCommit}
                        onCheckedChange={(reviewerReviewOnCommit) =>
                          setFormState((prev) =>
                            prev ? { ...prev, reviewerReviewOnCommit } : prev,
                          )
                        }
                      />
                      <div className="space-y-1">
                        <p className="text-sm font-medium">
                          Automatically review new PRs and follow-up commits.
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Disable to only get reviews by asking @-mentioning{' '}
                          {PRODUCT_NAME}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-start gap-2">
                      <Switch
                        className="mt-1"
                        checked={formState.reviewerReviewDraftPrs}
                        onCheckedChange={(reviewerReviewDraftPrs) =>
                          setFormState((prev) =>
                            prev ? { ...prev, reviewerReviewDraftPrs } : prev,
                          )
                        }
                      />
                      <div className="space-y-1">
                        <p className="text-sm font-medium">Review draft PRs</p>
                        <p className="text-xs text-muted-foreground">
                          Turn off to only automatically review PRs marked as
                          ready (and save tokens)
                        </p>
                      </div>
                    </div>

                    <div className="flex items-start gap-2">
                      <Switch
                        className="mt-1"
                        aria-label={`Review PRs not created by ${PRODUCT_NAME}`}
                        checked={formState.reviewerReviewAllPullRequestAuthors}
                        onCheckedChange={(
                          reviewerReviewAllPullRequestAuthors,
                        ) =>
                          setFormState((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  reviewerReviewAllPullRequestAuthors,
                                }
                              : prev,
                          )
                        }
                      />
                      <div className="space-y-1">
                        <p className="text-sm font-medium">
                          Review PRs not created by {PRODUCT_NAME}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Include pull requests opened by people or others
                        </p>
                      </div>
                    </div>

                    <div className="flex items-start gap-2">
                      <Switch
                        className="mt-1"
                        aria-label="Publish review results as a GitHub check"
                        checked={formState.reviewerPublishGithubCheck}
                        onCheckedChange={(reviewerPublishGithubCheck) =>
                          setFormState((prev) =>
                            prev
                              ? { ...prev, reviewerPublishGithubCheck }
                              : prev,
                          )
                        }
                      />
                      <div className="space-y-1">
                        <p className="text-sm font-medium">
                          Publish review results as a GitHub check
                        </p>
                        <p className="text-xs text-muted-foreground">
                          GitHub branch protection or rulesets control whether
                          this check is required for merging.
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="reviewer-instructions">
                        Additional instructions
                      </Label>
                      <Textarea
                        id="reviewer-instructions"
                        value={formState.reviewerInstructions}
                        onChange={(event) =>
                          setFormState((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  reviewerInstructions: event.target.value,
                                }
                              : prev,
                          )
                        }
                        rows={4}
                        placeholder="Optional guidance for how to review code and report findings"
                      />
                      {fieldErrors.reviewerInstructions ? (
                        <p className="text-xs text-destructive">
                          {fieldErrors.reviewerInstructions}
                        </p>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </AutomationCard>

            {(
              [
                'issueFixer',
              ] as const satisfies readonly ScheduleOnlyBackgroundAutomationId[]
            ).map((automationId) => {
              const automation = SCHEDULE_ONLY_AUTOMATIONS_BY_ID[automationId];
              const automationUi =
                SCHEDULE_ONLY_AUTOMATION_UI_DEFINITIONS[automation.id];
              const frequency = formState[automation.frequencyField];
              const isEnabled =
                scheduleOnlyAutomationEnabledState[automation.id];
              const fieldId = `${automation.automationKey.replaceAll('_', '-')}-frequency`;

              return (
                <AutomationCard
                  key={automation.id}
                  automation={AUTOMATION_DEFINITIONS[automation.id]}
                  isAvailableMatch={visibleBuiltInAutomations.has(
                    automation.id,
                  )}
                  isOpen={openAutomationIds.has(automation.id)}
                  onOpenChange={(open) =>
                    setAutomationOpen(automation.id, open)
                  }
                  iconEnabled={iconEnabled[automation.id]}
                  debugSection={renderDebugRunsSection(automation.id)}
                  footer={
                    <AutomationFooter
                      isDirty={isDirty[automation.id]}
                      isPending={
                        updateMutation.isPending &&
                        savingAutomation === automation.id
                      }
                      onSave={() => saveAgent(automation.id)}
                      onReset={() => resetAgent(automation.id)}
                    />
                  }
                >
                  <ScheduleOnlyAutomationContent
                    automationLabel={automation.label}
                    control={
                      automationUi.control.kind === 'schedule'
                        ? {
                            ...automationUi.control,
                            scheduleOptions:
                              SCHEDULE_ONLY_AUTOMATION_FREQUENCY_OPTIONS,
                          }
                        : automationUi.control
                    }
                    details={automationUi.details}
                    frequency={frequency}
                    isEnabled={isEnabled}
                    disabled={false}
                    fieldId={fieldId}
                    onFrequencyChange={(nextFrequency) =>
                      setScheduleOnlyAutomationFrequency(
                        automation.id,
                        nextFrequency,
                      )
                    }
                  >
                    {automation.id === 'issueFixer' ? (
                      <div className="space-y-2">
                        <Label htmlFor="issue-fixer-instructions">
                          Additional instructions
                        </Label>
                        <Textarea
                          id="issue-fixer-instructions"
                          value={formState.issueFixerInstructions}
                          onChange={(event) =>
                            setFormState((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    issueFixerInstructions: event.target.value,
                                  }
                                : prev,
                            )
                          }
                          rows={4}
                          placeholder="Optional guidance for how to triage issues and write plans"
                        />
                        {fieldErrors.issueFixerInstructions ? (
                          <p className="text-xs text-destructive">
                            {fieldErrors.issueFixerInstructions}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </ScheduleOnlyAutomationContent>
                </AutomationCard>
              );
            })}

            <AutomationCard
              automation={AUTOMATION_DEFINITIONS.conflictResolver}
              isAvailableMatch={visibleBuiltInAutomations.has(
                'conflictResolver',
              )}
              isOpen={openAutomationIds.has('conflictResolver')}
              onOpenChange={(open) =>
                setAutomationOpen('conflictResolver', open)
              }
              iconEnabled={iconEnabled.conflictResolver}
              debugSection={renderDebugRunsSection('conflictResolver')}
              runAction={
                <BasicTooltip
                  content={getRunTooltip(
                    'conflictResolver',
                    conflictResolverIsEnabled,
                  )}
                >
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() =>
                      triggerMutation.mutate({
                        automationKey: 'conflict_resolver',
                      })
                    }
                    disabled={isRunDisabled(
                      'conflictResolver',
                      conflictResolverIsEnabled,
                    )}
                  >
                    <Play />
                  </Button>
                </BasicTooltip>
              }
              footer={
                <AutomationFooter
                  isDirty={isDirty.conflictResolver}
                  isPending={
                    updateMutation.isPending &&
                    savingAutomation === 'conflictResolver'
                  }
                  onSave={() => saveAgent('conflictResolver')}
                  onReset={() => resetAgent('conflictResolver')}
                />
              }
            >
              <div className="space-y-5">
                <BuiltInSelectSetting
                  icon={Calendar}
                  label="Schedule"
                  value={formState.conflictResolverFrequency}
                  summary={
                    CONFLICT_RESOLVER_FREQUENCY_OPTIONS.find(
                      (option) =>
                        option.value === formState.conflictResolverFrequency,
                    )?.label ?? formState.conflictResolverFrequency
                  }
                  options={CONFLICT_RESOLVER_FREQUENCY_OPTIONS}
                  id="conflict-resolver-frequency"
                  selectAriaLabel="Resolve PR Conflicts schedule"
                  onChange={(value) =>
                    setFormState((prev) =>
                      prev
                        ? { ...prev, conflictResolverFrequency: value }
                        : prev,
                    )
                  }
                />

                {conflictResolverIsEnabled ? (
                  <div className="space-y-5">
                    <div className="space-y-2">
                      <BuiltInSelectSetting
                        icon={CircleAlert}
                        label="PR age cap"
                        value={String(formState.conflictResolverMaxPrAgeDays)}
                        summary={
                          CONFLICT_RESOLVER_MAX_PR_AGE_OPTIONS.find(
                            (option) =>
                              option.value ===
                              formState.conflictResolverMaxPrAgeDays,
                          )?.label ??
                          String(formState.conflictResolverMaxPrAgeDays)
                        }
                        options={CONFLICT_RESOLVER_MAX_PR_AGE_OPTIONS.map(
                          (option) => ({
                            value: String(option.value),
                            label: option.label,
                          }),
                        )}
                        id="conflict-resolver-max-pr-age"
                        selectAriaLabel="Resolve PR Conflicts PR age cap"
                        onChange={(value) =>
                          setFormState((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  conflictResolverMaxPrAgeDays: Number(
                                    value,
                                  ) as ConflictResolverMaxPrAgeDays,
                                }
                              : prev,
                          )
                        }
                      />
                      <p className="text-xs text-muted-foreground md:max-w-120">
                        Sets the maximum PR age that Resolve PR Conflicts will
                        consider. Labeled PRs older than this are skipped.
                      </p>
                      {fieldErrors.conflictResolverMaxPrAgeDays ? (
                        <p className="text-xs text-destructive">
                          {fieldErrors.conflictResolverMaxPrAgeDays}
                        </p>
                      ) : null}
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="conflict-label">Auto-resolve label</Label>
                      <Input
                        id="conflict-label"
                        value={formState.conflictResolverLabel}
                        onChange={(event) =>
                          setFormState((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  conflictResolverLabel: event.target.value,
                                }
                              : prev,
                          )
                        }
                        placeholder="roomote:auto-resolve-conflicts"
                        className="max-w-80"
                      />
                      <p className="text-xs text-muted-foreground md:max-w-120">
                        Make sure this label exists in your repos. It will be
                        added automatically to all new agent PRs. Remove it
                        whenever you do not want conflicts resolved.
                      </p>
                      {fieldErrors.conflictResolverLabel ? (
                        <p className="text-xs text-destructive">
                          {fieldErrors.conflictResolverLabel}
                        </p>
                      ) : null}
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="conflict-resolver-instructions">
                        Additional instructions
                      </Label>
                      <Textarea
                        id="conflict-resolver-instructions"
                        value={formState.conflictResolverInstructions}
                        onChange={(event) =>
                          setFormState((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  conflictResolverInstructions:
                                    event.target.value,
                                }
                              : prev,
                          )
                        }
                        rows={4}
                        placeholder="Optional guidance for conflict resolution strategy and priorities"
                      />
                      {fieldErrors.conflictResolverInstructions ? (
                        <p className="text-xs text-destructive">
                          {fieldErrors.conflictResolverInstructions}
                        </p>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </AutomationCard>

            {(
              [
                'ciFailureTriage',
                'mergeAnnouncer',
              ] as const satisfies readonly ScheduleOnlyBackgroundAutomationId[]
            ).map((automationId) => {
              const automation = SCHEDULE_ONLY_AUTOMATIONS_BY_ID[automationId];
              const automationUi =
                SCHEDULE_ONLY_AUTOMATION_UI_DEFINITIONS[automation.id];
              const frequency = formState[automation.frequencyField];
              const isEnabled =
                scheduleOnlyAutomationEnabledState[automation.id];
              const blockedReason =
                scheduleOnlyAutomationBlockedReasons[automation.id];
              const fieldId = `${automation.automationKey.replaceAll('_', '-')}-frequency`;

              return (
                <AutomationCard
                  key={automation.id}
                  automation={AUTOMATION_DEFINITIONS[automation.id]}
                  isAvailableMatch={visibleBuiltInAutomations.has(
                    automation.id,
                  )}
                  isOpen={openAutomationIds.has(automation.id)}
                  onOpenChange={(open) =>
                    setAutomationOpen(automation.id, open)
                  }
                  iconEnabled={iconEnabled[automation.id]}
                  debugSection={renderDebugRunsSection(automation.id)}
                  runAction={
                    automation.id === 'ciFailureTriage' ? (
                      <BasicTooltip
                        content={getRunTooltip(
                          automation.id,
                          isEnabled,
                          blockedReason,
                        )}
                      >
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() =>
                            triggerMutation.mutate({
                              automationKey: automation.automationKey,
                            })
                          }
                          disabled={isRunDisabled(
                            automation.id,
                            isEnabled,
                            blockedReason != null,
                          )}
                        >
                          <Play />
                        </Button>
                      </BasicTooltip>
                    ) : undefined
                  }
                  footer={
                    <AutomationFooter
                      isDirty={isDirty[automation.id]}
                      isPending={
                        updateMutation.isPending &&
                        savingAutomation === automation.id
                      }
                      onSave={() => saveAgent(automation.id)}
                      onReset={() => resetAgent(automation.id)}
                    />
                  }
                >
                  <ScheduleOnlyAutomationContent
                    automationLabel={automation.label}
                    control={
                      automationUi.control.kind === 'schedule'
                        ? {
                            ...automationUi.control,
                            scheduleOptions:
                              SCHEDULE_ONLY_AUTOMATION_FREQUENCY_OPTIONS,
                          }
                        : automationUi.control
                    }
                    details={automationUi.details}
                    frequency={frequency}
                    isEnabled={isEnabled}
                    disabled={false}
                    fieldId={fieldId}
                    onFrequencyChange={(nextFrequency) =>
                      setScheduleOnlyAutomationFrequency(
                        automation.id,
                        nextFrequency,
                      )
                    }
                  >
                    {automation.id === 'mergeAnnouncer' ? (
                      <AutomationAdditionalRules
                        automationKey="merge_announcer"
                        value={formState.mergeAnnouncerAdditionalRules ?? ''}
                        onChange={(value) =>
                          setFormState((previous) =>
                            previous
                              ? {
                                  ...previous,
                                  mergeAnnouncerAdditionalRules: value,
                                }
                              : previous,
                          )
                        }
                        error={fieldErrors.mergeAnnouncerAdditionalRules}
                        globalDestination={
                          <AutomationDestinationPicker
                            id="merge-announcer-destination"
                            label="Post announcements to"
                            value={{
                              provider: formState.mergeAnnouncerTargetProvider,
                              mode: formState.mergeAnnouncerTargetMode,
                              channelId:
                                formState.mergeAnnouncerTargetChannelId,
                            }}
                            availableProviders={availableDestinationProviders}
                            slackOptions={buildSlackDestinationOptions(
                              formState.mergeAnnouncerTargetProvider === 'slack'
                                ? formState.mergeAnnouncerTargetChannelId
                                : null,
                            )}
                            discordOptions={mergeAnnouncerDiscordOptions}
                            emailOptions={buildEmailDestinationOptions(
                              formState.mergeAnnouncerTargetProvider === 'email'
                                ? formState.mergeAnnouncerTargetChannelId
                                : null,
                            )}
                            defaultSlackChannelId={managerSlackChannelId ?? ''}
                            defaultDiscordChannelId={
                              managerDiscordChannelId ?? ''
                            }
                            defaultEmailIdentityId={emailOptions[0]?.id ?? ''}
                            noneLabel="Default"
                            noneDescription="Uses the Manager Channel or primary conversation fallback."
                            onChange={(destination) =>
                              setFormState((previous) =>
                                previous
                                  ? {
                                      ...previous,
                                      mergeAnnouncerTargetProvider:
                                        destination.provider,
                                      mergeAnnouncerTargetMode:
                                        destination.mode,
                                      mergeAnnouncerTargetChannelId:
                                        destination.channelId,
                                    }
                                  : previous,
                              )
                            }
                          />
                        }
                      />
                    ) : (
                      <AutomationAdditionalRules
                        automationKey="ci_failure_triage"
                        value={formState.ciFailureTriageAdditionalRules ?? ''}
                        onChange={(value) =>
                          setFormState((previous) =>
                            previous
                              ? {
                                  ...previous,
                                  ciFailureTriageAdditionalRules: value,
                                }
                              : previous,
                          )
                        }
                        error={fieldErrors.ciFailureTriageAdditionalRules}
                        globalDestination={renderSlackDestinationField({
                          field: 'ciFailureTriageSlackChannel',
                          inputId: 'ciFailureTriage-slack-channel',
                          label: 'Post follow-up work to this Slack channel',
                          helperText:
                            'Choose where Roomote should post CI failure triage work.',
                          savedChannelId:
                            settingsQuery.data?.settings
                              .ciFailureTriageSlackChannelId ?? null,
                          savedDiscordChannelId:
                            settingsQuery.data?.settings
                              .ciFailureTriageDiscordChannelId ?? null,
                          warningChannelId:
                            slackChannelAccessWarnings.ciFailureTriageSlackChannel,
                        })}
                      />
                    )}
                  </ScheduleOnlyAutomationContent>
                </AutomationCard>
              );
            })}

            <ScheduledAutomationCard
              automation={AUTOMATION_DEFINITIONS.dependabotTriage}
              isAvailableMatch={visibleBuiltInAutomations.has(
                'dependabotTriage',
              )}
              isOpen={openAutomationIds.has('dependabotTriage')}
              onOpenChange={(open) =>
                setAutomationOpen('dependabotTriage', open)
              }
              iconEnabled={iconEnabled.dependabotTriage}
              debugSection={renderDebugRunsSection('dependabotTriage')}
              runTooltip={getRunTooltip(
                'dependabotTriage',
                dependabotTriageIsEnabled,
                dependabotTriageBlockedReason,
              )}
              runDisabled={isRunDisabled(
                'dependabotTriage',
                dependabotTriageIsEnabled,
                dependabotTriageBlockedReason != null,
              )}
              onRun={() =>
                triggerMutation.mutate({ automationKey: 'dependabot_triage' })
              }
              isDirty={isDirty.dependabotTriage}
              isPending={
                updateMutation.isPending &&
                savingAutomation === 'dependabotTriage'
              }
              onSave={() => saveAgent('dependabotTriage')}
              onReset={() => resetAgent('dependabotTriage')}
              frequency={formState.dependabotTriageFrequency}
              onFrequencyChange={(frequency) =>
                setFormState((prev) =>
                  prev
                    ? {
                        ...prev,
                        dependabotTriageFrequency: frequency,
                      }
                    : prev,
                )
              }
              scheduleOptions={
                SENTRY_TRIAGE_FREQUENCY_OPTIONS as Array<{
                  value: DependabotTriageFrequency;
                  label: string;
                }>
              }
              selectId="dependabot-triage-frequency"
              selectAriaLabel="Triage Dependabot Alerts schedule"
            >
              <div className="space-y-5">
                {dependabotTriageIsEnabled
                  ? renderSlackDestinationField({
                      field: 'dependabotTriageSlackChannel',
                      inputId: 'dependabot-triage-slack-channel',
                      label: 'Post follow-up work to this Slack channel',
                      helperText:
                        'Choose where Roomote should post actionable Dependabot follow-up work.',
                      savedChannelId:
                        settingsQuery.data?.settings
                          .dependabotTriageSlackChannelId ?? null,
                      savedDiscordChannelId:
                        settingsQuery.data?.settings
                          .dependabotTriageDiscordChannelId ?? null,
                      warningChannelId:
                        slackChannelAccessWarnings.dependabotTriageSlackChannel,
                    })
                  : null}
              </div>
            </ScheduledAutomationCard>

            <ScheduledAutomationCard
              automation={AUTOMATION_DEFINITIONS.codeqlTriage}
              isAvailableMatch={visibleBuiltInAutomations.has('codeqlTriage')}
              isOpen={openAutomationIds.has('codeqlTriage')}
              onOpenChange={(open) => setAutomationOpen('codeqlTriage', open)}
              iconEnabled={iconEnabled.codeqlTriage}
              debugSection={renderDebugRunsSection('codeqlTriage')}
              runTooltip={getRunTooltip(
                'codeqlTriage',
                codeqlTriageIsEnabled,
                codeqlTriageBlockedReason,
              )}
              runDisabled={isRunDisabled(
                'codeqlTriage',
                codeqlTriageIsEnabled,
                codeqlTriageBlockedReason != null,
              )}
              onRun={() =>
                triggerMutation.mutate({ automationKey: 'codeql_triage' })
              }
              isDirty={isDirty.codeqlTriage}
              isPending={
                updateMutation.isPending && savingAutomation === 'codeqlTriage'
              }
              onSave={() => saveAgent('codeqlTriage')}
              onReset={() => resetAgent('codeqlTriage')}
              frequency={formState.codeqlTriageFrequency}
              onFrequencyChange={(frequency) =>
                setFormState((prev) =>
                  prev
                    ? {
                        ...prev,
                        codeqlTriageFrequency: frequency,
                      }
                    : prev,
                )
              }
              scheduleOptions={
                SENTRY_TRIAGE_FREQUENCY_OPTIONS as Array<{
                  value: CodeqlTriageFrequency;
                  label: string;
                }>
              }
              selectId="codeql-triage-frequency"
              selectAriaLabel="Triage CodeQL Alerts schedule"
            >
              <div className="space-y-5">
                {codeqlTriageIsEnabled
                  ? renderSlackDestinationField({
                      field: 'codeqlTriageSlackChannel',
                      inputId: 'codeql-triage-slack-channel',
                      label: 'Post follow-up work to this Slack channel',
                      helperText:
                        'Choose where Roomote should post actionable CodeQL follow-up work.',
                      savedChannelId:
                        settingsQuery.data?.settings
                          .codeqlTriageSlackChannelId ?? null,
                      savedDiscordChannelId:
                        settingsQuery.data?.settings
                          .codeqlTriageDiscordChannelId ?? null,
                      warningChannelId:
                        slackChannelAccessWarnings.codeqlTriageSlackChannel,
                    })
                  : null}
              </div>
            </ScheduledAutomationCard>

            {(
              [
                'codeQualityAuditor',
                'securityAuditor',
              ] as const satisfies readonly ScheduleOnlyBackgroundAutomationId[]
            ).map((automationId) => {
              const automation = SCHEDULE_ONLY_AUTOMATIONS_BY_ID[automationId];
              const automationUi =
                SCHEDULE_ONLY_AUTOMATION_UI_DEFINITIONS[automation.id];
              const frequency = formState[automation.frequencyField];
              const isEnabled =
                scheduleOnlyAutomationEnabledState[automation.id];
              const blockedReason =
                scheduleOnlyAutomationBlockedReasons[automation.id];
              const fieldId = `${automation.automationKey.replaceAll('_', '-')}-frequency`;

              return (
                <AutomationCard
                  key={automation.id}
                  automation={AUTOMATION_DEFINITIONS[automation.id]}
                  isAvailableMatch={visibleBuiltInAutomations.has(
                    automation.id,
                  )}
                  isOpen={openAutomationIds.has(automation.id)}
                  onOpenChange={(open) =>
                    setAutomationOpen(automation.id, open)
                  }
                  iconEnabled={iconEnabled[automation.id]}
                  debugSection={renderDebugRunsSection(automation.id)}
                  runAction={
                    <BasicTooltip
                      content={getRunTooltip(
                        automation.id,
                        isEnabled,
                        blockedReason,
                      )}
                    >
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() =>
                          triggerMutation.mutate({
                            automationKey: automation.automationKey,
                          })
                        }
                        disabled={isRunDisabled(
                          automation.id,
                          isEnabled,
                          blockedReason != null,
                        )}
                      >
                        <Play />
                      </Button>
                    </BasicTooltip>
                  }
                  footer={
                    <AutomationFooter
                      isDirty={isDirty[automation.id]}
                      isPending={
                        updateMutation.isPending &&
                        savingAutomation === automation.id
                      }
                      onSave={() => saveAgent(automation.id)}
                      onReset={() => resetAgent(automation.id)}
                    />
                  }
                >
                  <ScheduleOnlyAutomationContent
                    automationLabel={automation.label}
                    control={
                      automationUi.control.kind === 'schedule'
                        ? {
                            ...automationUi.control,
                            scheduleOptions:
                              SCHEDULE_ONLY_AUTOMATION_FREQUENCY_OPTIONS,
                          }
                        : automationUi.control
                    }
                    details={automationUi.details}
                    frequency={frequency}
                    isEnabled={isEnabled}
                    disabled={false}
                    fieldId={fieldId}
                    onFrequencyChange={(nextFrequency) =>
                      setScheduleOnlyAutomationFrequency(
                        automation.id,
                        nextFrequency,
                      )
                    }
                  >
                    <AutomationAdditionalRules
                      automationKey={automation.automationKey}
                      value={
                        automation.id === 'securityAuditor'
                          ? (formState.securityAuditorAdditionalRules ?? '')
                          : (formState.codeQualityAuditorAdditionalRules ?? '')
                      }
                      onChange={(value) =>
                        setFormState((previous) =>
                          previous
                            ? automation.id === 'securityAuditor'
                              ? {
                                  ...previous,
                                  securityAuditorAdditionalRules: value,
                                }
                              : {
                                  ...previous,
                                  codeQualityAuditorAdditionalRules: value,
                                }
                            : previous,
                        )
                      }
                      error={
                        automation.id === 'securityAuditor'
                          ? fieldErrors.securityAuditorAdditionalRules
                          : fieldErrors.codeQualityAuditorAdditionalRules
                      }
                      globalDestination={renderSlackDestinationField({
                        field:
                          automation.id === 'securityAuditor'
                            ? 'securityAuditorSlackChannel'
                            : automation.id === 'codeQualityAuditor'
                              ? 'codeQualityAuditorSlackChannel'
                              : 'ciFailureTriageSlackChannel',
                        inputId: `${automation.id}-slack-channel`,
                        label: 'Post follow-up work to this Slack channel',
                        helperText:
                          automation.id === 'ciFailureTriage'
                            ? 'Choose where Roomote should post CI failure triage work.'
                            : 'Choose where Roomote should post actionable follow-up work.',
                        savedChannelId:
                          automation.id === 'securityAuditor'
                            ? (settingsQuery.data?.settings
                                .securityAuditorSlackChannelId ?? null)
                            : automation.id === 'codeQualityAuditor'
                              ? (settingsQuery.data?.settings
                                  .codeQualityAuditorSlackChannelId ?? null)
                              : (settingsQuery.data?.settings
                                  .ciFailureTriageSlackChannelId ?? null),
                        savedDiscordChannelId:
                          automation.id === 'securityAuditor'
                            ? (settingsQuery.data?.settings
                                .securityAuditorDiscordChannelId ?? null)
                            : automation.id === 'codeQualityAuditor'
                              ? (settingsQuery.data?.settings
                                  .codeQualityAuditorDiscordChannelId ?? null)
                              : (settingsQuery.data?.settings
                                  .ciFailureTriageDiscordChannelId ?? null),
                        warningChannelId:
                          automation.id === 'securityAuditor'
                            ? slackChannelAccessWarnings.securityAuditorSlackChannel
                            : automation.id === 'codeQualityAuditor'
                              ? slackChannelAccessWarnings.codeQualityAuditorSlackChannel
                              : slackChannelAccessWarnings.ciFailureTriageSlackChannel,
                      })}
                    />
                  </ScheduleOnlyAutomationContent>
                </AutomationCard>
              );
            })}

            <AutomationCard
              automation={AUTOMATION_DEFINITIONS.channelAutoStart}
              isAvailableMatch={visibleBuiltInAutomations.has(
                'channelAutoStart',
              )}
              isOpen={openAutomationIds.has('channelAutoStart')}
              onOpenChange={(open) =>
                setAutomationOpen('channelAutoStart', open)
              }
              iconEnabled={iconEnabled.channelAutoStart}
              footer={
                <AutomationFooter
                  isDirty={isDirty.channelAutoStart}
                  isPending={
                    updateMutation.isPending &&
                    savingAutomation === 'channelAutoStart'
                  }
                  onSave={() => saveAgent('channelAutoStart')}
                  onReset={() => resetAgent('channelAutoStart')}
                />
              }
            >
              <ChannelAutoStartEditor
                slackAppMention={slackAppMention}
                rows={formState.channelAutoStartChannels}
                launchModeOptions={channelAutoStartLaunchModeOptions}
                showLaunchModePicker={showChannelAutoStartLaunchModePicker}
                availableTemplates={availableAutoRespondChannelTemplates}
                isEnabled={channelAutoStartIsEnabled}
                discordConnected={discordConnected}
                discordChannelOptions={channelAutoStartDiscordOptions}
                warning={
                  showChannelAutoStartSlackChannelWarning ? (
                    <SlackChannelAccessWarning
                      slackAppMention={slackAppMention}
                    />
                  ) : undefined
                }
                channelFieldError={fieldErrors.channelAutoStartSlackChannels}
                discordChannelFieldError={
                  fieldErrors.channelAutoStartDiscordChannels
                }
                instructionsFieldError={
                  fieldErrors.channelAutoStartInstructions
                }
                onRowsChange={(rows) =>
                  setFormState((prev) =>
                    prev
                      ? {
                          ...prev,
                          channelAutoStartChannels: rows,
                        }
                      : prev,
                  )
                }
              />
            </AutomationCard>

            <AutomationCard
              automation={AUTOMATION_DEFINITIONS.managerStats}
              isAvailableMatch={visibleBuiltInAutomations.has('managerStats')}
              isOpen={openAutomationIds.has('managerStats')}
              onOpenChange={(open) => setAutomationOpen('managerStats', open)}
              iconEnabled={iconEnabled.managerStats}
              debugSection={renderDebugRunsSection('managerStats')}
              footer={
                <AutomationFooter
                  isDirty={isDirty.managerStats}
                  isPending={
                    updateMutation.isPending &&
                    savingAutomation === 'managerStats'
                  }
                  onSave={() => saveAgent('managerStats')}
                  onReset={() => resetAgent('managerStats')}
                />
              }
            >
              <div className="space-y-5">
                <BuiltInSelectSetting
                  icon={Calendar}
                  label="Schedule"
                  value={formState.managerStatsFrequency}
                  summary={
                    MANAGER_STATS_FREQUENCY_OPTIONS.find(
                      (option) =>
                        option.value === formState.managerStatsFrequency,
                    )?.label ?? formState.managerStatsFrequency
                  }
                  options={MANAGER_STATS_FREQUENCY_OPTIONS}
                  id="manager-stats-frequency"
                  selectAriaLabel="Manager Stats schedule"
                  onChange={(value) =>
                    setFormState((prev) =>
                      prev ? { ...prev, managerStatsFrequency: value } : prev,
                    )
                  }
                />

                {managerStatsIsEnabled ? (
                  <div className="space-y-5">
                    {renderSlackDestinationField({
                      field: 'managerStatsSlackChannel',
                      inputId: 'manager-stats-slack-channel',
                      label: 'Post summaries to this Slack channel',
                      helperText:
                        'Choose where Roomote should post the Friday manager digest.',
                      savedChannelId:
                        settingsQuery.data?.settings
                          .managerStatsSlackChannelId ?? null,
                      savedDiscordChannelId:
                        settingsQuery.data?.settings
                          .managerStatsDiscordChannelId ?? null,
                      warningChannelId:
                        slackChannelAccessWarnings.managerStatsSlackChannel,
                    })}
                  </div>
                ) : null}
              </div>
            </AutomationCard>

            <AutomationCard
              automation={AUTOMATION_DEFINITIONS.providerUsageLimit}
              isAvailableMatch={visibleBuiltInAutomations.has(
                'providerUsageLimit',
              )}
              isOpen={openAutomationIds.has('providerUsageLimit')}
              onOpenChange={(open) =>
                setAutomationOpen('providerUsageLimit', open)
              }
              iconEnabled={iconEnabled.providerUsageLimit}
              debugSection={renderDebugRunsSection('providerUsageLimit')}
              runAction={
                <BasicTooltip
                  content={getRunTooltip(
                    'providerUsageLimit',
                    providerUsageLimitIsEnabled,
                  )}
                >
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Run ${AUTOMATION_DEFINITIONS.providerUsageLimit.label} now`}
                    onClick={() =>
                      triggerMutation.mutate({
                        automationKey: 'provider_usage_limit',
                      })
                    }
                    disabled={isRunDisabled(
                      'providerUsageLimit',
                      providerUsageLimitIsEnabled,
                    )}
                  >
                    <Play />
                  </Button>
                </BasicTooltip>
              }
              footer={
                <AutomationFooter
                  isDirty={isDirty.providerUsageLimit}
                  isPending={
                    updateMutation.isPending &&
                    savingAutomation === 'providerUsageLimit'
                  }
                  onSave={() => saveAgent('providerUsageLimit')}
                  onReset={() => resetAgent('providerUsageLimit')}
                />
              }
            >
              <div className="space-y-5">
                <BuiltInSelectSetting
                  icon={Calendar}
                  label="Schedule"
                  value={formState.providerUsageLimitFrequency}
                  summary={
                    PROVIDER_USAGE_LIMIT_FREQUENCY_OPTIONS.find(
                      (option) =>
                        option.value === formState.providerUsageLimitFrequency,
                    )?.label ?? formState.providerUsageLimitFrequency
                  }
                  options={PROVIDER_USAGE_LIMIT_FREQUENCY_OPTIONS}
                  id="provider-usage-limit-frequency"
                  selectAriaLabel="Inference Provider Usage Alerts schedule"
                  onChange={(value) =>
                    setFormState((prev) =>
                      prev
                        ? { ...prev, providerUsageLimitFrequency: value }
                        : prev,
                    )
                  }
                />

                {providerUsageLimitIsEnabled ? (
                  <div className="space-y-5">
                    {renderSlackDestinationField({
                      field: 'providerUsageLimitSlackChannel',
                      inputId: 'provider-usage-limit-slack-channel',
                      label: 'Post alerts to this Slack channel',
                      helperText:
                        'Choose where Roomote should post provider usage warnings.',
                      savedChannelId:
                        settingsQuery.data?.settings
                          .providerUsageLimitSlackChannelId ?? null,
                      savedDiscordChannelId:
                        settingsQuery.data?.settings
                          .providerUsageLimitDiscordChannelId ?? null,
                      warningChannelId:
                        slackChannelAccessWarnings.providerUsageLimitSlackChannel,
                    })}

                    <div className="space-y-3 md:max-w-md">
                      <div className="flex items-center justify-between gap-4">
                        <Label htmlFor="provider-usage-limit-threshold">
                          Alert threshold
                        </Label>
                        <span className="text-sm font-medium tabular-nums">
                          {formState.providerUsageLimitThreshold}%
                        </span>
                      </div>
                      <Slider
                        id="provider-usage-limit-threshold"
                        min={5}
                        max={95}
                        step={5}
                        value={[formState.providerUsageLimitThreshold]}
                        onValueChange={([threshold]) => {
                          if (threshold === undefined) return;
                          setFormState((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  providerUsageLimitThreshold: threshold,
                                }
                              : prev,
                          );
                        }}
                        aria-label="Provider usage alert threshold"
                      />
                      <p className="text-xs text-muted-foreground">
                        Alert when a provider reaches this percentage of its
                        reported quota. Scheduled checks run hourly and send one
                        alert per quota cycle, plus a critical alert at 100%.
                      </p>
                    </div>
                  </div>
                ) : null}
              </div>
            </AutomationCard>

            <AutomationCard
              automation={AUTOMATION_DEFINITIONS.sentryTriage}
              isAvailableMatch={visibleBuiltInAutomations.has('sentryTriage')}
              isOpen={openAutomationIds.has('sentryTriage')}
              onOpenChange={(open) => setAutomationOpen('sentryTriage', open)}
              iconEnabled={iconEnabled.sentryTriage}
              debugSection={renderDebugRunsSection('sentryTriage')}
              runAction={
                <BasicTooltip
                  content={getRunTooltip(
                    'sentryTriage',
                    sentryTriageIsEnabled,
                    sentryTriageBlockedReason,
                  )}
                >
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() =>
                      triggerMutation.mutate({
                        automationKey: 'sentry_triage',
                      })
                    }
                    disabled={isRunDisabled(
                      'sentryTriage',
                      sentryTriageIsEnabled,
                      sentryTriageBlockedReason != null,
                    )}
                  >
                    <Play />
                  </Button>
                </BasicTooltip>
              }
              footer={
                <AutomationFooter
                  isDirty={isDirty.sentryTriage}
                  isPending={
                    updateMutation.isPending &&
                    savingAutomation === 'sentryTriage'
                  }
                  saveDisabled={sentryTriageSaveDisabled}
                  onSave={() => saveAgent('sentryTriage')}
                  onReset={() => resetAgent('sentryTriage')}
                />
              }
            >
              <div className="space-y-5">
                <BuiltInSelectSetting
                  icon={Calendar}
                  label="Schedule"
                  value={formState.sentryTriageFrequency}
                  summary={
                    SENTRY_TRIAGE_FREQUENCY_OPTIONS.find(
                      (option) =>
                        option.value === formState.sentryTriageFrequency,
                    )?.label ?? formState.sentryTriageFrequency
                  }
                  options={SENTRY_TRIAGE_FREQUENCY_OPTIONS.map((option) => ({
                    ...option,
                    disabled: !canSelectSentryTriageFrequency({
                      sentryConnected,
                      frequency: option.value,
                    }),
                  }))}
                  id="sentry-triage-frequency"
                  selectAriaLabel="Triage Sentry Issues schedule"
                  onChange={(value) => {
                    if (
                      !canSelectSentryTriageFrequency({
                        sentryConnected,
                        frequency: value,
                      })
                    ) {
                      toast.error(
                        'Configure Sentry on the Integrations page before enabling Triage Sentry Issues.',
                      );
                      return false;
                    }
                    setFormState((prev) =>
                      prev ? { ...prev, sentryTriageFrequency: value } : prev,
                    );
                  }}
                />

                {!sentryConnected ? (
                  <Alert variant="light" className="md:max-w-160">
                    <AlertCircle className="mt-0.5 size-4 shrink-0" />
                    <AlertTitle>Connect Sentry first</AlertTitle>
                    <AlertDescription>
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                        <span>
                          Connect the workspace Sentry integration before
                          enabling scheduled Sentry triage.
                        </span>
                        <Button asChild size="sm" variant="outline">
                          <a
                            href={`${SETTINGS_PATHS.integrations}?highlight=sentry-mcp`}
                          >
                            Configure Sentry
                          </a>
                        </Button>
                      </div>
                    </AlertDescription>
                  </Alert>
                ) : null}

                {sentryTriageIsEnabled ? (
                  <div className="space-y-5">
                    {renderSlackDestinationField({
                      field: 'sentryTriageSlackChannel',
                      inputId: 'sentry-triage-slack-channel',
                      label: 'Post follow-up work to this Slack channel',
                      helperText:
                        'Choose where Roomote should post actionable Sentry follow-up work.',
                      savedChannelId:
                        settingsQuery.data?.settings
                          .sentryTriageSlackChannelId ?? null,
                      savedDiscordChannelId:
                        settingsQuery.data?.settings
                          .sentryTriageDiscordChannelId ?? null,
                      warningChannelId:
                        slackChannelAccessWarnings.sentryTriageSlackChannel,
                    })}

                    <p className="text-xs text-muted-foreground md:max-w-160">
                      Requires Sentry to be configured on the Integrations page.
                    </p>

                    <div className="space-y-2">
                      <Label htmlFor="sentry-triage-projects">
                        Project slugs
                      </Label>
                      <Textarea
                        id="sentry-triage-projects"
                        value={formState.sentryTriageProjectSlugs}
                        onChange={(event) =>
                          setFormState((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  sentryTriageProjectSlugs: event.target.value,
                                }
                              : prev,
                          )
                        }
                        rows={3}
                        placeholder="Optional, one Sentry project slug per line"
                      />
                      <p className="text-xs text-muted-foreground md:max-w-160">
                        Leave blank to scan all projects available to the Sentry
                        token.
                      </p>
                      {fieldErrors.sentryTriageProjectSlugs ? (
                        <p className="text-xs text-destructive">
                          {fieldErrors.sentryTriageProjectSlugs}
                        </p>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </AutomationCard>

            <AutomationCard
              automation={AUTOMATION_DEFINITIONS.suggester}
              isAvailableMatch={visibleBuiltInAutomations.has('suggester')}
              isOpen={openAutomationIds.has('suggester')}
              onOpenChange={(open) => setAutomationOpen('suggester', open)}
              iconEnabled={iconEnabled.suggester}
              debugSection={renderDebugRunsSection('suggester')}
              runAction={
                <BasicTooltip
                  content={getRunTooltip('suggester', suggesterIsEnabled)}
                >
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() =>
                      triggerMutation.mutate({ automationKey: 'suggester' })
                    }
                    disabled={isRunDisabled('suggester', suggesterIsEnabled)}
                  >
                    <Play />
                  </Button>
                </BasicTooltip>
              }
              footer={
                <AutomationFooter
                  isDirty={isDirty.suggester}
                  isPending={
                    updateMutation.isPending && savingAutomation === 'suggester'
                  }
                  onSave={() => saveAgent('suggester')}
                  onReset={() => resetAgent('suggester')}
                />
              }
            >
              <div className="space-y-5">
                <BuiltInSelectSetting
                  icon={Calendar}
                  label="Schedule"
                  value={formState.suggesterFrequency}
                  summary={
                    SUGGESTER_FREQUENCY_OPTIONS.find(
                      (option) => option.value === formState.suggesterFrequency,
                    )?.label ?? formState.suggesterFrequency
                  }
                  options={SUGGESTER_FREQUENCY_OPTIONS}
                  id="suggester-frequency"
                  selectAriaLabel="Suggest Ideas schedule"
                  onChange={(value) =>
                    setFormState((prev) =>
                      prev ? { ...prev, suggesterFrequency: value } : prev,
                    )
                  }
                />

                {suggesterIsEnabled ? (
                  <div className="space-y-5">
                    <>
                      <AutomationAdditionalRules
                        automationKey="suggester"
                        value={formState.suggesterAdditionalRules ?? ''}
                        onChange={(value) =>
                          setFormState((previous) =>
                            previous
                              ? { ...previous, suggesterAdditionalRules: value }
                              : previous,
                          )
                        }
                        error={fieldErrors.suggesterAdditionalRules}
                        globalDestination={renderSlackDestinationField({
                          field: 'suggesterSlackChannel',
                          inputId: 'suggester-slack-channel',
                          label: 'Post suggestions to this Slack channel',
                          helperText:
                            'Choose where Roomote should post its suggestion digests.',
                          savedChannelId:
                            settingsQuery.data?.settings
                              .suggesterSlackChannelId ?? null,
                          savedDiscordChannelId:
                            settingsQuery.data?.settings
                              .suggesterDiscordChannelId ?? null,
                          warningChannelId:
                            slackChannelAccessWarnings.suggesterSlackChannel,
                          allowTelegram: true,
                          savedTelegramSelected: Boolean(
                            settingsQuery.data?.settings
                              .suggesterTelegramChatId,
                          ),
                          allowTeams: true,
                          savedTeamsSelected: Boolean(
                            settingsQuery.data?.settings
                              .suggesterTeamsChannelId,
                          ),
                        })}
                      />

                      <div className="space-y-2">
                        <Label htmlFor="suggester-instructions">
                          Additional instructions
                        </Label>
                        <Textarea
                          id="suggester-instructions"
                          value={formState.suggesterInstructions}
                          onChange={(event) =>
                            setFormState((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    suggesterInstructions: event.target.value,
                                  }
                                : prev,
                            )
                          }
                          rows={4}
                          placeholder="Optional guidance for which ideas to prioritize or avoid"
                        />
                        {fieldErrors.suggesterInstructions ? (
                          <p className="text-xs text-destructive">
                            {fieldErrors.suggesterInstructions}
                          </p>
                        ) : null}
                      </div>
                    </>
                  </div>
                ) : null}
              </div>
            </AutomationCard>

            <AutomationCard
              automation={AUTOMATION_DEFINITIONS.announcer}
              isAvailableMatch={visibleBuiltInAutomations.has('announcer')}
              isOpen={openAutomationIds.has('announcer')}
              onOpenChange={(open) => setAutomationOpen('announcer', open)}
              iconEnabled={iconEnabled.announcer}
              debugSection={renderDebugRunsSection('announcer')}
              runAction={
                <BasicTooltip
                  content={getRunTooltip('announcer', announcerIsEnabled)}
                >
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() =>
                      triggerMutation.mutate({ automationKey: 'announcer' })
                    }
                    disabled={isRunDisabled('announcer', announcerIsEnabled)}
                  >
                    <Play />
                  </Button>
                </BasicTooltip>
              }
              footer={
                <AutomationFooter
                  isDirty={isDirty.announcer}
                  isPending={
                    updateMutation.isPending && savingAutomation === 'announcer'
                  }
                  onSave={() => saveAgent('announcer')}
                  onReset={() => resetAgent('announcer')}
                />
              }
            >
              <div className="space-y-5">
                <BuiltInSelectSetting
                  icon={Calendar}
                  label="Schedule"
                  value={formState.announcerFrequency}
                  summary={
                    ANNOUNCER_FREQUENCY_OPTIONS.find(
                      (option) => option.value === formState.announcerFrequency,
                    )?.label ?? formState.announcerFrequency
                  }
                  options={ANNOUNCER_FREQUENCY_OPTIONS}
                  id="announcer-frequency"
                  selectAriaLabel="Summarize Merged PRs schedule"
                  onChange={(value) =>
                    setFormState((prev) =>
                      prev ? { ...prev, announcerFrequency: value } : prev,
                    )
                  }
                />

                {announcerIsEnabled ? (
                  <div className="space-y-5">
                    <AutomationAdditionalRules
                      automationKey="announcer"
                      value={formState.announcerAdditionalRules ?? ''}
                      onChange={(value) =>
                        setFormState((previous) =>
                          previous
                            ? { ...previous, announcerAdditionalRules: value }
                            : previous,
                        )
                      }
                      error={fieldErrors.announcerAdditionalRules}
                      globalDestination={renderSlackDestinationField({
                        field: 'announcerSlackChannel',
                        inputId: 'announcer-slack-channel',
                        label: 'Post summaries to this Slack channel',
                        helperText:
                          'Choose where Roomote should post merged-PR summaries.',
                        savedChannelId:
                          settingsQuery.data?.settings
                            .announcerSlackChannelId ?? null,
                        savedDiscordChannelId:
                          settingsQuery.data?.settings
                            .announcerDiscordChannelId ?? null,
                        warningChannelId:
                          slackChannelAccessWarnings.announcerSlackChannel,
                      })}
                    />

                    <div className="space-y-2">
                      <Label htmlFor="announcer-instructions">
                        Additional instructions
                      </Label>
                      <Textarea
                        id="announcer-instructions"
                        value={formState.announcerInstructions}
                        onChange={(event) =>
                          setFormState((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  announcerInstructions: event.target.value,
                                }
                              : prev,
                          )
                        }
                        rows={4}
                        placeholder="Optional guidance for summary tone and focus"
                      />
                      {fieldErrors.announcerInstructions ? (
                        <p className="text-xs text-destructive">
                          {fieldErrors.announcerInstructions}
                        </p>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </AutomationCard>

            <AutomationCard
              automation={AUTOMATION_DEFINITIONS.platformIssueAlerts}
              isAvailableMatch={visibleBuiltInAutomations.has(
                'platformIssueAlerts',
              )}
              isOpen={openAutomationIds.has('platformIssueAlerts')}
              onOpenChange={(open) =>
                setAutomationOpen('platformIssueAlerts', open)
              }
              iconEnabled={iconEnabled.platformIssueAlerts}
              footer={
                <AutomationFooter
                  isDirty={isDirty.platformIssueAlerts}
                  isPending={
                    updateMutation.isPending &&
                    savingAutomation === 'platformIssueAlerts'
                  }
                  onSave={() => saveAgent('platformIssueAlerts')}
                  onReset={() => resetAgent('platformIssueAlerts')}
                />
              }
            >
              <div className="space-y-5">
                <BuiltInToggleSetting
                  icon={BellElectric}
                  label="Configuration alerts"
                  enabled={formState?.platformIssueAlertsEnabled ?? true}
                  onChange={(enabled) =>
                    setFormState((prev) =>
                      prev
                        ? { ...prev, platformIssueAlertsEnabled: enabled }
                        : prev,
                    )
                  }
                />
                {renderSlackDestinationField({
                  field: 'platformIssueSlackChannel',
                  inputId: 'platform-issue-slack-channel',
                  label: 'Post alerts to this Slack channel',
                  helperText:
                    'Choose where Roomote should post configuration issues. Leave empty to use the Manager Channel, then direct-message deployment admins.',
                  reportsToFallbackText:
                    'Reports to deployment admins via direct message (automatic).',
                  savedChannelId:
                    settingsQuery.data?.settings.platformIssueSlackChannelId ??
                    null,
                  savedDiscordChannelId:
                    settingsQuery.data?.settings
                      .platformIssueDiscordChannelId ?? null,
                  warningChannelId:
                    slackChannelAccessWarnings.platformIssueSlackChannel,
                })}
              </div>
            </AutomationCard>
          </AutomationListContext.Provider>
        )}
      </CustomAutomationsSection>
    </div>
  );
}
