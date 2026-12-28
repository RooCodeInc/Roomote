const mocks = vi.hoisted(() => ({
  redisStore: new Map<string, string>(),
  acquireTurnLock: vi.fn(),
  releaseTurnLock: Object.assign(vi.fn(), {
    signal: new AbortController().signal,
    abort: vi.fn(),
    abortForShutdown: vi.fn(),
    shutdownCloseoutSettled: Promise.resolve(),
  }),
  acquireRootBindingLock: vi.fn(),
  releaseRootBindingLock: vi.fn(),
  answerQuestion: vi.fn(),
  buildSetupAdapter: vi.fn(() => ({ assertTaskLaunch: vi.fn() })),
  createLauncher: vi.fn(),
  launchTask: vi.fn(),
  findSession: vi.fn(),
  bindConversation: vi.fn(),
  findInstallation: vi.fn(),
  findCustomAutomation: vi.fn(),
  recordCustomAutomationResult: vi.fn().mockResolvedValue(null),
  getAutomationResultByDedupeKey: vi.fn(),
  listRecentCustomAutomationResults: vi.fn().mockResolvedValue([]),
  evaluateDecisionModel: vi.fn(),
  resolveCustomAutomationResultVisibility: vi.fn(),
  enqueueAutomationResultPreparation: vi.fn(),
  findArtifacts: vi.fn(),
  findTaskRun: vi.fn(),
  findWakeup: vi.fn(),
  findWakeupSession: vi.fn(),
  findUser: vi.fn(),
  findTaskRuns: vi.fn(),
  getConversationLookupIds: vi.fn(),
  findTaskPullRequests: vi.fn(),
  postMessage: vi.fn(),
  deliverVideos: vi.fn(),
  updateMessage: vi.fn(),
  addReaction: vi.fn(),
  resolveSlackReactionNames: vi.fn(),
  createDiscordProvider: vi.fn(),
  discordPostMessage: vi.fn(),
  discordEditMessage: vi.fn(),
  discordTyping: vi.fn(),
  telegramTyping: vi.fn(),
  telegramEditMessage: vi.fn(),
  telegramEditForumTopic: vi.fn(),
  telegramResolveForumTopicIcon: vi.fn(),
  createDiscordThread: vi.fn(),
  createTeamsProvider: vi.fn(),
  teamsPostMessage: vi.fn(),
  teamsUpdateMessage: vi.fn(),
  createTelegramProvider: vi.fn(),
  telegramPostMessage: vi.fn(),
  createAgentMailProvider: vi.fn(),
  agentMailPostMessage: vi.fn(),
  findTeamsConversationRoute: vi.fn(),
  recordProviderMessage: vi.fn(),
  findProviderMessage: vi.fn(),
  isManagedTelegramTopic: vi.fn(),
  enqueueTask: vi.fn(),
  getTaskUrl: vi.fn(),
  setPendingPrReviewAction: vi.fn(),
  attachPendingPrReviewActionMessage: vi.fn(),
  retirePrReviewActionMessagesBestEffort: vi.fn(),
  buildSlackPrReviewActionBlocks: vi.fn(),
  resolveUserMcpServerConfigs: vi.fn(),
  appendSuggestionInstruction: vi.fn((message: string) => message),
  postSlackSuggestions: vi.fn(),
  postDiscordSuggestions: vi.fn(),
  postTeamsSuggestions: vi.fn(),
  postTelegramSuggestions: vi.fn(),
  buildSourceControlFastDelivery: vi.fn(),
  postSourceControlComment: vi.fn(),
  updateSourceControlComment: vi.fn(),
  linearEmitResponse: vi.fn(),
  createConversationArtifact: vi.fn(),
  isVoiceCallActive: vi.fn(),
  gateTaskCommunication: vi.fn(
    async (): Promise<
      | { kind: 'skip' }
      | {
          kind: 'deliver';
          hint?: {
            decision: 'relay' | 'redirect' | 'uncertain';
            reason: string;
          };
        }
    > => ({ kind: 'deliver' }),
  ),
  listUnsharedTaskUpdates: vi.fn(async (): Promise<string[]> => []),
  isTaskCommunicationTriageEnabled: vi.fn(async () => false),
  wasTaskCloseoutRelayed: vi.fn(async () => false),
  markTaskCloseoutRelayed: vi.fn(async () => {}),
}));

vi.mock('./task-communication-triage', () => ({
  gateDelegatedTaskCommunication: mocks.gateTaskCommunication,
  listUnsharedTaskUpdates: mocks.listUnsharedTaskUpdates,
  isTaskCommunicationTriageEnabled: mocks.isTaskCommunicationTriageEnabled,
  wasTaskCloseoutRelayed: mocks.wasTaskCloseoutRelayed,
  markTaskCloseoutRelayed: mocks.markTaskCloseoutRelayed,
}));

vi.mock('./fast-agent-session-videos', () => ({
  deliverFastAgentSessionVideos: mocks.deliverVideos,
}));

vi.mock('@roomote/redis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@roomote/redis')>();
  return {
    ...actual,
    // The sticky-footer lock and state live in Redis; these tests run without
    // a server, so model lock ownership and atomic carrier writes in memory.
    getRedis: () => ({
      set: async (key: string, value: string, ...args: unknown[]) => {
        if (args.includes('NX') && mocks.redisStore.has(key)) return null;
        mocks.redisStore.set(key, value);
        return 'OK';
      },
      get: async (key: string) => mocks.redisStore.get(key) ?? null,
      eval: async (
        script: string,
        count: number,
        key: string,
        ...args: (string | number)[]
      ) => {
        const owner = args[count - 1];
        if (mocks.redisStore.get(key) !== owner) return 0;
        if (count === 2) {
          const [pointerKey, , record, ttl] = args as [
            string,
            string,
            string,
            string | number,
          ];
          if (ttl !== 'keepTtl' || mocks.redisStore.has(pointerKey)) {
            mocks.redisStore.set(pointerKey, record);
          }
        }
        if (script.includes("'del'")) mocks.redisStore.delete(key);
        return 1;
      },
      zadd: async () => 1,
    }),
  };
});

vi.mock('@roomote/communication', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@roomote/communication')>()),
  resolveFastSessionReplyFooterContext: vi.fn(
    async ({ pullRequest, pullRequests = [] }) => ({
      linkedPrs: [...(pullRequest ? [pullRequest] : []), ...pullRequests].map(
        ({ number, url }) => ({ prNumber: number, prUrl: url }),
      ),
      livePreviewUrl: null,
    }),
  ),
}));

vi.mock(
  '@roomote/communication/thread-footer-refresh',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@roomote/communication/thread-footer-refresh')
    >()),
    resolveCurrentThreadFooterText: async (
      _provider: string,
      footerText: string,
    ) => footerText,
  }),
);

vi.mock('@roomote/cloud-agents/server', () => ({
  acquireFastAgentTurnLock: mocks.acquireTurnLock,
  answerFastAgentQuestion: mocks.answerQuestion,
  buildFastAgentSetupAdapter: mocks.buildSetupAdapter,
  resolveApiBaseUrl: () => 'https://roomote.example.com',
  fastAgentConversationRepository: {
    findById: mocks.findSession,
    getOrCreate: mocks.bindConversation,
    getLookupIds: mocks.getConversationLookupIds,
  },
  createFastAgentTaskLauncher:
    ({
      buildTask,
      initiator,
      userId,
    }: {
      initiator?: import('@roomote/types').TaskInitiator;
      userId: string;
      buildTask: (input: {
        prompt: string;
        environmentId: string | null;
        model?: string | null;
        parentSessionId: string;
      }) => unknown | Promise<unknown>;
    }) =>
    async (input: {
      prompt: string;
      environmentId: string | null;
      model?: string | null;
      parentSessionId: string;
      postKickoff: (task: {
        taskId: string;
        taskUrl?: string;
      }) => Promise<void>;
    }) => {
      const task = await buildTask(input);
      const taskUrl = mocks.getTaskUrl();
      await input.postKickoff({ taskId: 'child-task-1', taskUrl });
      await mocks.enqueueTask({
        task,
        initiator: initiator ?? { kind: 'user', userId },
      });
      return { success: true, taskId: 'child-task-1', taskUrl };
    },
  createFastAgentWebTaskLauncher: vi.fn(() => mocks.launchTask),
  isFastAgentVoiceCallActive: mocks.isVoiceCallActive,
}));

vi.mock('@roomote/cloud-agents/server/typesafe-judgment', () => ({
  evaluateDecisionModel: mocks.evaluateDecisionModel,
}));

vi.mock('@roomote/db/server', () => ({
  db: {
    query: {
      slackInstallations: { findFirst: mocks.findInstallation },
      taskArtifacts: { findMany: mocks.findArtifacts },
      taskPullRequests: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: mocks.findTaskPullRequests,
      },
      taskRuns: {
        findFirst: mocks.findTaskRun,
        findMany: mocks.findTaskRuns,
      },
      fastAgentProviderMessages: { findFirst: mocks.findProviderMessage },
      users: { findFirst: mocks.findUser },
    },
  },
  and: vi.fn((...args: unknown[]) => args),
  asc: vi.fn((...args: unknown[]) => args),
  eq: vi.fn((...args: unknown[]) => args),
  inArray: vi.fn((...args: unknown[]) => args),
  isNull: vi.fn((value: unknown) => ['isNull', value]),
  getCustomAutomationById: mocks.findCustomAutomation,
  getAutomationResultByDedupeKey: mocks.getAutomationResultByDedupeKey,
  listRecentCustomAutomationResults: mocks.listRecentCustomAutomationResults,
  recordCustomAutomationResult: mocks.recordCustomAutomationResult,
  getSessionWakeupById: mocks.findWakeup,
  getSessionForFastConversation: mocks.findWakeupSession,
  slackInstallations: {
    isActive: 'slack_installations.is_active',
    teamId: 'slack_installations.team_id',
  },
  taskArtifacts: { id: 'task_artifacts.id' },
  fastAgentProviderMessages: {
    conversationId: 'fast_agent_provider_messages.conversation_id',
    provider: 'fast_agent_provider_messages.provider',
    workspaceId: 'fast_agent_provider_messages.workspace_id',
    channelId: 'fast_agent_provider_messages.channel_id',
    createdAt: 'fast_agent_provider_messages.created_at',
  },
  taskPullRequests: { taskId: 'task_pull_requests.task_id' },
  taskRuns: {
    id: 'task_runs.id',
    fastAgentSessionId: 'task_runs.fast_agent_session_id',
  },
  users: { id: 'users.id', deletedAt: 'users.deleted_at' },
}));

vi.mock('@roomote/env', () => ({
  Env: { R_APP_URL: 'https://api.roomote.example' },
  getArtifactSigningKey: vi.fn(() => 'signing-key'),
}));

vi.mock('@roomote/slack', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@roomote/slack')>()),
  acquireSlackFastRootBindingLock: mocks.acquireRootBindingLock,
  SlackNotifier: class SlackNotifier {
    postMessage = mocks.postMessage;
    updateMessage = mocks.updateMessage;
    addReaction = mocks.addReaction;
  },
  buildSlackPrReviewActionBlocks: mocks.buildSlackPrReviewActionBlocks,
  resolveSlackReactionNames: mocks.resolveSlackReactionNames,
  createFastAgentSlackLiveTaskLauncher: mocks.createLauncher,
}));

vi.mock('./task-runs/pr-review-action', () => ({
  setPendingPrReviewAction: mocks.setPendingPrReviewAction,
  attachPendingPrReviewActionMessageWithRetirement:
    mocks.attachPendingPrReviewActionMessage,
  retirePrReviewActionMessagesBestEffort:
    mocks.retirePrReviewActionMessagesBestEffort,
}));

vi.mock('./artifacts/create-session-artifact', () => ({
  createFastAgentConversationArtifact: mocks.createConversationArtifact,
}));

vi.mock('./artifacts/raw-url', () => ({
  buildSignedArtifactRawUrl: vi.fn(
    ({ artifactId }: { artifactId: string }) =>
      `https://api.roomote.example/api/artifacts/${artifactId}/raw?signed=1`,
  ),
  currentEpochSeconds: vi.fn(() => 1234),
}));

vi.mock('./discord-communication', () => ({
  createDiscordCommunicationProviderFromRuntimeCredentials:
    mocks.createDiscordProvider,
}));

vi.mock('./teams-communication', () => ({
  createTeamsCommunicationProviderFromRuntimeCredentials:
    mocks.createTeamsProvider,
}));

vi.mock('./telegram-communication', () => ({
  createTelegramCommunicationProviderFromRuntimeCredentials:
    mocks.createTelegramProvider,
}));

vi.mock('./agentmail-communication', () => ({
  createAgentMailCommunicationProviderFromRuntimeCredentials:
    mocks.createAgentMailProvider,
}));

vi.mock('../automations/destination', () => ({
  findTeamsConversationRoute: mocks.findTeamsConversationRoute,
}));

vi.mock('./fast-agent-provider-message', () => ({
  recordFastAgentConversationMessageBestEffort: mocks.recordProviderMessage,
  isFastAgentManagedTelegramTopic: mocks.isManagedTelegramTopic,
}));

vi.mock('../routers/mcp-connections', () => ({
  resolveUserMcpServerConfigs: mocks.resolveUserMcpServerConfigs,
}));

vi.mock('./linear-fast-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./linear-fast-session')>()),
  resolveLinearFastSessionClient: vi.fn(async () => ({
    emitResponse: mocks.linearEmitResponse,
    getAgentSessionIssue: vi.fn(),
  })),
  createFastAgentLinearTaskLauncher: vi.fn(() => mocks.launchTask),
}));

vi.mock('./fast-automation-suggestions', () => ({
  appendFastAutomationSuggestionInstruction: mocks.appendSuggestionInstruction,
  postFastAutomationSuggestionsToSlack: mocks.postSlackSuggestions,
  postFastAutomationSuggestionsToDiscord: mocks.postDiscordSuggestions,
  postFastAutomationSuggestionsToTeams: mocks.postTeamsSuggestions,
  postFastAutomationSuggestionsToTelegram: mocks.postTelegramSuggestions,
}));

vi.mock('./automation-result-visibility', () => ({
  resolveCustomAutomationResultVisibility:
    mocks.resolveCustomAutomationResultVisibility,
}));

vi.mock('./automation-result-preparation', () => ({
  enqueueAutomationResultPreparation: mocks.enqueueAutomationResultPreparation,
}));

vi.mock('./source-control-fast-delivery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./source-control-fast-delivery')>()),
  buildSourceControlFastDelivery: mocks.buildSourceControlFastDelivery,
}));

import {
  ALL_REPOSITORIES,
  NO_REPOSITORIES,
  fastAgentHumanFollowUpEventSchema,
  getTaskInitiatorLinkedUserId,
} from '@roomote/types';

import {
  buildEventClientMessageSeed,
  deliverFastAgentParentEvent,
  deliverFastAgentParentEventWithLock,
  FastAgentParentEventDeliveryError,
} from './fast-agent-parent-event';
import { FAST_AGENT_TELEGRAM_PROCESSING_DELAY_MS } from './fast-agent-telegram-activity';

const parent = {
  sessionId: '11111111-1111-4111-8111-111111111111',
  conversation: {
    surface: 'slack' as const,
    workspaceId: 'T123',
    conversationId: '100.001',
    replyTarget: { channelId: 'C123', threadId: '100.001' },
  },
};

const originSessionId = '22222222-2222-4222-8222-222222222222';

const event = {
  type: 'artifact_published' as const,
  taskId: 'task-1',
  runId: 42,
  artifact: {
    id: 'artifact-1',
    path: 'proof/result.png',
    version: 1,
    contentType: 'image/png',
    viewUrl:
      'https://roomote.example/task/task-1/artifacts/proof/result.png?v=1',
  },
};

describe('deliverFastAgentParentEvent', () => {
  beforeEach(() => {
    mocks.redisStore.clear();
    vi.clearAllMocks();
    mocks.findWakeupSession.mockResolvedValue({
      id: originSessionId,
      ownerKind: 'user',
      ownerUserId: 'u1',
    });
    mocks.findUser.mockResolvedValue({ id: 'u1' });
    mocks.releaseTurnLock.signal = new AbortController().signal;
    mocks.acquireTurnLock.mockResolvedValue(mocks.releaseTurnLock);
    mocks.acquireRootBindingLock.mockResolvedValue(
      mocks.releaseRootBindingLock,
    );
    mocks.releaseTurnLock.mockResolvedValue(undefined);
    mocks.releaseRootBindingLock.mockResolvedValue(undefined);
    mocks.findSession.mockImplementation(
      async ({ fallbackConversation }: { fallbackConversation: unknown }) => ({
        id: parent.sessionId,
        userId: 'u1',
        conversation: fallbackConversation,
        messages: [],
      }),
    );
    mocks.findInstallation.mockResolvedValue({
      botAccessToken: 'xoxb-test',
      teamDomain: 'acme',
    });
    mocks.findCustomAutomation.mockResolvedValue({
      id: 'automation-1',
      name: 'Weekly scan',
    });
    mocks.getAutomationResultByDedupeKey.mockResolvedValue(null);
    mocks.resolveCustomAutomationResultVisibility.mockResolvedValue('shared');
    mocks.enqueueAutomationResultPreparation.mockResolvedValue(undefined);
    mocks.bindConversation.mockImplementation(
      async ({ conversation }: { conversation: unknown }) => ({
        id: parent.sessionId,
        userId: 'u1',
        conversation,
        compatibilityMessages: [],
        openCodeSessionId: null,
      }),
    );
    mocks.createLauncher.mockReturnValue(mocks.launchTask);
    mocks.findArtifacts.mockResolvedValue([
      {
        id: 'artifact-1',
        taskId: 'task-1',
        runId: 42,
        path: 'proof/result.png',
        contentType: 'image/png',
        uploaded: true,
      },
    ]);
    mocks.findTaskRun.mockResolvedValue({ status: 'running' });
    mocks.findTaskRuns.mockResolvedValue([{ id: 42, taskId: 'task-1' }]);
    mocks.getConversationLookupIds.mockResolvedValue([parent.sessionId]);
    mocks.findTaskPullRequests.mockResolvedValue([]);
    mocks.postMessage.mockResolvedValue('101.001');
    mocks.updateMessage.mockResolvedValue(true);
    mocks.addReaction.mockResolvedValue(true);
    mocks.resolveSlackReactionNames.mockResolvedValue({
      ackEmoji: 'eyes',
      completionEmoji: 'white_check_mark',
    });
    mocks.resolveUserMcpServerConfigs.mockResolvedValue({});
    mocks.isVoiceCallActive.mockResolvedValue(false);
    mocks.postSlackSuggestions.mockResolvedValue(undefined);
    mocks.postDiscordSuggestions.mockResolvedValue(undefined);
    mocks.postTeamsSuggestions.mockResolvedValue(undefined);
    mocks.postTelegramSuggestions.mockResolvedValue(undefined);
    mocks.setPendingPrReviewAction.mockResolvedValue(undefined);
    mocks.attachPendingPrReviewActionMessage.mockResolvedValue({
      attached: true,
      superseded: [],
    });
    mocks.retirePrReviewActionMessagesBestEffort.mockResolvedValue(undefined);
    mocks.buildSlackPrReviewActionBlocks.mockImplementation(
      ({ text, nonce }) => [
        { type: 'section', text: { type: 'mrkdwn', text } },
        { type: 'actions', nonce },
      ],
    );
    mocks.discordPostMessage.mockResolvedValue({
      provider: 'discord',
      channelId: 'channel-1',
      threadId: 'thread-1',
      messageId: 'message-1',
    });
    mocks.createDiscordThread.mockResolvedValue({
      channelId: 'child-thread-1',
      parentChannelId: 'channel-1',
      messageId: 'child-message-1',
      name: 'Child task',
      kind: 'thread',
    });
    mocks.createDiscordProvider.mockResolvedValue({
      postMessage: mocks.discordPostMessage,
      editMessage: mocks.discordEditMessage,
      triggerTyping: mocks.discordTyping,
      createTaskThread: mocks.createDiscordThread,
    });
    mocks.teamsPostMessage.mockResolvedValue({
      provider: 'teams',
      channelId: 'teams-channel-1',
      messageId: 'teams-message-1',
    });
    mocks.createTeamsProvider.mockResolvedValue({
      provider: 'teams',
      postMessage: mocks.teamsPostMessage,
      updateMessage: mocks.teamsUpdateMessage,
    });
    mocks.telegramPostMessage.mockResolvedValue({
      provider: 'telegram',
      channelId: 'telegram-chat-1',
      messageId: 'telegram-message-1',
      lastTextMessageId: 'telegram-message-2',
    });
    mocks.createTelegramProvider.mockResolvedValue({
      provider: 'telegram',
      postMessage: mocks.telegramPostMessage,
      sendChatAction: mocks.telegramTyping,
      sendRichMessageDraft: mocks.telegramTyping,
      editMessageText: mocks.telegramEditMessage,
      editForumTopic: mocks.telegramEditForumTopic,
      resolveForumTopicIconCustomEmojiId: mocks.telegramResolveForumTopicIcon,
    });
    mocks.isManagedTelegramTopic.mockResolvedValue(false);
    mocks.agentMailPostMessage.mockResolvedValue({
      provider: 'agentmail',
      channelId: 'roomote@agentmail.test',
      messageId: 'agentmail-message-1',
    });
    mocks.createAgentMailProvider.mockResolvedValue({
      provider: 'agentmail',
      postMessage: mocks.agentMailPostMessage,
    });
    mocks.findTeamsConversationRoute.mockResolvedValue({
      serviceUrl: 'https://smba.example.com/amer/',
      workspaceId: 'tenant-1',
    });
    mocks.recordProviderMessage.mockResolvedValue(true);
    mocks.findProviderMessage.mockResolvedValue(null);
    mocks.getTaskUrl.mockReturnValue(
      'https://roomote.example/task/child-task-1',
    );
    mocks.enqueueTask.mockImplementation(
      async (
        _input: unknown,
        options?: {
          beforeEnqueue?: (run: { taskId: string }) => Promise<void>;
        },
      ) => {
        await options?.beforeEnqueue?.({ taskId: 'child-task-1' });
        return { taskId: 'child-task-1' };
      },
    );
    mocks.answerQuestion.mockImplementation(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => unknown };
      }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'The proof is ready.',
          imageArtifactIds: ['artifact-1', 'artifact-1'],
        }),
    );
  });

  it('delivers a human follow-up queued at response finalization as the next turn', async () => {
    mocks.answerQuestion.mockResolvedValueOnce('Updated response');

    await deliverFastAgentParentEventWithLock(
      {
        parent,
        event: {
          type: 'human_follow_up',
          eventId: '100.003',
          currentMessageId: '100.003',
          userId: 'user-2',
          question: 'Use the corrected requirement.',
          images: ['data:image/png;base64,aGVsbG8='],
          attachmentTexts: ['Attachment: plan.md\nUse the corrected value.'],
          senderDisplayName: 'Matt',
          senderExternalId: 'U123',
        },
      },
      mocks.releaseTurnLock,
    );
    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        question: 'Use the corrected requirement.',
        images: ['data:image/png;base64,aGVsbG8='],
        attachmentTexts: ['Attachment: plan.md\nUse the corrected value.'],
        userId: 'user-2',
        currentMessageId: '100.003',
        currentDurableHumanFollowUpEventId: '100.003',
        senderDisplayName: 'Matt',
        senderExternalId: 'U123',
        turnSource: 'human',
        signal: mocks.releaseTurnLock.signal,
      }),
    );
    expect(mocks.createLauncher).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-2' }),
    );
    const answerInput = mocks.answerQuestion.mock.calls[0]?.[0];
    await answerInput.adapter.resolveMcpServerConfigs();
    expect(mocks.resolveUserMcpServerConfigs).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-2' }),
    );
  });

  it.each([
    {
      surface: 'slack' as const,
      workspaceId: 'T123',
      channelId: 'C123',
      threadId: '100.001',
      post: mocks.postMessage,
      expectedQuote: '>*Dana:* Continue from web\nThe proof is ready.',
    },
    {
      surface: 'discord' as const,
      workspaceId: 'guild-1',
      channelId: 'channel-1',
      threadId: 'thread-1',
      post: mocks.discordPostMessage,
      expectedQuote: '> **Dana:** Continue from web\n\nThe proof is ready.',
    },
    {
      surface: 'teams' as const,
      workspaceId: 'tenant-1',
      channelId: 'teams-channel-1',
      threadId: 'teams-root-1',
      post: mocks.teamsPostMessage,
      expectedQuote: '> **Dana:** Continue from web\n\nThe proof is ready.',
    },
    {
      surface: 'telegram' as const,
      workspaceId: 'telegram-chat-1',
      channelId: 'telegram-chat-1',
      threadId: undefined,
      post: mocks.telegramPostMessage,
      expectedQuote: '> **Dana:** Continue from web\n\nThe proof is ready.',
    },
    {
      surface: 'agentmail' as const,
      workspaceId: 'roomote@agentmail.test',
      channelId: 'roomote@agentmail.test',
      threadId: undefined,
      post: mocks.agentMailPostMessage,
      expectedQuote: '> **Dana:** Continue from web\n\nThe proof is ready.',
    },
  ])(
    'restores a durable web follow-up quote on $surface',
    async ({
      surface,
      workspaceId,
      channelId,
      threadId,
      post,
      expectedQuote,
    }) => {
      await deliverFastAgentParentEventWithLock(
        {
          parent: {
            ...parent,
            conversation: {
              surface,
              workspaceId,
              conversationId: `${surface}-conversation-1`,
              replyTarget: {
                channelId,
                ...(threadId ? { threadId } : {}),
              },
            },
          },
          event: {
            type: 'human_follow_up',
            eventId: 'web-message-1',
            currentMessageId: 'web-message-1',
            userId: 'user-2',
            senderDisplayName: 'Dana',
            question:
              '<integration_saved>Call list_integration_keys and continue.</integration_saved>\nContinue from web',
            webFollowUp: true,
          },
        },
        mocks.releaseTurnLock,
      );

      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          text: expect.stringContaining(expectedQuote),
        }),
      );
    },
  );

  it.each([false, true])(
    'preserves explicit queued provider quiet eligibility (allowed=%s)',
    async (allowSilentAmbientReply) => {
      await deliverFastAgentParentEventWithLock(
        {
          parent: {
            ...parent,
            conversation: { ...parent.conversation, surface: 'discord' },
          },
          event: {
            type: 'human_follow_up',
            eventId: '100.004',
            currentMessageId: '100.004',
            userId: 'user-2',
            question: 'A follow-up',
            directedAtRoomote: false,
            allowSilentAmbientReply,
            peerDirectedTurn: true,
            agentContext: 'Human-to-human discussion may be continuing',
          },
        },
        mocks.releaseTurnLock,
      );
      const input = mocks.answerQuestion.mock.calls[0]?.[0];
      expect(input.currentMessageAgentContext).toBe(
        'Human-to-human discussion may be continuing',
      );
      expect(input.allowSilentAmbientReply).toBe(
        allowSilentAmbientReply ? true : undefined,
      );
      expect(input.directedAtRoomote).toBe(false);
      expect(input.peerDirectedTurn).toBe(true);
    },
  );

  it('restores a queued cross-surface reply route without changing the canonical Session', async () => {
    const webParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'web' as const,
        workspaceId: 'web',
        conversationId: parent.sessionId,
      },
    };
    mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) =>
      adapter.postReply({ purpose: 'closeout', message: 'Continued.' }),
    );

    await deliverFastAgentParentEventWithLock(
      {
        parent: webParent,
        event: {
          type: 'human_follow_up',
          eventId: 'notification-reply-1',
          currentMessageId: 'notification-reply-1',
          userId: 'u1',
          question: 'Continue from Slack.',
          deliveryConversation: parent.conversation,
        },
      },
      mocks.releaseTurnLock,
    );

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        conversation: parent.conversation,
        canonicalConversation: webParent.conversation,
      }),
    );
    expect(mocks.findSession).toHaveBeenCalledWith({ id: parent.sessionId });
    expect(mocks.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'C123', thread_ts: '100.001' }),
    );
  });

  it.each(['', '[View video](https://roomote.example/video)'])(
    'delivers selected videos from queued follow-ups with fallback %j',
    async (fallback) => {
      mocks.deliverVideos.mockResolvedValueOnce(fallback);
      mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'Result.',
          videoArtifactIds: ['video-1'],
        }),
      );
      await deliverFastAgentParentEventWithLock(
        {
          parent,
          event: {
            type: 'human_follow_up',
            eventId: '100.003',
            currentMessageId: '100.003',
            userId: 'user-2',
            question: 'Send that video.',
          },
        },
        mocks.releaseTurnLock,
      );
      expect(mocks.deliverVideos).toHaveBeenCalledExactlyOnceWith({
        artifactIds: ['video-1'],
        sessionId: parent.sessionId,
        channelId: parent.conversation.replyTarget.channelId,
        threadTs: parent.conversation.replyTarget.threadId,
      });
      expect(mocks.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          text: ['Result.', fallback].filter(Boolean).join('\n\n'),
        }),
      );
    },
  );

  it('posts a recovered child image on a later Slack human turn', async () => {
    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'human_follow_up',
        eventId: '100.004',
        currentMessageId: '100.004',
        userId: 'user-2',
        question: 'Show me the screenshot.',
      },
    });

    expect(mocks.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C123',
        thread_ts: '100.001',
        blocks: expect.arrayContaining([
          {
            type: 'image',
            image_url:
              'https://api.roomote.example/api/artifacts/artifact-1/raw?signed=1',
            alt_text: 'result.png',
          },
        ]),
      }),
    );
    expect(mocks.getConversationLookupIds).toHaveBeenCalledWith(
      parent.sessionId,
    );
  });

  it('rejects a recovered image from a task outside the session', async () => {
    mocks.findTaskRuns.mockResolvedValueOnce([]);

    await expect(
      deliverFastAgentParentEvent({
        parent,
        event: {
          type: 'human_follow_up',
          eventId: '100.005',
          currentMessageId: '100.005',
          userId: 'user-2',
          question: 'Show me the screenshot.',
        },
      }),
    ).rejects.toThrow('Invalid Fast parent image artifact: artifact-1');
    expect(mocks.postMessage).not.toHaveBeenCalled();
  });

  it('posts a recovered child image on a later Discord human turn', async () => {
    await deliverFastAgentParentEvent({
      parent: {
        ...parent,
        conversation: {
          surface: 'discord',
          workspaceId: 'guild-1',
          conversationId: 'thread-1',
          replyTarget: { channelId: 'channel-1', threadId: 'thread-1' },
        },
      },
      event: {
        type: 'human_follow_up',
        eventId: 'discord-message-2',
        currentMessageId: 'discord-message-2',
        userId: 'user-2',
        question: 'Show me the screenshot.',
      },
    });

    expect(mocks.discordPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'channel-1',
        threadId: 'thread-1',
        images: [
          {
            url: 'https://api.roomote.example/api/artifacts/artifact-1/raw?signed=1',
            altText: 'result.png',
            contentType: 'image/png',
          },
        ],
      }),
    );
  });

  it('resumes a durable reaction or platform-event row with its recorded framing', async () => {
    mocks.answerQuestion.mockResolvedValue('');
    const externalInput = {
      type: 'reaction_added' as const,
      provider: 'slack' as const,
      reactions: [{ name: 'eyes' }],
      reactor: { externalUserId: 'U123' },
      message: {
        workspaceId: 'T1',
        channelId: 'C1',
        messageId: '100.001',
        threadId: '100.000',
      },
      eventId: '102.000',
    };

    await deliverFastAgentParentEventWithLock(
      {
        parent,
        event: {
          type: 'human_follow_up',
          eventId: 'slack-reaction:102.000',
          currentMessageId: 'slack-reaction:102.000',
          userId: 'user-2',
          question: '<external_input>{}</external_input>',
          input: { type: 'reaction', externalInput },
        },
        resumedAfterInterruption: true,
        durableAdmission: { eventId: 'row-1' },
      },
      mocks.releaseTurnLock,
    );
    await deliverFastAgentParentEventWithLock(
      {
        parent,
        event: {
          type: 'human_follow_up',
          eventId: 'setup-kickoff:conversation-1',
          currentMessageId: 'setup-kickoff:conversation-1',
          userId: 'user-2',
          question: '<platform_event>{}</platform_event>',
          turnSource: 'platform_event',
          platformEventKind: 'setup',
          platformEventVisibility: 'required',
          setupSession: true,
          setupContext: {
            sessionId: 'session-1',
            fastConversationId: parent.sessionId,
            setupSnapshot: '{"rail":{"source":"ready"}}',
            starterTaskOptions: [],
          },
        },
        resumedAfterInterruption: true,
        durableAdmission: { eventId: 'row-2' },
      },
      mocks.releaseTurnLock,
    );

    // The reaction resumes as a reaction, the platform event as a platform
    // event; neither is read as a typed human message.
    expect(mocks.answerQuestion).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        turnSource: 'human',
        input: { type: 'reaction', externalInput },
        resumedAfterInterruption: true,
        durableAdmission: { eventId: 'row-1' },
      }),
    );
    expect(mocks.answerQuestion).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        turnSource: 'platform_event',
        platformEventKind: 'setup',
        platformEventVisibility: 'required',
        setupSession: true,
        setupSnapshot: '{"rail":{"source":"ready"}}',
        adapter: expect.objectContaining({
          assertTaskLaunch: expect.any(Function),
        }),
        resumedAfterInterruption: true,
        durableAdmission: { eventId: 'row-2' },
      }),
    );
    expect(mocks.answerQuestion.mock.calls[1]?.[0]).not.toHaveProperty('input');
    expect(mocks.buildSetupAdapter).toHaveBeenNthCalledWith(
      1,
      expect.any(Object),
      expect.objectContaining({ setupSession: true }),
    );
  });

  it('rebuilds ordinary capability context without setup Session enforcement', async () => {
    mocks.answerQuestion.mockResolvedValue('');
    const setupContext = {
      sessionId: 'session-1',
      fastConversationId: parent.sessionId,
      setupSnapshot: '{"rail":{"source":"ready"}}',
      starterTaskOptions: [],
    };

    await deliverFastAgentParentEventWithLock(
      {
        parent,
        event: {
          type: 'human_follow_up',
          eventId: 'ordinary-input:conversation-1',
          currentMessageId: 'ordinary-input:conversation-1',
          userId: 'user-2',
          question: '<capability_offer_response>{}</capability_offer_response>',
          turnSource: 'platform_event',
          platformEventKind: 'input_response',
          platformEventVisibility: 'required',
          setupContext,
        },
        resumedAfterInterruption: true,
        durableAdmission: { eventId: 'row-3' },
      },
      mocks.releaseTurnLock,
    );

    expect(mocks.buildSetupAdapter).toHaveBeenCalledWith(
      setupContext,
      expect.objectContaining({ setupSession: false }),
    );
  });

  it('lets a queued web turn create artifacts in its Session', async () => {
    const webParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'web' as const,
        workspaceId: 'user-1',
        conversationId: 'session-1',
      },
    };
    mocks.createConversationArtifact.mockResolvedValue({ id: 'artifact-1' });
    mocks.answerQuestion.mockImplementation(async ({ adapter }) =>
      adapter.createArtifact({
        path: 'notes/decision.md',
        content: '# Decision',
        contentType: 'text/markdown',
        artifactType: 'general',
      }),
    );

    await deliverFastAgentParentEvent({
      parent: webParent,
      event: {
        type: 'human_follow_up',
        eventId: 'web-message-1',
        currentMessageId: 'web-message-1',
        userId: 'user-1',
        question: 'Write up the decision',
      },
    });

    expect(mocks.createConversationArtifact).toHaveBeenCalledWith({
      fastConversationId: parent.sessionId,
      path: 'notes/decision.md',
      content: '# Decision',
      contentType: 'text/markdown',
      artifactType: 'general',
    });
  });

  it.each([
    [false, 'idle', 'required'],
    [true, 'idle', 'optional'],
    [true, 'completed', 'optional'],
    [true, 'failed', 'required'],
  ] as const)(
    'makes a web settle optional only after triage relayed its closeout (relayed=%s, %s)',
    async (closeoutRelayed, status, visibility) => {
      mocks.wasTaskCloseoutRelayed.mockResolvedValueOnce(closeoutRelayed);
      mocks.answerQuestion.mockResolvedValue('Settled');

      await deliverFastAgentParentEvent({
        parent: {
          sessionId: parent.sessionId,
          conversation: {
            surface: 'web',
            workspaceId: 'user-1',
            conversationId: 'session-1',
          },
        },
        event: {
          type: 'task_settled',
          taskId: 'task-1',
          runId: 42,
          status,
          taskUrl: 'https://roomote.example/task/task-1',
          pullRequests: [],
        },
      });

      expect(mocks.answerQuestion).toHaveBeenCalledWith(
        expect.objectContaining({ platformEventVisibility: visibility }),
      );
    },
  );

  it('passes a canonical review offer into the web transcript payload', async () => {
    const webParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'web' as const,
        workspaceId: 'user-1',
        conversationId: 'session-1',
      },
    };
    mocks.answerQuestion.mockResolvedValue('Presented feedback');

    await deliverFastAgentParentEvent({
      parent: webParent,
      event: {
        type: 'pull_request_feedback',
        feedbackId: 'feedback-1',
        taskId: 'task-1',
        runId: 42,
        taskUrl: 'https://roomote.example/task/task-1',
        pullRequest: {
          provider: 'github',
          host: 'github.com',
          repository: 'acme/web',
          number: 42,
          title: 'Fix review feedback',
          url: 'https://github.com/acme/web/pull/42',
          status: 'open',
        },
        summary: 'Review feedback remains.',
        suggestedActionQuestion: 'Resolve these issues?',
        suggestedActionPrompt: 'Resolve the review feedback.',
        reviewActionDeliveryId: '22222222-2222-4222-8222-222222222222',
      },
    });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        platformEventTranscriptPayload: {
          prReviewAction: {
            deliveryId: '22222222-2222-4222-8222-222222222222',
            question: 'Resolve these issues?',
            status: 'pending',
          },
        },
      }),
    );
  });

  it('serializes the event and posts one copy of a selected inline image', async () => {
    await deliverFastAgentParentEvent({ parent, event });

    expect(mocks.acquireTurnLock).toHaveBeenCalledWith({
      conversation: {
        surface: 'slack' as const,
        workspaceId: 'T123',
        conversationId: '100.001',
        replyTarget: { channelId: 'C123', threadId: '100.001' },
      },
    });
    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        currentMessageId: 'fast-parent-artifact:artifact-1:v1',
        turnSource: 'platform_event',
        adapter: expect.objectContaining({ launchTask: mocks.launchTask }),
      }),
    );
    expect(mocks.createLauncher).toHaveBeenCalledWith({
      slack: expect.any(Object),
      userId: 'u1',
      teamId: 'T123',
      teamDomain: 'acme',
      channelId: 'C123',
      threadTs: '100.001',
      visibleInTranscript: false,
    });
    expect(mocks.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C123',
        thread_ts: '100.001',
        blocks: [
          { type: 'markdown', text: 'The proof is ready.' },
          {
            type: 'image',
            image_url:
              'https://api.roomote.example/api/artifacts/artifact-1/raw?signed=1',
            alt_text: 'result.png',
          },
          {
            type: 'context',
            block_id: 'roomote_thread_reply_footer',
            elements: [
              {
                type: 'mrkdwn',
                text: expect.stringContaining('|Open in Roomote>'),
              },
            ],
          },
        ],
      }),
    );
    expect(mocks.releaseTurnLock).toHaveBeenCalledOnce();
  });

  it('delivers charts from queued Slack human follow-ups as native blocks', async () => {
    const chart = {
      title: 'Weekly signups',
      chart: {
        type: 'line' as const,
        series: [
          {
            name: 'Signups',
            data: [
              { label: 'Week 1', value: 12 },
              { label: 'Week 2', value: 18 },
            ],
          },
        ],
        axis_config: { categories: ['Week 1', 'Week 2'] },
      },
    };
    mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) =>
      adapter.postReply({
        purpose: 'closeout',
        message: 'Signups increased.',
        charts: [chart],
      }),
    );

    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'human_follow_up',
        eventId: '100.004',
        currentMessageId: '100.004',
        userId: 'u1',
        question: 'Show the chart in Slack.',
      },
    });

    expect(mocks.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C123',
        thread_ts: '100.001',
        text: 'Signups increased.',
        blocks: [
          { type: 'markdown', text: 'Signups increased.' },
          { type: 'data_visualization', ...chart },
          expect.objectContaining({
            type: 'context',
            block_id: 'roomote_thread_reply_footer',
          }),
        ],
      }),
    );
  });

  it('keeps child lifecycle text private until the Fast parent composes a reply', async () => {
    const childEvent = {
      type: 'child_message' as const,
      taskId: 'task-1',
      runId: 42,
      messageId: '22222222-2222-4222-8222-222222222222',
      admittedAtMs: 1_789_660_000_000,
      purpose: 'progress' as const,
      message: 'The child is running targeted tests.',
    };

    await deliverFastAgentParentEvent({ parent, event: childEvent });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        question: expect.stringContaining(
          '"message":"The child is running targeted tests."',
        ),
        platformEventTimestampMs: childEvent.admittedAtMs,
        turnSource: 'platform_event',
      }),
    );
    expect(mocks.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'The proof is ready.',
        client_msg_id: expect.any(String),
      }),
    );
    expect(mocks.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: childEvent.message }),
    );
    expect(mocks.recordProviderMessage).toHaveBeenCalledWith({
      sessionId: parent.sessionId,
      conversation: parent.conversation,
      messageId: '101.001',
    });
  });

  it('skips the parent turn when task communication triage stays quiet', async () => {
    mocks.gateTaskCommunication.mockResolvedValueOnce({ kind: 'skip' });

    await expect(
      deliverFastAgentParentEvent({
        parent,
        event: {
          type: 'child_message',
          taskId: 'task-1',
          runId: 42,
          actingUserId: 'u1',
          messageId: '55555555-5555-4555-8555-555555555555',
          purpose: 'progress',
          message: 'Still running the test suite.',
        },
      }),
    ).resolves.toBe('skipped');

    expect(mocks.gateTaskCommunication).toHaveBeenCalledWith(
      expect.objectContaining({
        parent,
        surface: 'slack',
        requesterUserId: 'u1',
        event: expect.objectContaining({ type: 'child_message' }),
      }),
    );
    expect(mocks.answerQuestion).not.toHaveBeenCalled();
    expect(mocks.postMessage).not.toHaveBeenCalled();
  });

  it('passes the triage decision to the parent turn for task activity', async () => {
    mocks.gateTaskCommunication.mockResolvedValueOnce({
      kind: 'deliver',
      hint: { decision: 'redirect', reason: 'off_track' },
    });

    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'task_activity',
        taskId: 'task-1',
        runId: 42,
        actingUserId: 'u1',
        throughTs: 1_789_660_000_000,
        items: [
          {
            kind: 'assistant_message',
            text: 'Rewriting the API layer to use the new client.',
          },
        ],
      },
    });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        question: expect.stringContaining(
          'Rewriting the API layer to use the new client.',
        ),
        turnSource: 'platform_event',
        platformEventKind: 'delegated_task',
        taskCommunicationTriage: { decision: 'redirect', reason: 'off_track' },
        serviceCredentialPlatformActorUserId: 'u1',
      }),
    );
  });

  it.each([
    [true, 1],
    [false, 0],
  ] as const)(
    'marks a triaged closeout relayed only after a reply posts (posted=%s)',
    async (posts, marks) => {
      mocks.gateTaskCommunication.mockResolvedValueOnce({
        kind: 'deliver',
        hint: { decision: 'relay', reason: 'task_result' },
      });
      mocks.answerQuestion.mockImplementationOnce(
        async ({
          adapter,
        }: {
          adapter: { postReply: (reply: unknown) => unknown };
        }) => {
          if (posts) {
            await adapter.postReply({ purpose: 'closeout', message: 'Done.' });
          }
        },
      );

      await deliverFastAgentParentEvent({
        parent,
        event: {
          type: 'child_message',
          taskId: 'task-1',
          runId: 42,
          messageId: '66666666-6666-4666-8666-666666666666',
          purpose: 'closeout',
          message: 'The fix is in place.',
        },
      });

      expect(mocks.markTaskCloseoutRelayed).toHaveBeenCalledTimes(marks);
      if (marks) {
        expect(mocks.markTaskCloseoutRelayed).toHaveBeenCalledWith(42);
      }
    },
  );

  it('hands unshared task updates to the settle closeout', async () => {
    mocks.listUnsharedTaskUpdates.mockResolvedValueOnce([
      'The flaky test was a timezone assumption.',
    ]);

    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'task_settled',
        taskId: 'task-1',
        runId: 42,
        status: 'completed',
        taskUrl: 'https://roomote.example/task/task-1',
        pullRequests: [],
      },
    });

    expect(mocks.listUnsharedTaskUpdates).toHaveBeenCalledWith(42);
    expect(mocks.gateTaskCommunication).not.toHaveBeenCalled();
    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        question: expect.stringContaining(
          '"unsharedTaskUpdates":["The flaky test was a timezone assumption."]',
        ),
      }),
    );
  });

  it('authorizes a child continuation for the active Session owner recorded on the run', async () => {
    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'child_message',
        taskId: 'task-1',
        runId: 42,
        actingUserId: 'u1',
        messageId: '44444444-4444-4444-8444-444444444444',
        purpose: 'closeout',
        message: 'The environment was created and is ready for verification.',
      },
    });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceCredentialPlatformActorUserId: 'u1',
      }),
    );
  });

  it('carries child-selected images and charts into the Fast parent turn by default', async () => {
    mocks.answerQuestion.mockResolvedValueOnce('Shared the proof.');

    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'child_message',
        taskId: 'task-1',
        runId: 42,
        messageId: '33333333-3333-4333-8333-333333333333',
        purpose: 'closeout',
        message: 'The visual comparison is ready.',
        imageArtifactIds: ['artifact-1'],
        charts: [
          {
            title: 'Traffic sources',
            chart: {
              type: 'pie',
              segments: [{ label: 'Search', value: 65 }],
            },
          },
        ],
      },
    });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultImageArtifactIds: ['artifact-1'],
        defaultCharts: [
          {
            title: 'Traffic sources',
            chart: {
              type: 'pie',
              segments: [{ label: 'Search', value: 65 }],
            },
          },
        ],
      }),
    );
  });

  it('captures an automation platform turn without a chat provider', async () => {
    const automationParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'automation' as const,
        workspaceId: 'automation-1',
        conversationId: 'occurrence-1',
      },
    };

    await expect(
      deliverFastAgentParentEvent({
        parent: automationParent,
        event: {
          type: 'automation_triggered',
          eventId: 'occurrence-1',
          automationId: 'automation-1',
          automationName: 'Weekly scan',
          prompt: 'Find actionable regressions.',
          trigger: 'schedule',
        },
      }),
    ).resolves.toBe('delivered');

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        conversation: automationParent.conversation,
        platformEventKind: 'automation',
        platformEventVisibility: 'optional',
        turnSource: 'platform_event',
      }),
    );
    expect(mocks.postMessage).not.toHaveBeenCalled();
    expect(mocks.createDiscordProvider).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'Blank slate',
      environmentId: NO_REPOSITORIES,
      expectedWorkspace: { repo: NO_REPOSITORIES },
    },
    {
      name: 'a normal environment',
      environmentId: 'environment-1',
      expectedWorkspace: {
        repo: ALL_REPOSITORIES,
        environmentId: 'environment-1',
      },
    },
  ])(
    'maps $name when an automation delegates a task',
    async ({ environmentId, expectedWorkspace }) => {
      const automationParent = {
        sessionId: parent.sessionId,
        conversation: {
          surface: 'automation' as const,
          workspaceId: 'automation-1',
          conversationId: 'occurrence-1',
        },
      };
      mocks.answerQuestion.mockImplementationOnce(
        async ({
          adapter,
        }: {
          adapter: { launchTask: (input: unknown) => unknown };
        }) =>
          adapter.launchTask({
            prompt: 'Inspect the workspace.',
            environmentId,
            model: null,
            parentSessionId: parent.sessionId,
            postKickoff: vi.fn().mockResolvedValue(undefined),
          }),
      );

      await deliverFastAgentParentEvent({
        parent: automationParent,
        event: {
          type: 'automation_triggered',
          eventId: 'occurrence-1',
          automationId: 'automation-1',
          automationName: 'Weekly scan',
          prompt: 'Find actionable regressions.',
          trigger: 'schedule',
        },
      });

      const task = mocks.enqueueTask.mock.calls[0]?.[0]?.task;
      expect(task.payload).toMatchObject(expectedWorkspace);
      if (environmentId === NO_REPOSITORIES) {
        expect(task.payload).not.toHaveProperty('environmentId');
      }
    },
  );

  it('keeps integration-key tools unavailable when the settled task actor is inactive', async () => {
    mocks.findUser.mockResolvedValueOnce(null);
    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'task_settled',
        taskId: 'child-task-1',
        runId: 42,
        actingUserId: 'u1',
        status: 'completed',
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
    });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceCredentialPlatformDenialReason: 'no_acting_user',
      }),
    );
  });

  it('updates the Slack root for a channel-backed automation turn', async () => {
    const chart = {
      title: 'Weekly findings',
      chart: {
        type: 'bar' as const,
        series: [
          {
            name: 'Findings',
            data: [{ label: 'This week', value: 4 }],
          },
        ],
        axis_config: { categories: ['This week'] },
      },
    };
    mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) =>
      adapter.postReply({
        purpose: 'closeout',
        message: 'The report is ready.',
        charts: [chart],
      }),
    );

    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'automation_triggered',
        eventId: 'occurrence-1',
        automationId: 'automation-1',
        automationName: 'Weekly scan',
        prompt: 'Find actionable regressions.',
        trigger: 'schedule',
        rootMessageId: '100.001',
      },
    });

    expect(mocks.updateMessage).toHaveBeenCalledWith({
      channel: 'C123',
      ts: '100.001',
      message: {
        text: 'The report is ready.',
        blocks: [
          expect.objectContaining({
            type: 'container',
            title: expect.objectContaining({ text: 'Weekly scan' }),
            child_blocks: [expect.objectContaining({ type: 'rich_text' })],
          }),
          { type: 'data_visualization', ...chart },
          expect.objectContaining({
            type: 'container',
            title: expect.objectContaining({ text: 'Weekly scan' }),
            child_blocks: [
              expect.objectContaining({
                type: 'actions',
                elements: [
                  expect.objectContaining({
                    action_id: 'late_bound_automation_view_session',
                    text: expect.objectContaining({ text: 'Follow' }),
                    url: expect.stringContaining(
                      `/sessions/${parent.sessionId}`,
                    ),
                  }),
                  expect.objectContaining({
                    action_id: 'late_bound_automation_configure',
                    url: expect.stringContaining(
                      '/automations#custom-automation-automation-1',
                    ),
                  }),
                ],
              }),
            ],
          }),
        ],
      },
    });
    expect(mocks.postMessage).not.toHaveBeenCalled();
    expect(mocks.recordProviderMessage).toHaveBeenCalledWith({
      sessionId: parent.sessionId,
      conversation: parent.conversation,
      messageId: '100.001',
    });
  });

  it.each([true, false])(
    'requires the canonical Session for Slack suggestions (found: %s)',
    async (found) => {
      const fastConversationId = '33333333-3333-4333-8333-333333333333';
      mocks.findSession.mockResolvedValueOnce({
        id: fastConversationId,
        userId: 'u1',
        conversation: parent.conversation,
        messages: [],
      });
      mocks.findWakeupSession.mockResolvedValueOnce(
        found ? { id: originSessionId } : null,
      );
      mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'Report',
          suggestions: [
            { title: 'Investigate', brief: 'Trace the regression.' },
          ],
        }),
      );
      const delivery = deliverFastAgentParentEvent({
        parent,
        event: {
          type: 'automation_triggered',
          eventId: 'occurrence-canonical',
          automationId: 'automation-1',
          automationName: 'Weekly scan',
          prompt: 'Find regressions.',
          trigger: 'schedule',
          rootMessageId: '100.001',
        },
      });
      if (found) {
        await delivery;
        expect(mocks.postSlackSuggestions).toHaveBeenCalledWith(
          expect.objectContaining({ originSessionId }),
        );
      } else {
        await expect(delivery).rejects.toThrow(
          'Fast suggestion origin session was not found.',
        );
        expect(mocks.postSlackSuggestions).not.toHaveBeenCalled();
      }
      expect(mocks.findWakeupSession).toHaveBeenCalledWith(
        expect.any(Object),
        fastConversationId,
      );
      expect(mocks.bindConversation).not.toHaveBeenCalled();
    },
  );

  it('posts structured suggestions beneath a Fast Slack automation report', async () => {
    const suggestions = [
      {
        title: 'Investigate checkout latency',
        brief: 'Trace the slow payment-provider requests.',
      },
    ];
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => unknown };
      }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'Checkout latency increased this week.',
          suggestions,
        }),
    );

    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'automation_triggered',
        eventId: 'occurrence-1',
        automationId: 'automation-1',
        automationName: 'Weekly scan',
        prompt: 'Find actionable regressions.',
        trigger: 'schedule',
        rootMessageId: '100.001',
      },
    });

    expect(mocks.appendSuggestionInstruction).toHaveBeenCalledWith(
      'Checkout latency increased this week.',
      'slack',
      true,
    );
    expect(mocks.postSlackSuggestions).toHaveBeenCalledWith({
      originSessionId,
      slack: expect.any(Object),
      channelId: 'C123',
      threadTs: '100.001',
      eventId: 'occurrence-1',
      createdByUserId: 'u1',
      suggestions,
    });
  });

  it('posts Discord automation suggestions when no editable root message exists', async () => {
    const discordParent = {
      ...parent,
      conversation: {
        surface: 'discord' as const,
        workspaceId: 'guild-1',
        conversationId: 'thread-1',
        replyTarget: { channelId: 'channel-1', threadId: 'thread-1' },
      },
    };
    const suggestions = [
      { title: 'Verify retry behavior', brief: 'Exercise the failure path.' },
    ];
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => unknown };
      }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'Retry failures increased.',
          suggestions,
        }),
    );

    await deliverFastAgentParentEvent({
      parent: discordParent,
      event: {
        type: 'automation_triggered',
        eventId: 'occurrence-2',
        automationId: 'automation-2',
        automationName: 'Retry scan',
        prompt: 'Find actionable retry failures.',
        trigger: 'schedule',
      },
    });

    expect(mocks.discordEditMessage).not.toHaveBeenCalled();
    expect(mocks.discordPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'channel-1',
        threadId: 'thread-1',
        text: 'Retry failures increased.',
      }),
    );
    expect(mocks.postDiscordSuggestions).toHaveBeenCalledWith({
      originSessionId,
      provider: expect.any(Object),
      channelId: 'channel-1',
      threadId: 'thread-1',
      eventId: 'occurrence-2',
      createdByUserId: 'u1',
      suggestions,
    });
    expect(mocks.recordProviderMessage).toHaveBeenCalledWith({
      sessionId: parent.sessionId,
      conversation: discordParent.conversation,
      messageId: 'message-1',
    });
  });

  it('keeps a no-op pending Fast automation completely silent in Slack', async () => {
    const pendingParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'slack' as const,
        workspaceId: 'T123',
        conversationId: 'automation-1:occurrence-1',
        replyTarget: { channelId: 'C123' },
      },
    };
    mocks.answerQuestion.mockResolvedValueOnce('');

    await deliverFastAgentParentEvent({
      parent: pendingParent,
      event: {
        type: 'automation_triggered',
        eventId: 'occurrence-1',
        automationId: 'automation-1',
        automationName: 'Weekly scan',
        prompt: 'Report only actionable findings.',
        trigger: 'schedule',
      },
    });

    expect(mocks.postMessage).not.toHaveBeenCalled();
    expect(mocks.updateMessage).not.toHaveBeenCalled();
    expect(mocks.bindConversation).not.toHaveBeenCalled();
  });

  it.each([
    {
      surface: 'discord' as const,
      workspaceId: 'guild-1',
      targetKind: 'discord_channel' as const,
      replyTarget: { channelId: 'channel-1' },
    },
    {
      surface: 'teams' as const,
      workspaceId: 'tenant-1',
      targetKind: 'teams_channel' as const,
      replyTarget: {
        channelId: 'teams-channel-1',
        serviceUrl: 'https://smba.example.com/amer/',
      },
    },
    {
      surface: 'telegram' as const,
      workspaceId: 'telegram-dm-1',
      targetKind: 'telegram_user' as const,
      replyTarget: { channelId: 'telegram-dm-1' },
    },
  ])(
    'materializes a deferred $surface automation root for a meaningful closeout',
    async ({ surface, workspaceId, targetKind, replyTarget }) => {
      const createForumTopic = vi
        .fn()
        .mockResolvedValue({ messageThreadId: 'telegram-topic-1' });
      if (surface === 'telegram') {
        mocks.createTelegramProvider.mockResolvedValue({
          ...(await mocks.createTelegramProvider()),
          createForumTopic,
        });
      }
      mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) => {
        await adapter.postReply({
          purpose: 'closeout',
          message: 'A finding needs attention.',
        });
      });

      await deliverFastAgentParentEvent({
        parent: {
          sessionId: parent.sessionId,
          conversation: {
            surface,
            workspaceId,
            conversationId: `${surface}-deferred-occurrence`,
            replyTarget,
          },
        },
        event: {
          type: 'automation_triggered',
          eventId: `${surface}-deferred-occurrence`,
          automationId: 'automation-1',
          automationName: 'Weekly scan',
          prompt: 'Find actionable regressions.',
          targetKind,
          trigger: 'schedule',
        },
      });

      if (surface === 'discord') {
        expect(mocks.createDiscordThread).toHaveBeenCalledWith(
          expect.objectContaining({
            channelId: 'channel-1',
            initialText: 'Weekly scan is running.',
          }),
        );
      } else if (surface === 'teams') {
        expect(mocks.teamsPostMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            channelId: 'teams-channel-1',
            text: 'Weekly scan is running.',
          }),
        );
      } else {
        expect(createForumTopic).toHaveBeenCalledWith({
          channelId: 'telegram-dm-1',
          name: 'Weekly scan',
        });
        expect(mocks.telegramPostMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            channelId: 'telegram-dm-1',
            threadId: 'telegram-topic-1',
          }),
        );
      }
    },
  );

  it('materializes a deferred automation root before delegated work launches', async () => {
    const postKickoff = vi.fn().mockResolvedValue(undefined);
    mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) => {
      await adapter.launchTask({
        prompt: 'Investigate the regression.',
        environmentId: null,
        model: null,
        parentSessionId: parent.sessionId,
        postKickoff,
      });
    });

    await deliverFastAgentParentEvent({
      parent: {
        ...parent,
        conversation: {
          surface: 'discord',
          workspaceId: 'guild-1',
          conversationId: 'discord-deferred-launch',
          replyTarget: { channelId: 'channel-1' },
        },
      },
      event: {
        type: 'automation_triggered',
        eventId: 'discord-deferred-launch',
        automationId: 'automation-1',
        automationName: 'Weekly scan',
        prompt: 'Find actionable regressions.',
        targetKind: 'discord_channel',
        trigger: 'schedule',
      },
    });

    expect(mocks.createDiscordThread).toHaveBeenNthCalledWith(1, {
      channelId: 'channel-1',
      name: 'Weekly scan',
      initialText: 'Weekly scan is running.',
    });
    expect(mocks.enqueueTask).toHaveBeenCalledOnce();
    expect(postKickoff).toHaveBeenCalledWith({
      taskId: 'child-task-1',
      taskUrl: 'https://roomote.example/task/child-task-1',
    });
  });

  it('creates the delayed Slack root for a meaningful artifact closeout', async () => {
    const pendingParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'slack' as const,
        workspaceId: 'T123',
        conversationId: '11111111-1111-4111-8111-111111111111:occurrence-1',
        replyTarget: { channelId: 'C123' },
      },
    };

    await deliverFastAgentParentEvent({
      parent: pendingParent,
      event,
    });

    expect(mocks.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C123',
        text: 'The proof is ready.',
        blocks: expect.arrayContaining([
          expect.objectContaining({
            type: 'container',
            child_blocks: expect.arrayContaining([
              expect.objectContaining({ type: 'rich_text' }),
              expect.objectContaining({ type: 'image' }),
            ]),
          }),
        ]),
      }),
    );
    expect(mocks.bindConversation).toHaveBeenCalledWith({
      userId: 'u1',
      conversation: {
        ...pendingParent.conversation,
        replyTarget: { channelId: 'C123', threadId: '101.001' },
      },
    });
  });

  it('marks delivery complete when Slack posts before root binding fails', async () => {
    const pendingParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'slack' as const,
        workspaceId: 'T123',
        conversationId: '11111111-1111-4111-8111-111111111111:occurrence-1',
        replyTarget: { channelId: 'C123' },
      },
    };
    mocks.bindConversation.mockRejectedValueOnce(new Error('database offline'));

    const error = await deliverFastAgentParentEvent({
      parent: pendingParent,
      event,
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(FastAgentParentEventDeliveryError);
    expect(error).toMatchObject({
      message: 'database offline',
      replyPosted: true,
    });

    expect(mocks.postMessage).toHaveBeenCalledOnce();
  });

  it('posts a fixed failure report when a Fast automation task fails', async () => {
    const pendingParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'slack' as const,
        workspaceId: 'T123',
        conversationId: 'automation-1:occurrence-1',
        replyTarget: { channelId: 'C123' },
      },
    };
    mocks.findCustomAutomation.mockResolvedValue({
      id: 'automation-1',
      name: 'Weekly scan',
      runWhen: {
        all: [
          {
            id: 'new_regression',
            ask: 'Does `report` describe a new regression?',
            type: 'yes_no',
            criteria: { true: 'New regression.', false: 'No new regression.' },
            min: 0.75,
          },
        ],
        onUncertain: 'skip',
      },
    });

    await deliverFastAgentParentEvent({
      parent: pendingParent,
      event: {
        type: 'task_settled',
        taskId: 'child-task-1',
        runId: 42,
        customAutomationId: 'automation-1',
        title: 'Flaky tests',
        status: 'failed',
        error: 'sandbox exited before reporting',
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
    });

    expect(mocks.answerQuestion).not.toHaveBeenCalled();
    expect(mocks.evaluateDecisionModel).not.toHaveBeenCalled();
    expect(mocks.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C123',
        text: '"Flaky tests" failed: sandbox exited before reporting',
      }),
    );
  });

  it('does not publish an automation handoff as its result', async () => {
    const pendingParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'slack' as const,
        workspaceId: 'T123',
        conversationId: 'automation-1:occurrence-1',
        replyTarget: { channelId: 'C123' },
      },
    };
    mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) =>
      adapter.postReply({
        purpose: 'closeout',
        message: 'I’m checking the result now.',
        kickoff: true,
      }),
    );

    await deliverFastAgentParentEvent({
      parent: pendingParent,
      event: {
        type: 'automation_triggered',
        eventId: 'automation-1:occurrence-1',
        automationId: 'automation-1',
        automationName: 'Weekly scan',
        prompt: 'Find flaky tests.',
        trigger: 'schedule',
      },
    });

    expect(mocks.postMessage).not.toHaveBeenCalled();
    expect(mocks.updateMessage).not.toHaveBeenCalled();
    expect(mocks.recordCustomAutomationResult).not.toHaveBeenCalled();
  });

  it('suppresses automation handoffs before provider-specific delivery', async () => {
    const discordParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'discord' as const,
        workspaceId: 'guild-1',
        conversationId: 'automation-1:occurrence-1',
        replyTarget: { channelId: 'channel-1' },
      },
    };
    mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) =>
      adapter.postReply({
        purpose: 'closeout',
        message: 'I’m checking the result now.',
        kickoff: true,
      }),
    );

    await deliverFastAgentParentEvent({
      parent: discordParent,
      event: {
        type: 'automation_triggered',
        eventId: 'automation-1:occurrence-1',
        automationId: 'automation-1',
        automationName: 'Weekly scan',
        prompt: 'Find flaky tests.',
        trigger: 'schedule',
      },
    });

    expect(mocks.discordPostMessage).not.toHaveBeenCalled();
    expect(mocks.discordEditMessage).not.toHaveBeenCalled();
    expect(mocks.recordCustomAutomationResult).not.toHaveBeenCalled();
  });

  it('does not re-evaluate runWhen after delegated automation work completes', async () => {
    const pendingParent = {
      ...parent,
      conversation: {
        surface: 'slack' as const,
        workspaceId: 'T123',
        conversationId: 'automation-1:occurrence-1',
        replyTarget: { channelId: 'C123' },
      },
    };
    const runWhen = {
      all: [
        {
          id: 'new_regression',
          ask: 'Does `report` describe a new regression?',
          type: 'yes_no' as const,
          criteria: { true: 'New regression.', false: 'No new regression.' },
          min: 0.75,
        },
      ],
      onUncertain: 'skip' as const,
    };
    mocks.findCustomAutomation.mockResolvedValue({
      id: 'automation-1',
      name: 'Weekly scan',
      runWhen,
    });
    mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) =>
      adapter.postReply({
        purpose: 'closeout',
        message: 'No new regression was found.',
      }),
    );

    await deliverFastAgentParentEvent({
      parent: pendingParent,
      event: {
        type: 'task_settled',
        taskId: 'child-task-1',
        runId: 42,
        customAutomationId: 'automation-1',
        status: 'completed',
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
    });

    expect(mocks.evaluateDecisionModel).not.toHaveBeenCalled();
    expect(mocks.postMessage).toHaveBeenCalledOnce();
    expect(mocks.recordCustomAutomationResult).toHaveBeenCalledWith(
      expect.objectContaining({
        content: 'No new regression was found.',
      }),
    );
    expect(
      mocks.recordCustomAutomationResult.mock.calls[0]?.[0],
    ).not.toHaveProperty('launchCriteriaSnapshot');
  });

  it('evaluates and privately records launch criteria before reporting', async () => {
    const pendingParent = {
      ...parent,
      conversation: {
        surface: 'slack' as const,
        workspaceId: 'T123',
        conversationId: 'automation-1:occurrence-1',
        replyTarget: { channelId: 'C123' },
      },
    };
    const launchCriteria = 'Only investigate new regressions.';
    const runWhen = {
      all: [
        {
          id: 'regression',
          ask: 'Does `findingsReport` describe a new regression?',
          type: 'yes_no' as const,
          criteria: { true: 'New regression.', false: 'No new regression.' },
          min: 0.75,
        },
      ],
      onUncertain: 'run' as const,
    };
    const answers = {
      criteriaMet: { type: 'noul' as const, noul: 0.95 },
      run_when_regression: { type: 'noul' as const, noul: 0.9 },
    };
    mocks.listRecentCustomAutomationResults.mockResolvedValue([
      {
        content: 'Previous regression investigation.',
        createdAt: new Date('2026-09-20T00:00:00Z'),
        launchCriteriaOutcome: 'passed',
        runWhenOutcome: null,
      },
    ]);
    mocks.evaluateDecisionModel.mockResolvedValue(answers);
    mocks.recordCustomAutomationResult
      .mockResolvedValueOnce({
        id: 'gate-result-1',
        launchCriteriaOutcome: { launchCriteria: 'passed', runWhen: 'passed' },
      })
      .mockResolvedValueOnce({ id: 'report-result-1' });
    const order: string[] = [];
    mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) => {
      const decision = await adapter.evaluateAutomationLaunchCriteria({
        findingsReport: 'A new checkout regression is affecting users.',
        rawToolResults: [
          {
            integrationId: 'sentry',
            toolName: 'search_issues',
            result: '{"issue":"regression"}',
          },
        ],
      });
      order.push(`gate:${decision.decision}`);
      await adapter.prepareAutomationLaunch?.();
      order.push('prepared');
      await adapter.postReply({
        purpose: 'closeout',
        message: 'A new regression is affecting users.',
      });
    });

    await deliverFastAgentParentEvent({
      parent: pendingParent,
      event: {
        type: 'automation_triggered',
        eventId: 'automation-1:occurrence-1',
        automationId: 'automation-1',
        automationName: 'Weekly scan',
        prompt: 'Find current regressions.',
        launchCriteria,
        runWhen,
        targetKind: 'slack_channel',
        trigger: 'schedule',
      },
    });

    expect(mocks.evaluateDecisionModel).toHaveBeenCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({
          automationPrompt: 'Find current regressions.',
          launchCriteria,
          findingsReport: 'A new checkout regression is affecting users.',
          rawToolResults: [
            expect.objectContaining({ integrationId: 'sentry' }),
          ],
          recentResults: [
            expect.objectContaining({
              content: 'Previous regression investigation.',
            }),
          ],
        }),
        highVolume: true,
      }),
    );
    expect(mocks.recordCustomAutomationResult).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        dedupeKey: 'fast-launch-gate:automation-1:occurrence-1',
        visibility: 'private',
        launchCriteriaSnapshot: { launchCriteria, runWhen },
        launchCriteriaAnswers: {
          criteriaMet: { type: 'noul', noul: 0.95 },
          runWhen: { regression: { type: 'noul', noul: 0.9 } },
        },
        launchCriteriaOutcome: { launchCriteria: 'passed', runWhen: 'passed' },
        content: 'A new checkout regression is affecting users.',
      }),
    );
    expect(order).toEqual(['gate:continue', 'prepared']);
    expect(mocks.postMessage).toHaveBeenCalledOnce();
  });

  it('marks criteria-bearing Telegram DM automations as requiring their root', async () => {
    const pendingParent = {
      ...parent,
      conversation: {
        surface: 'telegram' as const,
        workspaceId: 'telegram-dm-1',
        conversationId: 'automation-1:occurrence-1',
        replyTarget: { channelId: 'telegram-dm-1' },
      },
    };
    mocks.answerQuestion.mockResolvedValueOnce('');

    await deliverFastAgentParentEvent({
      parent: pendingParent,
      event: {
        type: 'automation_triggered',
        eventId: 'automation-1:occurrence-1',
        automationId: 'automation-1',
        automationName: 'Weekly scan',
        prompt: 'Find current regressions.',
        launchCriteria: 'Only investigate new regressions.',
        targetKind: 'telegram_user',
        trigger: 'schedule',
      },
    });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        automationLaunchCriteriaRequired: true,
        automationLaunchRootRequired: true,
      }),
    );
  });

  it('creates a Discord automation thread only after Jev continues', async () => {
    const pendingParent = {
      ...parent,
      conversation: {
        surface: 'discord' as const,
        workspaceId: 'guild-1',
        conversationId: 'automation-1:occurrence-1',
        replyTarget: { channelId: 'channel-1' },
      },
    };
    const order: string[] = [];
    const launchCriteria = 'Only investigate new regressions.';
    mocks.evaluateDecisionModel.mockResolvedValue({
      criteriaMet: { type: 'noul', noul: 0.92 },
    });
    mocks.recordCustomAutomationResult.mockResolvedValueOnce({
      id: 'gate-result-1',
      launchCriteriaOutcome: { launchCriteria: 'passed' },
    });
    mocks.createDiscordThread.mockImplementationOnce(async () => {
      order.push('root');
      return {
        channelId: 'automation-thread-1',
        parentChannelId: 'channel-1',
        messageId: 'automation-root-1',
        name: 'Weekly scan',
        kind: 'thread',
      };
    });
    mocks.discordEditMessage.mockImplementationOnce(async () => {
      order.push('report');
      return true;
    });
    mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) => {
      const decision = await adapter.evaluateAutomationLaunchCriteria({
        findingsReport: 'A new regression affects checkout.',
        rawToolResults: [],
      });
      order.push(`gate:${decision.decision}`);
      expect(mocks.createDiscordThread).not.toHaveBeenCalled();
      await adapter.prepareAutomationLaunch?.();
      await adapter.postReply({
        purpose: 'closeout',
        message: 'A new regression affects checkout.',
      });
    });

    await deliverFastAgentParentEvent({
      parent: pendingParent,
      event: {
        type: 'automation_triggered',
        eventId: 'automation-1:occurrence-1',
        automationId: 'automation-1',
        automationName: 'Weekly scan',
        prompt: 'Find current regressions.',
        launchCriteria,
        targetKind: 'discord_channel',
        trigger: 'schedule',
      },
    });

    expect(order).toEqual(['gate:continue', 'root', 'report']);
    expect(mocks.bindConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        conversation: expect.objectContaining({
          surface: 'discord',
          conversationId: 'automation-1:occurrence-1',
          replyTarget: expect.objectContaining({
            channelId: 'channel-1',
            threadId: 'automation-thread-1',
          }),
        }),
      }),
    );
  });

  it('posts suggestions beneath the Slack report when an automation task settles', async () => {
    const pendingParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'slack' as const,
        workspaceId: 'T123',
        conversationId: 'automation-1:occurrence-1',
        replyTarget: { channelId: 'C123' },
      },
    };
    const suggestions = [
      { title: 'Quarantine the flaky spec', brief: 'Skip it until fixed.' },
    ];
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => unknown };
      }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'Two flaky specs found.',
          suggestions,
        }),
    );

    await deliverFastAgentParentEvent({
      parent: pendingParent,
      event: {
        type: 'task_settled',
        taskId: 'child-task-1',
        runId: 42,
        customAutomationId: 'automation-1',
        status: 'completed',
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
    });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        platformEventKind: 'delegated_task',
        automationReport: true,
      }),
    );
    expect(mocks.appendSuggestionInstruction).toHaveBeenCalledWith(
      'Two flaky specs found.',
      'slack',
      true,
    );
    expect(mocks.postSlackSuggestions).toHaveBeenCalledWith({
      originSessionId,
      slack: expect.any(Object),
      channelId: 'C123',
      threadTs: '101.001',
      eventId: 'automation-1:task:child-task-1',
      createdByUserId: 'u1',
      suggestions,
    });
    expect(mocks.recordCustomAutomationResult).toHaveBeenCalledWith(
      expect.objectContaining({ sourceTaskId: 'child-task-1' }),
    );
  });

  it('posts Discord suggestions when an automation task settles', async () => {
    const discordParent = {
      ...parent,
      conversation: {
        surface: 'discord' as const,
        workspaceId: 'guild-1',
        conversationId: 'thread-1',
        replyTarget: { channelId: 'channel-1', threadId: 'thread-1' },
      },
    };
    const suggestions = [
      { title: 'Verify retry behavior', brief: 'Exercise the failure path.' },
    ];
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => unknown };
      }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'Retry failures increased.',
          suggestions,
        }),
    );

    await deliverFastAgentParentEvent({
      parent: discordParent,
      event: {
        type: 'task_settled',
        taskId: 'child-task-2',
        runId: 43,
        customAutomationId: 'automation-2',
        status: 'completed',
        taskUrl: 'https://roomote.example/task/child-task-2',
        pullRequests: [],
      },
    });

    expect(mocks.appendSuggestionInstruction).toHaveBeenCalledWith(
      'Retry failures increased.',
      'discord',
      true,
    );
    expect(mocks.postDiscordSuggestions).toHaveBeenCalledWith({
      originSessionId,
      provider: expect.any(Object),
      channelId: 'channel-1',
      threadId: 'thread-1',
      eventId: 'automation-2:task:child-task-2',
      createdByUserId: 'u1',
      suggestions,
    });
  });

  it('does not treat an ordinary delegated-task settle as an automation report', async () => {
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => unknown };
      }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'Done.',
        }),
    );

    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'task_settled',
        taskId: 'child-task-3',
        runId: 44,
        status: 'completed',
        taskUrl: 'https://roomote.example/task/child-task-3',
        pullRequests: [],
      },
    });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ automationReport: false }),
    );
    expect(mocks.appendSuggestionInstruction).not.toHaveBeenCalled();
    expect(mocks.postSlackSuggestions).not.toHaveBeenCalled();
  });

  it.each(['', '[View video](https://roomote.example/video)'])(
    'delivers videos beneath a newly created automation root with fallback %j',
    async (fallback) => {
      let persistedThread: string | undefined;
      mocks.bindConversation.mockImplementationOnce(
        async ({ conversation }) => {
          await Promise.resolve();
          persistedThread = conversation.replyTarget.threadId;
          return { id: parent.sessionId, conversation };
        },
      );
      mocks.deliverVideos.mockImplementationOnce(async ({ threadTs }) => {
        expect(persistedThread).toBe(threadTs);
        return fallback;
      });
      mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'Result.',
          videoArtifactIds: ['video-1'],
        }),
      );
      await deliverFastAgentParentEvent({
        parent: {
          ...parent,
          conversation: {
            ...parent.conversation,
            replyTarget: { channelId: 'C123' },
          },
        },
        event: {
          type: 'task_settled',
          taskId: 'child-task-1',
          runId: 42,
          customAutomationId: 'automation-1',
          status: 'completed',
          taskUrl: 'https://roomote.example/task/child-task-1',
          pullRequests: [],
        },
      });
      expect(mocks.deliverVideos).toHaveBeenCalledExactlyOnceWith({
        artifactIds: ['video-1'],
        sessionId: parent.sessionId,
        channelId: 'C123',
        threadTs: '101.001',
      });
      expect(mocks.postMessage.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.bindConversation.mock.invocationCallOrder[0]!,
      );
      expect(mocks.bindConversation.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.deliverVideos.mock.invocationCallOrder[0]!,
      );
      if (fallback) {
        expect(mocks.updateMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            ts: '101.001',
            message: expect.objectContaining({
              text: `Result.\n\n${fallback}`,
              blocks: expect.arrayContaining([
                expect.objectContaining({
                  type: 'container',
                  child_blocks: expect.arrayContaining([
                    expect.objectContaining({ type: 'rich_text' }),
                  ]),
                }),
              ]),
            }),
          }),
        );
      } else expect(mocks.updateMessage).not.toHaveBeenCalled();
    },
  );

  it.each(['binding', 'transport', 'fallback update'] as const)(
    'retries an automation video after a %s failure without losing its persisted root',
    async (failure) => {
      const pendingParent = {
        ...parent,
        conversation: {
          ...parent.conversation,
          replyTarget: { channelId: 'C123' },
        },
      };
      let storedConversation = pendingParent.conversation;
      mocks.findSession.mockImplementation(async () => ({
        id: parent.sessionId,
        userId: 'u1',
        conversation: storedConversation,
        messages: [],
      }));
      mocks.bindConversation.mockImplementation(async ({ conversation }) => {
        await Promise.resolve();
        storedConversation = conversation;
        return { id: parent.sessionId, conversation };
      });
      mocks.deliverVideos.mockReset();
      mocks.deliverVideos.mockImplementation(
        async ({ channelId, threadTs }) => {
          expect(storedConversation.replyTarget).toEqual({
            channelId,
            threadId: threadTs,
          });
          return '';
        },
      );
      if (failure === 'binding')
        mocks.bindConversation.mockRejectedValueOnce(
          new Error('binding failed'),
        );
      if (failure === 'transport')
        mocks.deliverVideos.mockRejectedValueOnce(
          new Error('transport failed'),
        );
      if (failure === 'fallback update') {
        mocks.deliverVideos.mockResolvedValueOnce(
          '[View video](https://roomote.example/video)',
        );
        mocks.updateMessage.mockResolvedValueOnce(false);
      }
      mocks.answerQuestion.mockImplementation(async ({ adapter }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'Result.',
          videoArtifactIds: ['video-1'],
        }),
      );
      const event = {
        type: 'task_settled' as const,
        taskId: 'child-task-1',
        runId: 42,
        customAutomationId: 'automation-1',
        status: 'completed' as const,
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      };
      await expect(
        deliverFastAgentParentEvent({ parent: pendingParent, event }),
      ).rejects.toMatchObject({ replyPosted: false });
      expect(mocks.releaseRootBindingLock).toHaveBeenCalledOnce();
      if (failure === 'binding')
        expect(mocks.deliverVideos).not.toHaveBeenCalled();
      else
        expect(storedConversation.replyTarget).toEqual({
          channelId: 'C123',
          threadId: '101.001',
        });

      await expect(
        deliverFastAgentParentEvent({ parent: pendingParent, event }),
      ).resolves.toBe('delivered');
      expect(mocks.deliverVideos).toHaveBeenLastCalledWith({
        artifactIds: ['video-1'],
        sessionId: parent.sessionId,
        channelId: 'C123',
        threadTs: '101.001',
      });
      // Once binding succeeded, retry resolves the saved root and updates it instead of posting another.
      expect(mocks.postMessage).toHaveBeenCalledTimes(
        failure === 'binding' ? 2 : 1,
      );
      if (failure === 'binding') {
        expect(mocks.postMessage.mock.calls[0]![0].client_msg_id).toBe(
          mocks.postMessage.mock.calls[1]![0].client_msg_id,
        );
      } else expect(mocks.bindConversation).toHaveBeenCalledOnce();
    },
  );

  it('uses the stored destination rather than stale queued reply coordinates for videos', async () => {
    const conversation = {
      ...parent.conversation,
      replyTarget: { channelId: 'C-MOVED', threadId: '200.001' },
    };
    mocks.findSession.mockResolvedValue({
      id: parent.sessionId,
      userId: 'u1',
      conversation,
      messages: [],
    });
    mocks.deliverVideos.mockImplementationOnce(
      async ({ channelId, threadTs }) => {
        expect({ channelId, threadId: threadTs }).toEqual(
          conversation.replyTarget,
        );
        return '';
      },
    );
    mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) =>
      adapter.postReply({
        purpose: 'closeout',
        message: 'Result.',
        videoArtifactIds: ['video-1'],
      }),
    );
    await deliverFastAgentParentEventWithLock(
      {
        parent,
        event: {
          type: 'human_follow_up',
          eventId: '100.003',
          currentMessageId: '100.003',
          userId: 'user-2',
          question: 'Send that video.',
        },
      },
      mocks.releaseTurnLock,
    );
    expect(mocks.deliverVideos).toHaveBeenCalledExactlyOnceWith({
      artifactIds: ['video-1'],
      sessionId: parent.sessionId,
      channelId: 'C-MOVED',
      threadTs: '200.001',
    });
    expect(mocks.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'C-MOVED', thread_ts: '200.001' }),
    );
    expect(mocks.bindConversation).not.toHaveBeenCalled();
  });

  it('creates the first Slack message when a pending Fast automation settles', async () => {
    const pendingParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'slack' as const,
        workspaceId: 'T123',
        conversationId: 'automation-1:occurrence-1',
        replyTarget: { channelId: 'C123' },
      },
    };

    await deliverFastAgentParentEvent({
      parent: pendingParent,
      event: {
        type: 'task_settled',
        taskId: 'child-task-1',
        runId: 42,
        customAutomationId: 'automation-1',
        status: 'completed',
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
    });

    expect(mocks.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C123',
        client_msg_id: expect.any(String),
        text: 'The proof is ready.',
        blocks: [
          expect.objectContaining({
            type: 'container',
            title: expect.objectContaining({ text: 'Weekly scan' }),
            child_blocks: expect.arrayContaining([
              expect.objectContaining({ type: 'rich_text' }),
              expect.objectContaining({
                type: 'actions',
                elements: expect.arrayContaining([
                  expect.objectContaining({
                    action_id: 'late_bound_automation_view_session',
                  }),
                  expect.objectContaining({
                    action_id: 'late_bound_automation_configure',
                  }),
                ]),
              }),
            ]),
          }),
        ],
      }),
    );
    expect(mocks.updateMessage).not.toHaveBeenCalled();
    expect(mocks.bindConversation).toHaveBeenCalledWith({
      userId: 'u1',
      conversation: {
        ...pendingParent.conversation,
        replyTarget: { channelId: 'C123', threadId: '101.001' },
      },
    });
    expect(
      mocks.acquireRootBindingLock.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.postMessage.mock.invocationCallOrder[0]!);
    expect(mocks.postMessage.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.bindConversation.mock.invocationCallOrder[0]!,
    );
    expect(mocks.bindConversation.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.releaseRootBindingLock.mock.invocationCallOrder[0]!,
    );
  });

  it('replaces an input root with the completed automation result', async () => {
    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'task_settled',
        taskId: 'child-task-1',
        runId: 42,
        customAutomationId: 'automation-1',
        status: 'completed',
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
    });

    expect(mocks.updateMessage).toHaveBeenCalledWith({
      channel: 'C123',
      ts: '100.001',
      message: expect.objectContaining({
        text: 'The proof is ready.',
        blocks: expect.arrayContaining([
          expect.objectContaining({
            type: 'container',
            child_blocks: expect.arrayContaining([
              expect.objectContaining({ type: 'rich_text' }),
              expect.objectContaining({
                type: 'actions',
                elements: expect.arrayContaining([
                  expect.objectContaining({
                    action_id: 'late_bound_automation_view_session',
                  }),
                ]),
              }),
            ]),
          }),
        ]),
      }),
    });
    expect(mocks.postMessage).not.toHaveBeenCalled();
  });

  it('relays child lifecycle events into a stored automation conversation', async () => {
    const automationParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'automation' as const,
        workspaceId: 'automation-1',
        conversationId: 'occurrence-1',
      },
    };

    await deliverFastAgentParentEvent({
      parent: automationParent,
      event: {
        type: 'task_settled',
        taskId: 'child-task-1',
        runId: 42,
        status: 'completed',
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
    });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        conversation: automationParent.conversation,
        platformEventKind: 'delegated_task',
        turnSource: 'platform_event',
      }),
    );
    expect(mocks.postMessage).not.toHaveBeenCalled();
  });

  it('authorizes integration-key consumption only for the active Session owner recorded on the settled run', async () => {
    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'task_settled',
        taskId: 'child-task-1',
        runId: 42,
        actingUserId: 'u1',
        status: 'completed',
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
    });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceCredentialPlatformActorUserId: 'u1',
      }),
    );
  });

  it.each([
    ['missing actor', undefined, 'no_acting_user'],
    ['different Session owner', 'u2', 'actor_owner_mismatch'],
  ] as const)(
    'keeps integration-key tools unavailable for a settled task with %s',
    async (_label, actingUserId, denialReason) => {
      await deliverFastAgentParentEvent({
        parent,
        event: {
          type: 'task_settled',
          taskId: 'child-task-1',
          runId: 42,
          ...(actingUserId ? { actingUserId } : {}),
          status: 'completed',
          taskUrl: 'https://roomote.example/task/child-task-1',
          pullRequests: [],
        },
      });

      expect(mocks.answerQuestion).toHaveBeenCalledWith(
        expect.objectContaining({
          serviceCredentialPlatformDenialReason: denialReason,
        }),
      );
      expect(mocks.answerQuestion.mock.calls[0]![0]).not.toHaveProperty(
        'serviceCredentialPlatformActorUserId',
      );
    },
  );

  it.each(['schedule', 'manual'] as const)(
    "lets a %s custom automation run use its creator's integration keys",
    async (trigger) => {
      mocks.findCustomAutomation.mockResolvedValue({
        id: 'automation-1',
        name: 'Weekly scan',
        createdByUserId: 'u1',
      });

      await deliverFastAgentParentEvent({
        parent,
        event: {
          type: 'automation_triggered',
          eventId: 'occurrence-1',
          automationId: 'automation-1',
          automationName: 'Weekly scan',
          prompt: 'Find actionable regressions.',
          trigger,
        },
      });

      expect(mocks.answerQuestion).toHaveBeenCalledWith(
        expect.objectContaining({
          platformEventKind: 'automation',
          serviceCredentialPlatformActorUserId: 'u1',
        }),
      );
    },
  );

  it.each([
    ['a webhook trigger', 'webhook', 'u1', 'no_acting_user'],
    [
      'a creator who does not own the Session',
      'schedule',
      'u2',
      'actor_owner_mismatch',
    ],
    ['no recorded creator', 'schedule', null, 'no_acting_user'],
  ] as const)(
    'keeps integration keys unavailable for a custom automation run with %s',
    async (_label, trigger, createdByUserId, denialReason) => {
      mocks.findCustomAutomation.mockResolvedValue({
        id: 'automation-1',
        name: 'Weekly scan',
        createdByUserId,
      });

      await deliverFastAgentParentEvent({
        parent,
        event: {
          type: 'automation_triggered',
          eventId: 'occurrence-1',
          automationId: 'automation-1',
          automationName: 'Weekly scan',
          prompt: 'Find actionable regressions.',
          trigger,
        },
      });

      expect(mocks.answerQuestion).toHaveBeenCalledWith(
        expect.objectContaining({
          serviceCredentialPlatformDenialReason: denialReason,
        }),
      );
      expect(mocks.answerQuestion.mock.calls[0]![0]).not.toHaveProperty(
        'serviceCredentialPlatformActorUserId',
      );
    },
  );

  it.each([undefined, 'anthropic/claude-sonnet-5'])(
    'keeps child model selection independent of the automation session: %s',
    async (childModel) => {
      const automationParent = {
        sessionId: parent.sessionId,
        conversation: {
          surface: 'automation' as const,
          workspaceId: 'automation-1',
          conversationId: 'occurrence-1',
        },
      };
      mocks.findSession.mockResolvedValueOnce({
        id: automationParent.sessionId,
        userId: 'u1',
        conversation: automationParent.conversation,
        model: 'openai/gpt-5.6-luna',
        reasoningEffort: 'high',
      });
      mocks.answerQuestion.mockImplementationOnce(
        async ({
          adapter,
        }: {
          adapter: {
            launchTask: typeof mocks.launchTask;
            resolveMcpServerConfigs: () => Promise<unknown>;
          };
        }) => {
          await adapter.resolveMcpServerConfigs();
          return adapter.launchTask({
            prompt: 'Inspect the repository.',
            environmentId: null,
            ...(childModel
              ? { model: childModel, reasoningEffort: 'low' }
              : {}),
            parentSessionId: automationParent.sessionId,
            postKickoff: vi.fn(),
          });
        },
      );

      await deliverFastAgentParentEvent({
        parent: automationParent,
        event: {
          type: 'automation_triggered',
          eventId: 'occurrence-1',
          automationId: 'automation-1',
          automationName: 'Weekly scan',
          prompt: 'Find actionable regressions.',
          trigger: 'schedule',
        },
      });

      expect(mocks.resolveUserMcpServerConfigs).toHaveBeenCalledWith({
        userId: 'u1',
        apiBaseUrl: 'https://roomote.example.com',
        includeRoomoteMemberTools: true,
      });
      expect(mocks.enqueueTask).toHaveBeenCalledWith({
        initiator: expect.objectContaining({
          kind: 'automation',
          key: 'custom_automation',
          actingUserId: 'u1',
        }),
        task: expect.objectContaining({
          payload: expect.objectContaining({
            fastAgentSessionId: automationParent.sessionId,
            fastAgentParent: automationParent,
          }),
        }),
      });
      const payload = mocks.enqueueTask.mock.calls[0]![0].task.payload;
      if (childModel) {
        expect(payload.harnessModelOverrides).toEqual({
          'opencode-server': childModel,
        });
        expect(payload.reasoningEffort).toBe('low');
      } else {
        expect(payload).not.toHaveProperty('harnessModelOverrides');
        expect(payload).not.toHaveProperty('reasoningEffort');
      }
    },
  );

  it('uses a stable delivery key when the same child update is retried', async () => {
    const childEvent = {
      type: 'child_message' as const,
      taskId: 'task-1',
      runId: 42,
      messageId: '22222222-2222-4222-8222-222222222222',
      purpose: 'progress' as const,
      message: 'The child is running targeted tests.',
    };

    await deliverFastAgentParentEvent({ parent, event: childEvent });
    await deliverFastAgentParentEvent({ parent, event: childEvent });

    expect(mocks.postMessage.mock.calls[0]?.[0]?.client_msg_id).toBe(
      mocks.postMessage.mock.calls[1]?.[0]?.client_msg_id,
    );
  });

  it('does not start a model turn when the shared chat lock is unavailable', async () => {
    mocks.acquireTurnLock.mockResolvedValueOnce(null);

    await expect(
      deliverFastAgentParentEvent({ parent, event }),
    ).rejects.toThrow('turn lock did not become available');
    expect(mocks.answerQuestion).not.toHaveBeenCalled();
  });

  it.each(['discord', 'telegram'] as const)(
    'wires %s parent-turn typing and stops on parking',
    async (surface) => {
      const replyTarget = { channelId: '123', threadId: '456' };
      const typing =
        surface === 'discord' ? mocks.discordTyping : mocks.telegramTyping;
      mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) => {
        expect(typing).not.toHaveBeenCalled();
        vi.useFakeTimers();
        try {
          adapter.activity.start();
          await vi.advanceTimersByTimeAsync(
            surface === 'telegram'
              ? FAST_AGENT_TELEGRAM_PROCESSING_DELAY_MS
              : 0,
          );
          expect(typing).toHaveBeenCalledWith(
            surface === 'telegram'
              ? expect.objectContaining({
                  ...replyTarget,
                  draftId: expect.any(Number),
                })
              : replyTarget,
          );
          await vi.advanceTimersByTimeAsync(
            surface === 'discord' ? 8_000 : 25_000,
          );
          expect(typing).toHaveBeenCalledTimes(2);
          const reply = { purpose: 'closeout', message: 'Working' };
          await adapter.postReply(reply);
          await vi.advanceTimersByTimeAsync(
            surface === 'telegram'
              ? FAST_AGENT_TELEGRAM_PROCESSING_DELAY_MS
              : 0,
          );
          expect(typing).toHaveBeenCalledTimes(3);
          await adapter.replaceReply({ messageId: '123' }, reply);
          await vi.advanceTimersByTimeAsync(
            surface === 'telegram'
              ? FAST_AGENT_TELEGRAM_PROCESSING_DELAY_MS
              : 0,
          );
          expect(typing).toHaveBeenCalledTimes(4);
          const editMessage =
            surface === 'discord'
              ? mocks.discordEditMessage
              : mocks.telegramEditMessage;
          editMessage.mockRejectedValueOnce(new Error('edit failed'));
          await expect(
            adapter.replaceReply({ messageId: '123' }, reply),
          ).rejects.toThrow('edit failed');
          expect(typing).toHaveBeenCalledTimes(4);
          const postMessage =
            surface === 'discord'
              ? mocks.discordPostMessage
              : mocks.telegramPostMessage;
          postMessage.mockRejectedValueOnce(new Error('post failed'));
          await expect(
            adapter.postReply({ purpose: 'progress', message: 'Failed' }),
          ).rejects.toThrow('post failed');
          expect(typing).toHaveBeenCalledTimes(4);
          let resolveLate!: (value: { messageId: string }) => void;
          const late = new Promise<{ messageId: string }>((resolve) => {
            resolveLate = resolve;
          });
          postMessage.mockReturnValueOnce(late);
          const posting = adapter.postReply({
            purpose: 'progress',
            message: 'Late',
          });
          await adapter.activity.settle({ keepProcessing: true });
          adapter.activity.start();
          resolveLate({ messageId: '789' });
          await posting;
          await vi.advanceTimersByTimeAsync(16_000);
          expect(typing).toHaveBeenCalledTimes(4);
        } finally {
          await adapter.activity.dispose();
          vi.useRealTimers();
        }
      });
      await deliverFastAgentParentEvent({
        parent: {
          ...parent,
          conversation: {
            surface,
            workspaceId: 'workspace',
            conversationId: 'conversation',
            replyTarget,
          },
        },
        event,
      });
    },
  );

  it('syncs a generated automation title to its managed Telegram DM topic', async () => {
    const telegramParent = {
      ...parent,
      conversation: {
        surface: 'telegram' as const,
        workspaceId: 'telegram-dm-1',
        conversationId: 'automation-1:occurrence-1',
        replyTarget: {
          channelId: 'telegram-dm-1',
          threadId: 'telegram-topic-1',
        },
      },
    };
    mocks.isManagedTelegramTopic.mockResolvedValueOnce(true);
    mocks.findSession.mockResolvedValue({
      id: telegramParent.sessionId,
      userId: 'u1',
      title: 'Generated automation title',
      conversation: telegramParent.conversation,
      messages: [],
    });
    mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) => {
      adapter.activity.updateTitle('Generated automation title');
      await adapter.activity.dispose();
    });

    await deliverFastAgentParentEvent({
      parent: telegramParent,
      event: {
        type: 'automation_triggered',
        eventId: 'automation-1:occurrence-1',
        automationId: 'automation-1',
        automationName: 'Weekly scan',
        prompt: 'Find actionable regressions.',
        trigger: 'schedule',
      },
    });

    expect(mocks.isManagedTelegramTopic).toHaveBeenCalledWith({
      sessionId: telegramParent.sessionId,
      workspaceId: 'telegram-dm-1',
      channelId: 'telegram-dm-1',
      threadId: 'telegram-topic-1',
    });
    expect(mocks.telegramEditForumTopic).toHaveBeenCalledWith({
      channelId: 'telegram-dm-1',
      threadId: 'telegram-topic-1',
      name: 'Generated automation title',
    });
  });

  it('renders the automation title as a Telegram heading for a settled task report', async () => {
    const message = 'No issues found.';
    const telegramParent = {
      ...parent,
      conversation: {
        surface: 'telegram' as const,
        workspaceId: 'telegram-chat-1',
        conversationId: 'automation-1:occurrence-1',
        replyTarget: { channelId: 'telegram-chat-1' },
      },
    };
    mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) =>
      adapter.postReply({
        purpose: 'closeout',
        message,
      }),
    );

    await deliverFastAgentParentEvent({
      parent: telegramParent,
      event: {
        type: 'task_settled',
        taskId: 'child-task-1',
        runId: 42,
        customAutomationId: 'automation-1',
        status: 'completed',
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
    });

    expect(mocks.telegramPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'telegram-chat-1',
        text: `<h3>Weekly scan</h3>\n\n${message}`,
        footerText: `Reply anytime · [Open in Roomote](https://api.roomote.example/sessions/${parent.sessionId}?utm_source=telegram&utm_medium=link&utm_campaign=telegram.fast_reply)`,
        textFormat: 'markdown',
      }),
    );
  });

  it('renders Markdown-sensitive automation names as literal Telegram heading text', async () => {
    const telegramParent = {
      ...parent,
      conversation: {
        surface: 'telegram' as const,
        workspaceId: 'telegram-chat-1',
        conversationId: 'automation-1:occurrence-1',
        replyTarget: { channelId: 'telegram-chat-1' },
      },
    };
    mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) =>
      adapter.postReply({
        purpose: 'closeout',
        message: 'No issues found.',
      }),
    );

    await deliverFastAgentParentEvent({
      parent: telegramParent,
      event: {
        type: 'automation_triggered',
        eventId: 'automation-1:occurrence-1',
        automationId: 'automation-1',
        automationName:
          'Weekly **scan** [Open](https://example.test) <b>raw</b> & more',
        prompt: 'Find actionable regressions.',
        trigger: 'schedule',
      },
    });

    expect(mocks.telegramPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        text: [
          '<h3>Weekly **scan** [Open](https://example.test) &lt;b&gt;raw&lt;/b&gt; &amp; more</h3>',
          'No issues found.',
        ].join('\n\n'),
        textFormat: 'markdown',
      }),
    );
  });

  it.each(['new report', 'existing report', 'task settled'] as const)(
    'reasserts Discord typing after %s and its suggestion messages',
    async (scenario) => {
      mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) => {
        vi.useFakeTimers();
        try {
          adapter.activity.start();
          await vi.advanceTimersByTimeAsync(0);
          mocks.postDiscordSuggestions.mockImplementationOnce(async () => {
            await vi.advanceTimersByTimeAsync(0);
            expect(mocks.discordTyping).toHaveBeenCalledTimes(2);
          });
          await adapter.postReply({
            purpose: 'closeout',
            message: 'Report ready',
            suggestions: [
              { title: 'Check retries', brief: 'Exercise retries.' },
            ],
          });
          await vi.advanceTimersByTimeAsync(0);
          expect(mocks.discordTyping).toHaveBeenCalledTimes(3);
          await adapter.activity.settle({ keepProcessing: true });
          await vi.advanceTimersByTimeAsync(16_000);
          expect(mocks.discordTyping).toHaveBeenCalledTimes(3);
        } finally {
          await adapter.activity.dispose();
          vi.useRealTimers();
        }
      });
      await deliverFastAgentParentEvent({
        parent: {
          ...parent,
          conversation: {
            surface: 'discord',
            workspaceId: 'guild-1',
            conversationId: 'thread-1',
            replyTarget: { channelId: 'channel-1', threadId: 'thread-1' },
          },
        },
        event:
          scenario === 'task settled'
            ? {
                type: 'task_settled',
                taskId: 'child-task-2',
                runId: 43,
                customAutomationId: 'automation-2',
                status: 'completed',
                taskUrl: 'https://roomote.example/task/child-task-2',
                pullRequests: [],
              }
            : {
                type: 'automation_triggered',
                eventId: 'occurrence-2',
                automationId: 'automation-2',
                automationName: 'Retry scan',
                prompt: 'Find retry failures.',
                trigger: 'schedule',
                ...(scenario === 'existing report'
                  ? { rootMessageId: 'root-1' }
                  : {}),
              },
      });
    },
  );

  it('delivers a guild parent event to its routable channel, not its session identity', async () => {
    const discordParent = {
      ...parent,
      conversation: {
        surface: 'discord' as const,
        workspaceId: 'guild-1',
        conversationId: 'interaction-fast-guild',
        replyTarget: { channelId: 'channel-1' },
      },
    };

    await expect(
      deliverFastAgentParentEvent({ parent: discordParent, event }),
    ).resolves.toBe('delivered');

    expect(mocks.discordPostMessage).toHaveBeenCalledWith({
      channelId: 'channel-1',
      idempotencyKey: 'fast-parent-artifact:artifact-1:v1',
      text: expect.stringMatching(
        /^The proof is ready\.\n\n-# Reply anytime · \[Open in Roomote\]\(.*\/sessions\/.*\)$/,
      ),
      textFormat: 'markdown',
      images: [
        {
          url: 'https://api.roomote.example/api/artifacts/artifact-1/raw?signed=1',
          altText: 'result.png',
          contentType: 'image/png',
        },
      ],
    });
    expect(mocks.releaseTurnLock).toHaveBeenCalledOnce();
  });

  it('delivers a threaded Discord parent event inside the provider thread', async () => {
    await deliverFastAgentParentEvent({
      parent: {
        ...parent,
        conversation: {
          surface: 'discord',
          workspaceId: 'guild-1',
          conversationId: 'thread-1',
          replyTarget: { channelId: 'channel-1', threadId: 'thread-1' },
        },
      },
      event,
    });

    // The adapter hands back the posted message so a later edit (a retry
    // notice becoming the answer) can target it, also from a resumed run.
    await expect(
      mocks.answerQuestion.mock.results.at(-1)!.value,
    ).resolves.toEqual({ messageId: 'message-1' });
    expect(mocks.discordPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'channel-1',
        threadId: 'thread-1',
      }),
    );
  });

  it.each([
    {
      surface: 'teams' as const,
      workspaceId: 'tenant-1',
      channelId: 'teams-channel-1',
      threadId: 'teams-root-1',
      post: mocks.teamsPostMessage,
      edit: mocks.teamsUpdateMessage,
      messageId: 'teams-message-1',
    },
    {
      surface: 'telegram' as const,
      workspaceId: 'telegram-chat-1',
      channelId: 'telegram-chat-1',
      threadId: undefined,
      post: mocks.telegramPostMessage,
      edit: mocks.telegramEditMessage,
      messageId: 'telegram-message-2',
    },
  ])(
    'delivers a $surface parent event through its provider adapter',
    async ({
      surface,
      workspaceId,
      channelId,
      threadId,
      post,
      edit,
      messageId,
    }) => {
      await deliverFastAgentParentEvent({
        parent: {
          ...parent,
          conversation: {
            surface,
            workspaceId,
            conversationId: `${surface}-conversation-1`,
            replyTarget: {
              channelId,
              ...(threadId ? { threadId } : {}),
            },
          },
        },
        event,
      });

      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          channelId,
          ...(threadId ? { threadId } : {}),
          text:
            surface === 'telegram'
              ? 'The proof is ready.'
              : expect.stringMatching(
                  new RegExp(
                    `^The proof is ready\\.\\n\\nReply anytime · \\[Open in Roomote\\]\\(.*utm_source=${surface}.*\\)$`,
                  ),
                ),
          ...(surface === 'telegram'
            ? {
                footerText: expect.stringMatching(
                  /Reply anytime · \[Open in Roomote\]\(.*utm_source=telegram.*\)/,
                ),
              }
            : {}),
          textFormat: 'markdown',
          images: [
            {
              url: 'https://api.roomote.example/api/artifacts/artifact-1/raw?signed=1',
              altText: 'result.png',
              contentType: 'image/png',
            },
          ],
        }),
      );
      const footerText =
        post.mock.calls[0]![0].footerText ??
        post.mock.calls[0]![0].text.split('\n\n').at(-1);
      expect(
        JSON.parse(
          mocks.redisStore.get(
            `${surface}:thread_reply_footer:${channelId}:${threadId ?? 'root'}`,
          )!,
        ),
      ).toEqual(
        expect.objectContaining({
          messageId,
          textWithoutFooter: 'The proof is ready.',
          refresh: expect.objectContaining({ channelId, footerText }),
        }),
      );
      expect(edit).not.toHaveBeenCalled();
    },
  );

  it('clears its own Teams footer without recording a carrier after losing the lease', async () => {
    const lockKey =
      'teams:thread_reply_footer_lock:teams-channel-1:teams-root-1';
    mocks.teamsPostMessage.mockImplementationOnce(async () => {
      mocks.redisStore.set(lockKey, 'new-owner');
      return {
        provider: 'teams',
        channelId: 'teams-channel-1',
        messageId: 'teams-message-1',
      };
    });

    await deliverFastAgentParentEvent({
      parent: {
        ...parent,
        conversation: {
          surface: 'teams',
          workspaceId: 'tenant-1',
          conversationId: 'teams-conversation-1',
          replyTarget: {
            channelId: 'teams-channel-1',
            threadId: 'teams-root-1',
          },
        },
      },
      event,
    });

    expect(mocks.teamsUpdateMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        channelId: 'teams-channel-1',
        messageId: 'teams-message-1',
        text: 'The proof is ready.',
      }),
    );
    expect(
      mocks.redisStore.has(
        'teams:thread_reply_footer:teams-channel-1:teams-root-1',
      ),
    ).toBe(false);
    expect(mocks.redisStore.get(lockKey)).toBe('new-owner');
  });

  it('updates the Teams automation root instead of posting a duplicate report', async () => {
    await deliverFastAgentParentEvent({
      parent: {
        ...parent,
        conversation: {
          surface: 'teams',
          workspaceId: 'tenant-1',
          conversationId: 'teams-occurrence-1',
          replyTarget: {
            channelId: 'teams-channel-1',
            threadId: 'teams-root-1',
            serviceUrl: 'https://stale.example.com/amer/',
          },
        },
      },
      event: {
        type: 'automation_triggered',
        eventId: 'teams-occurrence-1',
        automationId: 'automation-1',
        automationName: 'Weekly scan',
        prompt: 'Find actionable regressions.',
        trigger: 'schedule',
        rootMessageId: 'teams-root-1',
      },
    });

    expect(mocks.teamsUpdateMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'teams-channel-1',
        messageId: 'teams-root-1',
        serviceUrl: 'https://smba.example.com/amer/',
        textFormat: 'markdown',
      }),
    );
    expect(mocks.teamsPostMessage).not.toHaveBeenCalled();
  });

  it.each([
    {
      surface: 'teams' as const,
      workspaceId: 'tenant-1',
      channelId: 'teams-channel-1',
      threadId: 'teams-root-1',
      rootMessageId: 'teams-root-1',
      postSuggestions: mocks.postTeamsSuggestions,
    },
    {
      surface: 'teams' as const,
      workspaceId: 'tenant-1',
      channelId: 'teams-channel-1',
      threadId: undefined,
      rootMessageId: undefined,
      postSuggestions: mocks.postTeamsSuggestions,
    },
    {
      surface: 'telegram' as const,
      workspaceId: 'telegram-chat-1',
      channelId: 'telegram-chat-1',
      threadId: undefined,
      rootMessageId: undefined,
      postSuggestions: mocks.postTelegramSuggestions,
    },
  ])(
    'posts structured suggestions beneath a Fast $surface automation report',
    async ({
      surface,
      workspaceId,
      channelId,
      threadId,
      rootMessageId,
      postSuggestions,
    }) => {
      const suggestions = [
        { title: 'Verify retry behavior', brief: 'Exercise the failure path.' },
      ];
      mocks.answerQuestion.mockImplementationOnce(
        async ({
          adapter,
        }: {
          adapter: { postReply: (reply: unknown) => unknown };
        }) =>
          adapter.postReply({
            purpose: 'closeout',
            message: 'Retry failures increased.',
            suggestions,
          }),
      );

      await deliverFastAgentParentEvent({
        parent: {
          ...parent,
          conversation: {
            surface,
            workspaceId,
            conversationId: `${surface}-occurrence-1`,
            replyTarget: {
              channelId,
              ...(threadId ? { threadId } : {}),
            },
          },
        },
        event: {
          type: 'automation_triggered',
          eventId: `${surface}-occurrence-1`,
          automationId: 'automation-1',
          automationName: 'Retry scan',
          prompt: 'Find actionable retry failures.',
          trigger: 'schedule',
          ...(rootMessageId ? { rootMessageId } : {}),
        },
      });

      expect(postSuggestions).toHaveBeenCalledWith(
        expect.objectContaining({
          originSessionId,
          channelId,
          eventId: `${surface}-occurrence-1`,
          createdByUserId: 'u1',
          suggestions,
        }),
      );
      expect(mocks.findWakeupSession).toHaveBeenCalledWith(
        expect.any(Object),
        parent.sessionId,
      );
      expect(mocks.recordProviderMessage).toHaveBeenCalledWith({
        sessionId: parent.sessionId,
        conversation: expect.objectContaining({ surface }),
        messageId:
          rootMessageId ??
          (surface === 'teams' ? 'teams-message-1' : 'telegram-message-2'),
      });
    },
  );

  it("refreshes Teams routing from the persisted session's current channel", async () => {
    const fallbackConversation = {
      surface: 'teams' as const,
      workspaceId: 'tenant-1',
      conversationId: 'teams-occurrence-1',
      replyTarget: {
        channelId: 'stale-channel',
        threadId: 'stale-root',
        serviceUrl: 'https://stale.example.com/amer/',
      },
    };
    mocks.findSession.mockResolvedValueOnce({
      id: parent.sessionId,
      userId: 'u1',
      messages: [],
      conversation: {
        ...fallbackConversation,
        replyTarget: {
          channelId: 'current-channel',
          threadId: 'current-root',
          serviceUrl: 'https://also-stale.example.com/amer/',
        },
      },
    });
    mocks.findTeamsConversationRoute.mockResolvedValueOnce({
      serviceUrl: 'https://current.example.com/amer/',
      workspaceId: 'tenant-1',
    });

    await deliverFastAgentParentEvent({
      parent: {
        sessionId: parent.sessionId,
        conversation: fallbackConversation,
      },
      event,
    });

    expect(mocks.findTeamsConversationRoute).toHaveBeenCalledWith(
      'current-channel',
      'tenant-1',
    );
    expect(mocks.teamsPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'current-channel',
        threadId: 'current-root',
        serviceUrl: 'https://current.example.com/amer/',
      }),
    );
  });

  it('uses the persisted Teams DM service URL when no route row exists', async () => {
    const fallbackConversation = {
      surface: 'teams' as const,
      workspaceId: 'tenant-1',
      conversationId: 'teams-occurrence-1',
      replyTarget: {
        channelId: 'stale-channel',
        serviceUrl: 'https://stale.example.com/amer/',
      },
    };
    mocks.findSession.mockResolvedValueOnce({
      id: parent.sessionId,
      userId: 'u1',
      messages: [],
      conversation: {
        ...fallbackConversation,
        replyTarget: {
          channelId: 'teams-dm-1',
          serviceUrl: 'https://persisted.example.com/amer/',
        },
      },
    });
    mocks.findTeamsConversationRoute.mockResolvedValueOnce(null);

    await deliverFastAgentParentEvent({
      parent: {
        sessionId: parent.sessionId,
        conversation: fallbackConversation,
      },
      event,
    });

    expect(mocks.findTeamsConversationRoute).toHaveBeenCalledWith(
      'teams-dm-1',
      'tenant-1',
    );
    expect(mocks.teamsPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'teams-dm-1',
        serviceUrl: 'https://persisted.example.com/amer/',
      }),
    );
  });

  it('does not use a persisted Teams channel service URL without a route row', async () => {
    const fallbackConversation = {
      surface: 'teams' as const,
      workspaceId: 'tenant-1',
      conversationId: 'teams-occurrence-1',
      replyTarget: {
        channelId: 'teams-channel-1',
        threadId: 'teams-root-1',
        serviceUrl: 'https://persisted.example.com/amer/',
      },
    };
    mocks.findSession.mockResolvedValueOnce({
      id: parent.sessionId,
      userId: 'u1',
      messages: [],
      conversation: fallbackConversation,
    });
    mocks.findTeamsConversationRoute.mockResolvedValueOnce(null);

    await expect(
      deliverFastAgentParentEvent({
        parent: {
          sessionId: parent.sessionId,
          conversation: fallbackConversation,
        },
        event,
      }),
    ).rejects.toThrow('Fast Teams parent routing was not found.');
    expect(mocks.teamsPostMessage).not.toHaveBeenCalled();
  });

  it('uses the repository current destination instead of stale child metadata', async () => {
    mocks.findSession.mockResolvedValueOnce({
      id: parent.sessionId,
      userId: 'u1',
      messages: [],
      conversation: {
        ...parent.conversation,
        replyTarget: { channelId: 'C456', threadId: '200.002' },
      },
    });

    await deliverFastAgentParentEvent({ parent, event });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        conversation: expect.objectContaining({
          replyTarget: { channelId: 'C456', threadId: '200.002' },
        }),
      }),
    );
    expect(mocks.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'C456', thread_ts: '200.002' }),
    );
  });

  it.each([false, true])(
    'restores per-turn Discord automation attribution after durable recovery: automated=%s',
    async (automated) => {
      const automationInitiator = {
        kind: 'automation' as const,
        key: 'slack_channel_auto_start' as const,
        actor: { externalId: 'feed-1', displayName: 'Feed' },
      };
      const recoveredEvent = fastAgentHumanFollowUpEventSchema.parse(
        JSON.parse(
          JSON.stringify({
            type: 'human_follow_up',
            eventId: 'mention-1',
            currentMessageId: 'mention-1',
            userId: 'installer-1',
            question: 'Investigate the alert',
            ...(automated
              ? {
                  delegatedTaskInitiator: {
                    ...automationInitiator,
                    actingUserId: 'wrong-user',
                  },
                  delegatedTaskVisibleInTranscript: false,
                }
              : {}),
          }),
        ),
      );
      mocks.answerQuestion.mockImplementationOnce(async ({ adapter }) =>
        adapter.launchTask({
          prompt: 'Fix the alert',
          environmentId: null,
          parentSessionId: parent.sessionId,
          postKickoff: vi.fn().mockResolvedValue(undefined),
        }),
      );
      await deliverFastAgentParentEvent({
        parent: {
          ...parent,
          conversation: {
            surface: 'discord',
            workspaceId: 'guild-1',
            conversationId: 'thread-1',
            replyTarget: { channelId: 'channel-1', threadId: 'thread-1' },
          },
        },
        event: recoveredEvent,
      });
      const launch = mocks.enqueueTask.mock.calls[0]![0];
      expect(mocks.answerQuestion).toHaveBeenCalledWith(
        expect.objectContaining({
          delegatedTaskInitiator: recoveredEvent.delegatedTaskInitiator,
          delegatedTaskVisibleInTranscript:
            recoveredEvent.delegatedTaskVisibleInTranscript,
        }),
      );
      expect(launch.initiator).toEqual(
        automated
          ? { ...automationInitiator, actingUserId: 'installer-1' }
          : { kind: 'user', userId: 'installer-1' },
      );
      expect(getTaskInitiatorLinkedUserId(launch.initiator)).toBe(
        'installer-1',
      );
      if (automated)
        expect(launch.task.payload.visibleInTranscript).toBe(false);
      else
        expect(launch.task.payload).not.toHaveProperty('visibleInTranscript');
    },
  );

  it('keeps launch_task available during a Discord parent event', async () => {
    const postKickoff = vi.fn().mockResolvedValue(undefined);
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
      }: {
        adapter: { launchTask: (input: unknown) => unknown };
      }) =>
        adapter.launchTask({
          prompt: 'Fix the follow-up regression',
          environmentId: null,
          model: 'anthropic/claude-sonnet-5',
          reasoningEffort: 'high',
          parentSessionId: parent.sessionId,
          postKickoff,
        }),
    );

    await deliverFastAgentParentEvent({
      parent: {
        ...parent,
        conversation: {
          surface: 'discord',
          workspaceId: 'guild-1',
          conversationId: 'thread-1',
          replyTarget: { channelId: 'channel-1', threadId: 'thread-1' },
        },
      },
      event,
    });

    expect(mocks.createDiscordThread).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: 'channel-1' }),
    );
    expect(mocks.enqueueTask).toHaveBeenCalledWith(
      expect.objectContaining({
        task: expect.objectContaining({
          payload: expect.objectContaining({
            communicationProvider: 'discord',
            communicationThreadId: 'child-thread-1',
            harnessModelOverrides: {
              'opencode-server': 'anthropic/claude-sonnet-5',
            },
            reasoningEffort: 'high',
            communicationContextInherited: true,
            fastAgentSessionId: parent.sessionId,
            fastAgentParent: {
              sessionId: parent.sessionId,
              conversation: {
                surface: 'discord',
                workspaceId: 'guild-1',
                conversationId: 'thread-1',
                replyTarget: {
                  channelId: 'channel-1',
                  threadId: 'thread-1',
                },
              },
            },
          }),
        }),
      }),
    );
    expect(postKickoff).toHaveBeenCalledWith({
      taskId: 'child-task-1',
      taskUrl: 'https://roomote.example/task/child-task-1',
    });
  });

  it.each([
    {
      surface: 'discord' as const,
      workspaceId: 'dm',
      channelId: 'discord-dm-1',
      threadId: undefined,
      serviceUrl: undefined,
    },
    {
      surface: 'agentmail' as const,
      workspaceId: 'roomote@agentmail.test',
      channelId: 'roomote@agentmail.test',
      threadId: undefined,
      serviceUrl: undefined,
    },
    {
      surface: 'teams' as const,
      workspaceId: 'tenant-1',
      channelId: 'teams-channel-1',
      threadId: 'teams-root-1',
      serviceUrl: 'https://smba.example.com/amer/',
    },
    {
      surface: 'telegram' as const,
      workspaceId: 'telegram-chat-1',
      channelId: 'telegram-chat-1',
      threadId: undefined,
      serviceUrl: undefined,
    },
  ])(
    'marks a $surface automation delegation with the automation id',
    async ({ surface, workspaceId, channelId, threadId, serviceUrl }) => {
      mocks.answerQuestion.mockImplementationOnce(
        async ({
          adapter,
        }: {
          adapter: { launchTask: (input: unknown) => unknown };
        }) =>
          adapter.launchTask({
            prompt: 'Inspect the repository.',
            environmentId: null,
            model: null,
            parentSessionId: parent.sessionId,
            postKickoff: vi.fn().mockResolvedValue(undefined),
          }),
      );

      await deliverFastAgentParentEvent({
        parent: {
          ...parent,
          conversation: {
            surface,
            workspaceId,
            conversationId: 'automation-1:occurrence-1',
            replyTarget: {
              channelId,
              ...(threadId ? { threadId } : {}),
              ...(serviceUrl ? { serviceUrl } : {}),
            },
          },
        },
        event: {
          type: 'automation_triggered',
          eventId: 'automation-1:occurrence-1',
          automationId: 'automation-1',
          automationName: 'Weekly scan',
          prompt: 'Find actionable regressions.',
          trigger: 'schedule',
        },
      });

      expect(mocks.enqueueTask).toHaveBeenCalledWith(
        expect.objectContaining({
          task: expect.objectContaining({
            payload: expect.objectContaining({
              customAutomationId: 'automation-1',
              communicationProvider: surface,
              fastAgentSessionId: parent.sessionId,
            }),
          }),
        }),
      );
    },
  );

  it.each([
    {
      path: 'Fast-only result',
      event: {
        type: 'automation_triggered' as const,
        eventId: 'automation-1:occurrence-1',
        automationId: 'automation-1',
        automationName: 'Weekly scan',
        prompt: 'Find actionable regressions.',
        trigger: 'schedule' as const,
      },
      expectedText: 'The proof is ready.',
    },
    {
      path: 'delegated sandbox result',
      event: {
        type: 'task_settled' as const,
        taskId: 'child-task-1',
        runId: 42,
        customAutomationId: 'automation-1',
        status: 'completed' as const,
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
      expectedText: 'The proof is ready.',
    },
    {
      path: 'delegated sandbox failure',
      event: {
        type: 'task_settled' as const,
        taskId: 'child-task-1',
        runId: 42,
        customAutomationId: 'automation-1',
        status: 'failed' as const,
        error: 'sandbox unavailable',
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
      expectedText: 'The delegated task failed: sandbox unavailable',
    },
  ])('delivers the $path by Email', async ({ event, expectedText }) => {
    await deliverFastAgentParentEvent({
      parent: {
        ...parent,
        conversation: {
          surface: 'agentmail',
          workspaceId: 'roomote@agentmail.test',
          conversationId: 'agentmail-conversation-1',
          replyTarget: { channelId: 'roomote@agentmail.test' },
        },
      },
      event,
    });

    expect(mocks.agentMailPostMessage).toHaveBeenCalledOnce();
    expect(mocks.agentMailPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'roomote@agentmail.test',
        threadId: 'agentmail-conversation-1',
        text: expect.stringContaining(expectedText),
        buttons: [
          [
            {
              text: 'Follow',
              url: expect.stringContaining(
                `/sessions/${parent.sessionId}?utm_source=agentmail`,
              ),
            },
            {
              text: 'Configure',
              url: expect.stringContaining(
                '/automations#custom-automation-automation-1',
              ),
            },
          ],
        ],
      }),
    );
  });

  it('keeps delegating as the automation after its task settles on Teams', async () => {
    mocks.findTeamsConversationRoute.mockResolvedValueOnce({
      serviceUrl: 'https://smba.example.com/amer/',
      workspaceId: 'tenant-1',
    });
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
      }: {
        adapter: { launchTask: (input: unknown) => unknown };
      }) =>
        adapter.launchTask({
          prompt: 'Fix the regression the scan found.',
          environmentId: null,
          model: null,
          parentSessionId: parent.sessionId,
          postKickoff: vi.fn().mockResolvedValue(undefined),
        }),
    );

    await deliverFastAgentParentEvent({
      parent: {
        ...parent,
        conversation: {
          surface: 'teams',
          workspaceId: 'tenant-1',
          conversationId: 'teams-conversation-1',
          replyTarget: {
            channelId: 'teams-channel-1',
            threadId: 'teams-root-1',
            serviceUrl: 'https://smba.example.com/amer/',
          },
        },
      },
      event: {
        type: 'task_settled',
        taskId: 'child-task-1',
        runId: 42,
        customAutomationId: 'automation-1',
        status: 'completed',
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
    });

    expect(mocks.enqueueTask).toHaveBeenCalledWith(
      expect.objectContaining({
        task: expect.objectContaining({
          payload: expect.objectContaining({
            customAutomationId: 'automation-1',
            communicationProvider: 'teams',
          }),
        }),
      }),
    );
  });

  it('marks Slack live launches in a bound automation thread with the automation id', async () => {
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
      }: {
        adapter: { launchTask: (input: unknown) => unknown };
      }) =>
        adapter.launchTask({
          prompt: 'Fix the regression the scan found.',
          environmentId: null,
          model: null,
          parentSessionId: parent.sessionId,
          postKickoff: vi.fn().mockResolvedValue(undefined),
        }),
    );

    await deliverFastAgentParentEvent({
      parent: {
        ...parent,
        conversation: {
          surface: 'slack',
          workspaceId: 'T123',
          conversationId: 'automation-1:occurrence-1',
          replyTarget: { channelId: 'C123', threadId: '100.001' },
        },
      },
      event: {
        type: 'task_settled',
        taskId: 'child-task-1',
        runId: 42,
        customAutomationId: 'automation-1',
        status: 'completed',
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
    });

    expect(mocks.createLauncher).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'C123',
        threadTs: '100.001',
        customAutomationId: 'automation-1',
        initiator: expect.objectContaining({
          kind: 'automation',
          key: 'custom_automation',
          actingUserId: 'u1',
        }),
      }),
    );
  });

  const automationUuid = '22222222-2222-4222-8222-222222222222';
  const launchFromSlackThread = async (params: {
    conversationId: string;
    event: Parameters<typeof deliverFastAgentParentEvent>[0]['event'];
  }) => {
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
      }: {
        adapter: { launchTask: (input: unknown) => unknown };
      }) =>
        adapter.launchTask({
          prompt: 'Test the next ticket.',
          environmentId: null,
          model: null,
          parentSessionId: parent.sessionId,
          postKickoff: vi.fn().mockResolvedValue(undefined),
        }),
    );
    await deliverFastAgentParentEvent({
      parent: {
        ...parent,
        conversation: {
          surface: 'slack',
          workspaceId: 'T123',
          conversationId: params.conversationId,
          replyTarget: { channelId: 'C123', threadId: '100.001' },
        },
      },
      event: params.event,
    });
  };

  it.each([
    {
      name: 'a child message',
      event: {
        type: 'child_message' as const,
        taskId: 'child-task-1',
        runId: 42,
        messageId: '66666666-6666-4666-8666-666666666666',
        admittedAtMs: 1_789_660_000_000,
        purpose: 'progress' as const,
        message: 'Ticket tested.',
      },
    },
    {
      name: 'the settle of a task launched without the automation',
      event: {
        type: 'task_settled' as const,
        taskId: 'child-task-1',
        runId: 42,
        status: 'completed' as const,
        taskUrl: 'https://roomote.example/task/child-task-1',
        pullRequests: [],
      },
    },
  ])(
    'launches as the automation in a bound Slack automation thread after $name',
    async ({ event }) => {
      await launchFromSlackThread({
        conversationId: `${automationUuid}:2026-11-10T08:00:00.000Z`,
        event,
      });

      expect(mocks.findCustomAutomation).toHaveBeenCalledWith(automationUuid);
      expect(mocks.createLauncher).toHaveBeenCalledWith(
        expect.objectContaining({
          customAutomationId: automationUuid,
          initiator: expect.objectContaining({
            kind: 'automation',
            key: 'custom_automation',
            actor: { externalId: automationUuid, displayName: 'Weekly scan' },
            actingUserId: 'u1',
          }),
        }),
      );
    },
  );

  it('keeps launching as a deleted automation in its Slack thread', async () => {
    mocks.findCustomAutomation.mockResolvedValue(null);

    await launchFromSlackThread({
      conversationId: `${automationUuid}:2026-11-10T08:00:00.000Z`,
      event: {
        type: 'child_message',
        taskId: 'child-task-1',
        runId: 42,
        messageId: '77777777-7777-4777-8777-777777777777',
        admittedAtMs: 1_789_660_000_000,
        purpose: 'progress',
        message: 'Ticket tested.',
      },
    });

    expect(mocks.createLauncher).toHaveBeenCalledWith(
      expect.objectContaining({
        customAutomationId: automationUuid,
        initiator: expect.objectContaining({
          kind: 'automation',
          actor: {
            externalId: automationUuid,
            displayName: 'Custom automation',
          },
        }),
      }),
    );
  });

  it('launches a pending Slack automation root as the automation after a child message', async () => {
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
      }: {
        adapter: { launchTask: (input: unknown) => unknown };
      }) =>
        adapter.launchTask({
          prompt: 'Test the next ticket.',
          environmentId: null,
          model: null,
          parentSessionId: parent.sessionId,
          postKickoff: vi.fn().mockResolvedValue(undefined),
        }),
    );

    await deliverFastAgentParentEvent({
      parent: {
        ...parent,
        conversation: {
          surface: 'slack',
          workspaceId: 'T123',
          conversationId: `${automationUuid}:2026-11-10T08:00:00.000Z`,
          replyTarget: { channelId: 'C123' },
        },
      },
      event: {
        type: 'child_message',
        taskId: 'child-task-1',
        runId: 42,
        messageId: '88888888-8888-4888-8888-888888888888',
        admittedAtMs: 1_789_660_000_000,
        purpose: 'progress',
        message: 'Ticket tested.',
      },
    });

    expect(mocks.createLauncher).not.toHaveBeenCalled();
    expect(mocks.enqueueTask).toHaveBeenCalledWith(
      expect.objectContaining({
        task: expect.objectContaining({
          payload: expect.objectContaining({
            customAutomationId: automationUuid,
          }),
        }),
      }),
    );
  });

  it.each([
    {
      surface: 'teams' as const,
      workspaceId: 'tenant-1',
      channelId: 'teams-channel-1',
      threadId: 'teams-root-1',
      serviceUrl: 'https://smba.example.com/amer/',
    },
    {
      surface: 'telegram' as const,
      workspaceId: 'telegram-chat-1',
      channelId: 'telegram-chat-1',
      threadId: undefined,
      serviceUrl: undefined,
    },
    {
      surface: 'agentmail' as const,
      workspaceId: 'roomote@agentmail.test',
      channelId: 'roomote@agentmail.test',
      threadId: undefined,
      serviceUrl: undefined,
    },
  ])(
    'keeps launch_task provider-neutral during a $surface parent event',
    async ({ surface, workspaceId, channelId, threadId, serviceUrl }) => {
      mocks.answerQuestion.mockImplementationOnce(
        async ({
          adapter,
        }: {
          adapter: { launchTask: (input: unknown) => unknown };
        }) =>
          adapter.launchTask({
            prompt: 'Fix the follow-up regression',
            environmentId: null,
            model: null,
            reasoningEffort: 'xhigh',
            parentSessionId: parent.sessionId,
            postKickoff: vi.fn().mockResolvedValue(undefined),
          }),
      );

      await deliverFastAgentParentEvent({
        parent: {
          ...parent,
          conversation: {
            surface,
            workspaceId,
            conversationId: `${surface}-conversation-1`,
            replyTarget: {
              channelId,
              ...(threadId ? { threadId } : {}),
            },
          },
        },
        event,
      });

      expect(mocks.enqueueTask).toHaveBeenCalledWith(
        expect.objectContaining({
          task: expect.objectContaining({
            payload: expect.objectContaining({
              communicationProvider: surface,
              communicationChannelId: channelId,
              ...(surface === 'agentmail'
                ? { communicationThreadId: 'agentmail-conversation-1' }
                : threadId
                  ? {
                      communicationThreadId: threadId,
                      communicationMessageId: threadId,
                    }
                  : {}),
              ...(serviceUrl ? { communicationServiceUrl: serviceUrl } : {}),
              communicationContextInherited: true,
              fastAgentSessionId: parent.sessionId,
              reasoningEffort: 'xhigh',
            }),
          }),
        }),
      );
    },
  );

  it('delivers a pull request event with a stable Slack idempotency key', async () => {
    const pullRequestEvent = {
      type: 'pull_request_opened' as const,
      taskId: 'task-1',
      runId: 42,
      taskUrl: 'https://roomote.example/task/task-1',
      untrustedTaskGeneratedContext:
        'Fixed startup by treating absent local secrets as optional.',
      pullRequest: {
        provider: 'github' as const,
        host: 'github.com',
        repository: 'acme/web',
        number: 42,
        title: '[Fix] Keep the PR in the closeout',
        url: 'https://github.com/acme/web/pull/42',
        status: 'open' as const,
      },
    };
    mocks.answerQuestion.mockImplementation(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => unknown };
      }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'The pull request is open.',
        }),
    );
    await deliverFastAgentParentEvent({
      parent,
      event: { ...pullRequestEvent, runId: 43 },
    });
    const firstClientMessageId =
      mocks.postMessage.mock.calls[0]?.[0]?.client_msg_id;
    await deliverFastAgentParentEvent({ parent, event: pullRequestEvent });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        question: expect.stringContaining(
          pullRequestEvent.untrustedTaskGeneratedContext,
        ),
        turnSource: 'platform_event',
      }),
    );
    expect(firstClientMessageId).toEqual(expect.any(String));
    expect(mocks.postMessage.mock.calls[1]?.[0]?.client_msg_id).toBe(
      firstClientMessageId,
    );
    // The adapter hands back the posted message so the turn (or a run the
    // queue resumes) can edit it later, for example a retry notice that
    // becomes the answer.
    await expect(
      mocks.answerQuestion.mock.results.at(-1)!.value,
    ).resolves.toEqual({ messageId: '101.001' });
  });

  it('delivers pull request feedback as a platform event with a stable idempotency key', async () => {
    const superseded = {
      nonce: 'old-nonce',
      provider: 'slack',
      taskId: 'task-1',
      repository: 'acme/web',
      prNumber: 42,
      channelId: 'C123',
      threadId: '100.001',
      messageId: '99.001',
    };
    mocks.attachPendingPrReviewActionMessage.mockResolvedValueOnce({
      attached: true,
      superseded: [superseded],
    });
    const feedbackEvent = {
      type: 'pull_request_feedback' as const,
      feedbackId: 'feedback-123',
      taskId: 'task-1',
      runId: 42,
      taskUrl: 'https://roomote.example/task/task-1',
      pullRequest: {
        provider: 'github' as const,
        host: 'github.com',
        repository: 'acme/web',
        number: 42,
        title: 'Fix review feedback',
        url: 'https://github.com/acme/web/pull/42',
        status: 'open' as const,
      },
      summary: 'Alice requested changes.',
      suggestedActionQuestion: 'Want me to resolve these issues?',
      suggestedActionPrompt: 'Address the requested changes.',
    };
    mocks.answerQuestion.mockImplementation(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => unknown };
      }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'There is new PR feedback.',
        }),
    );

    await deliverFastAgentParentEvent({ parent, event: feedbackEvent });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        question: expect.stringContaining('"type":"pull_request_feedback"'),
        turnSource: 'platform_event',
        platformEventHandling: 'present_only',
        platformEventVisibility: 'required',
      }),
    );
    expect(mocks.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        client_msg_id: expect.any(String),
        text: 'There is new PR feedback.',
        blocks: expect.arrayContaining([
          expect.objectContaining({ type: 'actions' }),
        ]),
      }),
    );
    expect(mocks.buildSlackPrReviewActionBlocks).toHaveBeenCalledWith({
      text: 'There is new PR feedback.',
      nonce: expect.any(String),
    });
    expect(mocks.setPendingPrReviewAction).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'slack',
        slackTeamId: 'T123',
        taskId: 'task-1',
        repository: 'acme/web',
        prNumber: 42,
        prUrl: 'https://github.com/acme/web/pull/42',
        channelId: 'C123',
        threadId: '100.001',
        followUpPrompt: 'Address the requested changes.',
        nonce: expect.any(String),
      }),
    );
    expect(mocks.attachPendingPrReviewActionMessage).toHaveBeenCalledWith(
      expect.any(String),
      '101.001',
    );
    expect(mocks.retirePrReviewActionMessagesBestEffort).toHaveBeenCalledWith([
      superseded,
    ]);
    expect(mocks.addReaction).not.toHaveBeenCalled();
  });

  it('delivers Discord pull request feedback with persisted inline actions', async () => {
    const feedbackEvent = {
      type: 'pull_request_feedback' as const,
      feedbackId: 'feedback-123',
      taskId: 'task-1',
      runId: 42,
      taskUrl: 'https://roomote.example/task/task-1',
      pullRequest: {
        provider: 'github' as const,
        host: 'github.com',
        repository: 'acme/web',
        number: 42,
        title: 'Fix review feedback',
        url: 'https://github.com/acme/web/pull/42',
        status: 'open' as const,
      },
      summary: 'Alice requested changes.',
      suggestedActionQuestion: 'Want me to resolve these issues?',
      suggestedActionPrompt: 'Address the requested changes.',
    };
    const discordParent = {
      ...parent,
      conversation: {
        surface: 'discord' as const,
        workspaceId: 'guild-1',
        conversationId: 'thread-1',
        replyTarget: { channelId: 'channel-1', threadId: 'thread-1' },
      },
    };
    mocks.answerQuestion.mockImplementation(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => unknown };
      }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'There is new PR feedback.',
        }),
    );
    mocks.discordPostMessage.mockResolvedValueOnce({
      provider: 'discord',
      channelId: 'channel-1',
      threadId: 'thread-1',
      messageId: 'message-1',
      lastTextMessageId: 'message-with-actions',
    });

    await deliverFastAgentParentEvent({
      parent: discordParent,
      event: feedbackEvent,
    });

    expect(mocks.setPendingPrReviewAction).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'discord',
        taskId: 'task-1',
        repository: 'acme/web',
        prNumber: 42,
        prUrl: 'https://github.com/acme/web/pull/42',
        channelId: 'channel-1',
        threadId: 'thread-1',
        followUpPrompt: 'Address the requested changes.',
        nonce: expect.any(String),
      }),
    );
    const nonce = mocks.setPendingPrReviewAction.mock.calls[0]?.[0]?.nonce;
    expect(mocks.discordPostMessage).toHaveBeenCalledWith({
      channelId: 'channel-1',
      threadId: 'thread-1',
      idempotencyKey: 'fast-parent-pr-feedback:feedback-123',
      text: expect.stringMatching(
        /^There is new PR feedback\.\n\n-# Reply anytime · \[PR #42\]\(https:\/\/github\.com\/acme\/web\/pull\/42\) · \[Open in Roomote\]\(.*\/sessions\/.*\)$/,
      ),
      textFormat: 'markdown',
      images: [],
      buttons: [
        [
          {
            text: 'Resolve these issues',
            callbackData: `prr:y:${nonce}`,
          },
          {
            text: 'Auto-resolve on this PR',
            callbackData: `prr:a:${nonce}`,
          },
          { text: 'Dismiss', callbackData: `prr:d:${nonce}` },
        ],
      ],
    });
    expect(mocks.attachPendingPrReviewActionMessage).toHaveBeenCalledWith(
      nonce,
      'message-with-actions',
    );
  });

  it('delivers Telegram pull request feedback with persisted inline actions', async () => {
    const feedbackEvent = {
      type: 'pull_request_feedback' as const,
      feedbackId: 'feedback-telegram',
      taskId: 'task-1',
      runId: 42,
      taskUrl: 'https://roomote.example/task/task-1',
      pullRequest: {
        provider: 'github' as const,
        host: 'github.com',
        repository: 'acme/web',
        number: 42,
        title: 'Fix review feedback',
        url: 'https://github.com/acme/web/pull/42',
        status: 'open' as const,
      },
      summary: 'Alice requested changes.',
      suggestedActionQuestion: 'Want me to resolve these issues?',
      suggestedActionPrompt: 'Address the requested changes.',
    };
    const telegramParent = {
      ...parent,
      conversation: {
        surface: 'telegram' as const,
        workspaceId: 'telegram-chat-1',
        conversationId: 'telegram-chat-1:topic-7',
        replyTarget: { channelId: 'telegram-chat-1', threadId: 'topic-7' },
      },
    };
    mocks.answerQuestion.mockImplementation(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => unknown };
      }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'There is new PR feedback.',
        }),
    );

    await deliverFastAgentParentEvent({
      parent: telegramParent,
      event: feedbackEvent,
    });

    expect(mocks.setPendingPrReviewAction).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'telegram',
        taskId: 'task-1',
        repository: 'acme/web',
        prNumber: 42,
        prUrl: 'https://github.com/acme/web/pull/42',
        channelId: 'telegram-chat-1',
        threadId: 'topic-7',
        followUpPrompt: 'Address the requested changes.',
        nonce: expect.any(String),
      }),
    );
    const nonce = mocks.setPendingPrReviewAction.mock.calls[0]?.[0]?.nonce;
    expect(mocks.telegramPostMessage).toHaveBeenCalledWith({
      channelId: 'telegram-chat-1',
      threadId: 'topic-7',
      text: 'There is new PR feedback.',
      footerText: expect.stringMatching(
        /^Reply anytime · \[PR #42\]\(https:\/\/github\.com\/acme\/web\/pull\/42\) · \[Open in Roomote\]\(.*\/sessions\/.*\)$/,
      ),
      textFormat: 'markdown',
      images: [],
      buttons: [
        [
          {
            text: 'Resolve these issues',
            callbackData: `prr:y:${nonce}`,
          },
        ],
        [
          {
            text: 'Auto-resolve on this PR',
            callbackData: `prr:a:${nonce}`,
          },
          { text: 'Dismiss', callbackData: `prr:d:${nonce}` },
        ],
      ],
    });
    expect(mocks.attachPendingPrReviewActionMessage).toHaveBeenCalledWith(
      nonce,
      'telegram-message-2',
    );
  });

  it('retires a Telegram action message when attachment failure retries the post', async () => {
    const feedbackEvent = {
      type: 'pull_request_feedback' as const,
      feedbackId: 'feedback-telegram-retry',
      taskId: 'task-1',
      runId: 42,
      taskUrl: 'https://roomote.example/task/task-1',
      pullRequest: {
        provider: 'github' as const,
        host: 'github.com',
        repository: 'acme/web',
        number: 42,
        title: 'Fix review feedback',
        url: 'https://github.com/acme/web/pull/42',
        status: 'open' as const,
      },
      summary: 'Alice requested changes.',
      suggestedActionQuestion: 'Want me to resolve these issues?',
      suggestedActionPrompt: 'Address the requested changes.',
    };
    const telegramParent = {
      ...parent,
      conversation: {
        surface: 'telegram' as const,
        workspaceId: 'telegram-chat-1',
        conversationId: 'telegram-chat-1:topic-7',
        replyTarget: { channelId: 'telegram-chat-1', threadId: 'topic-7' },
      },
    };
    mocks.answerQuestion.mockImplementation(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => unknown };
      }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'There is new PR feedback.',
        }),
    );
    mocks.telegramPostMessage
      .mockResolvedValueOnce({
        provider: 'telegram',
        channelId: 'telegram-chat-1',
        messageId: 'telegram-first',
        lastTextMessageId: 'telegram-first-actions',
      })
      .mockResolvedValueOnce({
        provider: 'telegram',
        channelId: 'telegram-chat-1',
        messageId: 'telegram-second',
        lastTextMessageId: 'telegram-second-actions',
      });
    mocks.attachPendingPrReviewActionMessage
      .mockRejectedValueOnce(new Error('attachment failed'))
      .mockResolvedValueOnce({ attached: true, superseded: [] });

    await expect(
      deliverFastAgentParentEvent({
        parent: telegramParent,
        event: feedbackEvent,
      }),
    ).rejects.toThrow('attachment failed');
    await expect(
      deliverFastAgentParentEvent({
        parent: telegramParent,
        event: feedbackEvent,
      }),
    ).resolves.toBe('delivered');

    const nonce = mocks.setPendingPrReviewAction.mock.calls[0]?.[0]?.nonce;
    expect(mocks.setPendingPrReviewAction).toHaveBeenCalledTimes(2);
    expect(mocks.setPendingPrReviewAction).toHaveBeenLastCalledWith(
      expect.objectContaining({ nonce }),
    );
    expect(mocks.retirePrReviewActionMessagesBestEffort).toHaveBeenCalledWith([
      {
        provider: 'telegram',
        channelId: 'telegram-chat-1',
        threadId: 'topic-7',
        messageId: 'telegram-first-actions',
      },
    ]);
    expect(mocks.attachPendingPrReviewActionMessage).toHaveBeenLastCalledWith(
      nonce,
      'telegram-second-actions',
    );
    expect(
      mocks.retirePrReviewActionMessagesBestEffort.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.telegramPostMessage.mock.invocationCallOrder[1]!);
  });

  it('preserves Discord action callbacks when attachment failure retries the post', async () => {
    const feedbackEvent = {
      type: 'pull_request_feedback' as const,
      feedbackId: 'feedback-retry',
      taskId: 'task-1',
      runId: 42,
      taskUrl: 'https://roomote.example/task/task-1',
      pullRequest: {
        provider: 'github' as const,
        host: 'github.com',
        repository: 'acme/web',
        number: 42,
        title: 'Fix review feedback',
        url: 'https://github.com/acme/web/pull/42',
        status: 'open' as const,
      },
      summary: 'Alice requested changes.',
      suggestedActionQuestion: 'Want me to resolve these issues?',
      suggestedActionPrompt: 'Address the requested changes.',
    };
    const discordParent = {
      ...parent,
      conversation: {
        surface: 'discord' as const,
        workspaceId: 'guild-1',
        conversationId: 'thread-1',
        replyTarget: { channelId: 'channel-1', threadId: 'thread-1' },
      },
    };
    mocks.answerQuestion.mockImplementation(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => unknown };
      }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'There is new PR feedback.',
        }),
    );
    mocks.discordPostMessage.mockResolvedValue({
      provider: 'discord',
      channelId: 'channel-1',
      threadId: 'thread-1',
      messageId: 'message-with-actions',
    });
    mocks.attachPendingPrReviewActionMessage
      .mockRejectedValueOnce(new Error('attachment failed'))
      .mockResolvedValueOnce({ attached: true, superseded: [] });

    await expect(
      deliverFastAgentParentEvent({
        parent: discordParent,
        event: feedbackEvent,
      }),
    ).rejects.toThrow('attachment failed');
    await expect(
      deliverFastAgentParentEvent({
        parent: discordParent,
        event: feedbackEvent,
      }),
    ).resolves.toBe('delivered');

    const firstNonce = mocks.setPendingPrReviewAction.mock.calls[0]?.[0]?.nonce;
    const secondNonce =
      mocks.setPendingPrReviewAction.mock.calls[1]?.[0]?.nonce;
    expect(firstNonce).toEqual(expect.any(String));
    expect(secondNonce).toBe(firstNonce);
    expect(mocks.discordPostMessage.mock.calls[0]?.[0]?.buttons).toEqual(
      mocks.discordPostMessage.mock.calls[1]?.[0]?.buttons,
    );
    expect(mocks.attachPendingPrReviewActionMessage).toHaveBeenNthCalledWith(
      1,
      firstNonce,
      'message-with-actions',
    );
    expect(mocks.attachPendingPrReviewActionMessage).toHaveBeenNthCalledWith(
      2,
      firstNonce,
      'message-with-actions',
    );
  });

  it('delivers a pull request status event with a stable idempotency key', async () => {
    const statusEvent = {
      type: 'pull_request_status_changed' as const,
      taskId: 'task-1',
      runId: 42,
      taskUrl: 'https://roomote.example/task/task-1',
      pullRequest: {
        provider: 'github' as const,
        host: 'github.com',
        repository: 'acme/web',
        number: 42,
        title: 'Fix review feedback',
        url: 'https://github.com/acme/web/pull/42',
        targetBranch: 'develop',
        status: 'merged' as const,
      },
      status: 'merged' as const,
      actorLogin: 'alice',
    };
    mocks.answerQuestion.mockImplementation(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => unknown };
      }) =>
        adapter.postReply({
          purpose: 'closeout',
          message: 'The pull request was merged.',
        }),
    );

    await deliverFastAgentParentEvent({
      parent,
      event: { ...statusEvent, runId: 43 },
    });
    const firstClientMessageId =
      mocks.postMessage.mock.calls[0]?.[0]?.client_msg_id;
    await deliverFastAgentParentEvent({ parent, event: statusEvent });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        question: expect.stringMatching(
          /"type":"pull_request_status_changed".*"targetBranch":"develop"/,
        ),
        turnSource: 'platform_event',
      }),
    );
    expect(mocks.answerQuestion.mock.calls[0]?.[0]?.question).not.toContain(
      '"targetBranch":"main"',
    );
    expect(firstClientMessageId).toEqual(expect.any(String));
    expect(mocks.postMessage.mock.calls[1]?.[0]?.client_msg_id).toBe(
      firstClientMessageId,
    );

    await deliverFastAgentParentEvent({
      parent,
      event: {
        ...statusEvent,
        status: 'closed',
        pullRequest: { ...statusEvent.pullRequest, status: 'closed' },
      },
    });

    expect(mocks.addReaction).toHaveBeenCalledTimes(2);
    expect(mocks.addReaction).toHaveBeenLastCalledWith({
      channel: 'C123',
      timestamp: '100.001',
      name: 'white_check_mark',
    });
  });

  it('adds the merge reaction when the Fast agent ignores the status event', async () => {
    mocks.answerQuestion.mockResolvedValue(undefined);

    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'pull_request_status_changed',
        taskId: 'task-1',
        runId: 42,
        taskUrl: 'https://roomote.example/task/task-1',
        pullRequest: {
          provider: 'github',
          host: 'github.com',
          repository: 'acme/web',
          number: 42,
          title: 'Fix review feedback',
          url: 'https://github.com/acme/web/pull/42',
          status: 'merged',
        },
        status: 'merged',
        actorLogin: 'alice',
      },
    });

    expect(mocks.postMessage).not.toHaveBeenCalled();
    expect(mocks.addReaction).toHaveBeenCalledWith({
      channel: 'C123',
      timestamp: '100.001',
      name: 'white_check_mark',
    });
  });

  it('lets a settled task event re-query the remaining active task set', async () => {
    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'task_settled',
        taskId: 'task-1',
        runId: 42,
        title: 'Fix API',
        status: 'completed',
        taskUrl: 'https://roomote.example/task/task-1',
        pullRequests: [],
      },
    });

    const input = mocks.answerQuestion.mock.calls[0]?.[0];
    expect(input).toEqual(
      expect.objectContaining({
        question: expect.stringContaining('"type":"task_settled"'),
        turnSource: 'platform_event',
      }),
    );
    expect(input).not.toHaveProperty('activeTasks');
  });

  it('requires a visible closeout when a web parent receives task settlement', async () => {
    await deliverFastAgentParentEvent({
      parent: {
        sessionId: parent.sessionId,
        conversation: {
          surface: 'web',
          workspaceId: 'web',
          conversationId: parent.sessionId,
        },
      },
      event: {
        type: 'task_settled',
        taskId: 'task-1',
        runId: 42,
        title: 'Fix API',
        status: 'completed',
        taskUrl: 'https://roomote.example/task/task-1',
        pullRequests: [],
      },
    });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ platformEventVisibility: 'required' }),
    );
  });

  it('presents task provider errors immediately without treating the task as settled', async () => {
    const event = {
      type: 'task_turn_provider_error' as const,
      taskId: 'task-1',
      runId: 42,
      messageTs: 1_789_790_000_000,
      error:
        'The provider returned an error: Our servers are currently overloaded.',
      taskUrl: 'https://roomote.example/task/task-1',
    };
    await deliverFastAgentParentEvent({
      parent,
      event,
    });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        question: expect.stringContaining('"type":"task_turn_provider_error"'),
        platformEventHandling: 'present_only',
        platformEventVisibility: 'required',
        turnSource: 'platform_event',
      }),
    );
    expect(buildEventClientMessageSeed(event)).toBe(
      'fast-parent-task-turn-provider-error:42:1789790000000',
    );
    expect(
      buildEventClientMessageSeed({
        ...event,
        error: 'Same turn, new wording',
      }),
    ).toBe(buildEventClientMessageSeed(event));
    expect(
      buildEventClientMessageSeed({ ...event, messageTs: event.messageTs + 1 }),
    ).not.toBe(buildEventClientMessageSeed(event));
  });

  it('presents task model fallbacks immediately without treating the task as settled', async () => {
    const event = {
      type: 'task_model_fallback' as const,
      taskId: 'task-1',
      runId: 42,
      messageTs: 1_789_790_000_000,
      fallback: {
        role: 'coding' as const,
        trigger: 'immediate' as const,
        fromProvider: 'openai',
        fromModelId: 'openai/gpt-5.4',
        errorSummary: 'The provider ran out of credits.',
        toProvider: 'anthropic',
        toModelId: 'anthropic/claude-sonnet-4',
        toReasoningEffort: 'high' as const,
      },
      taskUrl: 'https://roomote.example/task/task-1',
    };
    await deliverFastAgentParentEvent({ parent, event });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        question: expect.stringContaining('"type":"task_model_fallback"'),
        platformEventHandling: 'present_only',
        platformEventVisibility: 'required',
        turnSource: 'platform_event',
      }),
    );
    expect(buildEventClientMessageSeed(event)).toBe(
      'fast-parent-task-model-fallback:42:1789790000000',
    );
    expect(
      buildEventClientMessageSeed({
        ...event,
        fallback: { ...event.fallback, errorSummary: 'New wording' },
      }),
    ).toBe(buildEventClientMessageSeed(event));
    expect(
      buildEventClientMessageSeed({ ...event, messageTs: event.messageTs + 1 }),
    ).not.toBe(buildEventClientMessageSeed(event));
  });

  it('skips a claimed pull request event that became terminal before delivery', async () => {
    mocks.findTaskRun.mockResolvedValueOnce({ status: 'completed' });
    const result = await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'pull_request_opened',
        taskId: 'task-1',
        runId: 42,
        taskUrl: 'https://roomote.example/task/task-1',
        pullRequest: {
          provider: 'github',
          host: 'github.com',
          repository: 'acme/web',
          number: 42,
          title: '[Fix] Keep the PR in the closeout',
          url: 'https://github.com/acme/web/pull/42',
          status: 'open',
        },
      },
    });

    expect(result).toBe('skipped');
    expect(mocks.answerQuestion).not.toHaveBeenCalled();
    expect(mocks.postMessage).not.toHaveBeenCalled();
    expect(mocks.releaseTurnLock).toHaveBeenCalledOnce();
  });

  it('tells a wakeup turn when task updates are triaged', async () => {
    mocks.findWakeup.mockResolvedValueOnce({ status: 'active' });
    mocks.findWakeupSession.mockResolvedValueOnce({ archivedAt: null });
    mocks.isTaskCommunicationTriageEnabled.mockResolvedValueOnce(true);

    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'scheduled_wakeup',
        eventId: 'wakeup-1:1',
        wakeupId: 'wakeup-1',
        name: 'Follow through on session tasks',
        prompt: 'Run the Own Coding Task Follow-Through session check.',
        runNumber: 1,
        maxRuns: 1,
        firedAt: '2026-09-04T17:10:00.000Z',
        nextRunAt: null,
        reportPolicy: 'only_when_notable',
        createdByUserId: 'user-1',
      },
    });

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ taskCommunicationTriageEnabled: true }),
    );
  });

  it('skips a scheduled wakeup that was cancelled after its occurrence was admitted', async () => {
    mocks.findWakeup.mockResolvedValueOnce({ status: 'cancelled' });
    const result = await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'scheduled_wakeup',
        eventId: 'wakeup-1:1',
        wakeupId: 'wakeup-1',
        name: 'Check the deploy',
        prompt: 'Tell the user to check the deploy.',
        runNumber: 1,
        maxRuns: null,
        firedAt: '2026-09-04T17:10:00.000Z',
        nextRunAt: null,
        reportPolicy: 'always',
        createdByUserId: 'user-1',
      },
    });

    expect(result).toBe('skipped');
    expect(mocks.answerQuestion).not.toHaveBeenCalled();
    expect(mocks.releaseTurnLock).toHaveBeenCalledOnce();
  });

  it('skips a scheduled wakeup whose Session was archived even if the row is still active', async () => {
    mocks.findWakeup.mockResolvedValueOnce({ status: 'active' });
    mocks.findWakeupSession.mockResolvedValueOnce({
      archivedAt: new Date('2026-09-04T17:05:00.000Z'),
    });
    const result = await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'scheduled_wakeup',
        eventId: 'wakeup-1:1',
        wakeupId: 'wakeup-1',
        name: 'Check the deploy',
        prompt: 'Tell the user to check the deploy.',
        runNumber: 1,
        maxRuns: null,
        firedAt: '2026-09-04T17:10:00.000Z',
        nextRunAt: null,
        reportPolicy: 'always',
        createdByUserId: 'user-1',
      },
    });

    expect(result).toBe('skipped');
    expect(mocks.answerQuestion).not.toHaveBeenCalled();
  });

  it('drops the reply and cancels the turn when the wakeup is cancelled mid-turn', async () => {
    // Deliverable at the start of the turn, cancelled by the time the model
    // wants to post.
    mocks.findWakeup
      .mockResolvedValueOnce({ status: 'active' })
      .mockResolvedValueOnce({ status: 'cancelled' });
    mocks.findWakeupSession.mockResolvedValue({ archivedAt: null });
    let signalAbortedAfterPost: boolean | undefined;
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
        signal,
        turnLockSignal,
      }: {
        adapter: { postReply: (reply: unknown) => Promise<unknown> };
        signal: AbortSignal;
        turnLockSignal: AbortSignal;
      }) => {
        expect(signal.aborted).toBe(false);
        expect(turnLockSignal).toBe(mocks.releaseTurnLock.signal);
        expect(signal).not.toBe(turnLockSignal);
        await adapter.postReply({
          purpose: 'closeout',
          message: 'Time to check the deploy.',
        });
        signalAbortedAfterPost = signal.aborted;
        return 'Time to check the deploy.';
      },
    );

    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'scheduled_wakeup',
        eventId: 'wakeup-1:1',
        wakeupId: 'wakeup-1',
        name: 'Check the deploy',
        prompt: 'Tell the user to check the deploy.',
        runNumber: 1,
        maxRuns: null,
        firedAt: '2026-09-04T17:10:00.000Z',
        nextRunAt: null,
        reportPolicy: 'always',
        createdByUserId: 'user-1',
      },
    });

    expect(mocks.postMessage).not.toHaveBeenCalled();
    expect(signalAbortedAfterPost).toBe(true);
  });

  it('posts the final reply when a scheduled wakeup cancels itself', async () => {
    mocks.findWakeup
      .mockResolvedValueOnce({ status: 'active' })
      .mockResolvedValueOnce({ status: 'cancelled' });
    mocks.findWakeupSession.mockResolvedValue({ archivedAt: null });
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
        signal,
      }: {
        adapter: {
          onWakeupCancelled?: (wakeupId: string) => void;
          postReply: (reply: unknown) => Promise<unknown>;
        };
        signal: AbortSignal;
      }) => {
        adapter.onWakeupCancelled?.('wakeup-1');
        await adapter.postReply({
          purpose: 'closeout',
          message: 'The deploy is ready, so I stopped checking.',
        });
        expect(signal.aborted).toBe(false);
        return 'The deploy is ready, so I stopped checking.';
      },
    );

    const result = await deliverFastAgentParentEvent({
      parent: {
        sessionId: parent.sessionId,
        conversation: {
          surface: 'telegram',
          workspaceId: 'telegram-bot-1',
          conversationId: 'telegram-chat-1',
          replyTarget: { channelId: 'telegram-chat-1' },
        },
      },
      event: {
        type: 'scheduled_wakeup',
        eventId: 'wakeup-1:2',
        wakeupId: 'wakeup-1',
        name: 'Check the deploy',
        prompt: 'Check the deploy and stop once it is ready.',
        runNumber: 2,
        maxRuns: 12,
        firedAt: '2026-09-15T03:38:29.344Z',
        nextRunAt: '2026-09-15T03:43:29.344Z',
        reportPolicy: 'only_when_notable',
        createdByUserId: 'user-1',
      },
    });

    expect(result).toBe('delivered');
    expect(mocks.telegramPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'telegram-chat-1',
        text: expect.stringContaining(
          'The deploy is ready, so I stopped checking.',
        ),
      }),
    );
  });

  it('still runs a scheduled wakeup whose one-shot row completed at claim time', async () => {
    mocks.findWakeup.mockResolvedValueOnce({ status: 'completed' });
    mocks.findWakeupSession.mockResolvedValueOnce({ archivedAt: null });
    const result = await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'scheduled_wakeup',
        eventId: 'wakeup-1:1',
        wakeupId: 'wakeup-1',
        name: 'Check the deploy',
        prompt: 'Tell the user to check the deploy.',
        runNumber: 1,
        maxRuns: null,
        firedAt: '2026-09-04T17:10:00.000Z',
        nextRunAt: null,
        reportPolicy: 'always',
        createdByUserId: 'user-1',
      },
    });

    expect(result).toBe('delivered');
    expect(mocks.answerQuestion).toHaveBeenCalledOnce();
    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        turnSource: 'platform_event',
        platformEventKind: 'scheduled_wakeup',
        platformEventVisibility: 'required',
        userId: 'user-1',
      }),
    );
  });

  it('resolves current voice activity when a scheduled wakeup runs', async () => {
    mocks.findWakeup.mockResolvedValueOnce({ status: 'completed' });
    mocks.findWakeupSession.mockResolvedValueOnce({ archivedAt: null });
    mocks.isVoiceCallActive.mockResolvedValueOnce(true);

    await deliverFastAgentParentEvent({
      parent,
      event: {
        type: 'scheduled_wakeup',
        eventId: 'wakeup-voice:1',
        wakeupId: 'wakeup-voice',
        name: 'Follow through on session tasks',
        prompt: 'Check the tasks in this conversation.',
        runNumber: 1,
        maxRuns: null,
        firedAt: '2026-09-04T17:10:00.000Z',
        nextRunAt: null,
        reportPolicy: 'only_when_notable',
        createdByUserId: 'user-1',
      },
    });

    expect(mocks.isVoiceCallActive).toHaveBeenCalledWith(parent.sessionId);
    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ voiceMode: true }),
    );
  });

  it('answers a pull request mention routed into a Slack Session on both the thread and the pull request', async () => {
    mocks.buildSourceControlFastDelivery.mockResolvedValue({
      postComment: async (input: unknown) => {
        mocks.postSourceControlComment(input);
        return { messageId: 'comment-1' };
      },
      resolveTarget: async () => ({
        repositoryId: 'repo-1',
        branch: 'feature/ship',
        pullRequest: { url: 'https://github.com/acme/api/pull/42' },
      }),
    });
    mocks.answerQuestion.mockImplementation(
      async ({
        adapter,
      }: {
        adapter: { postReply: (reply: unknown) => Promise<unknown> };
      }) => {
        await adapter.postReply({
          purpose: 'closeout',
          message: 'Done: the changelog now mentions the fix.',
        });
        return 'Done';
      },
    );

    await deliverFastAgentParentEventWithLock(
      {
        parent,
        event: {
          type: 'human_follow_up',
          eventId: 'github:comment:900',
          currentMessageId: 'github:comment:900',
          userId: 'user-2',
          question: 'Can you also update the changelog?',
          senderDisplayName: 'alice',
          agentContext: '<pull_request>#42</pull_request>',
          activeTasks: [{ taskId: 'task-owner', status: 'running' }],
          sourceControlReplyTarget: {
            provider: 'github',
            host: 'github.com',
            repositoryFullName: 'acme/api',
            kind: 'pull',
            number: 42,
            reviewCommentId: '800',
            url: 'https://github.com/acme/api/pull/42#discussion_r900',
          },
        },
      },
      mocks.releaseTurnLock,
    );

    expect(mocks.answerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        question: 'Can you also update the changelog?',
        currentMessageAgentContext: '<pull_request>#42</pull_request>',
        activeTasks: [{ taskId: 'task-owner', status: 'running' }],
        turnSource: 'human',
      }),
    );
    expect(mocks.buildSourceControlFastDelivery).toHaveBeenCalledWith({
      surface: 'github',
      workspaceId: 'github.com/acme/api',
      conversationId: 'pull/42',
      replyTarget: { channelId: 'pull/42', threadId: '800' },
    });
    // The pull request gets the answer in the review thread the mention
    // came from; the reply sits under the mention, so it is not quoted.
    expect(mocks.postSourceControlComment).toHaveBeenCalledOnce();
    const comment = mocks.postSourceControlComment.mock.calls[0]?.[0] as {
      discussion: { number: number; reviewCommentId?: string };
      body: string;
    };
    expect(comment.discussion).toEqual(
      expect.objectContaining({ number: 42, reviewCommentId: '800' }),
    );
    expect(comment.body).not.toContain('> Can you also update the changelog?');
    expect(comment.body).toContain('Done: the changelog now mentions the fix.');
    // The Slack thread gets the same answer with attribution to the mention.
    const slackPosts = JSON.stringify(mocks.postMessage.mock.calls);
    expect(slackPosts).toContain(
      '**alice** on [acme/api#42](https://github.com/acme/api/pull/42#discussion_r900):',
    );
    expect(slackPosts).toContain('Done: the changelog now mentions the fix.');
  });

  it('replaces a retry notice on both the Slack thread and the pull request for a routed mention', async () => {
    mocks.buildSourceControlFastDelivery.mockResolvedValue({
      postComment: async (input: unknown) => {
        mocks.postSourceControlComment(input);
        return { messageId: 'comment-1' };
      },
      updateCommentById: async (input: unknown) => {
        mocks.updateSourceControlComment(input);
      },
      resolveTarget: async () => ({
        repositoryId: 'repo-1',
        branch: 'feature/ship',
        pullRequest: { url: 'https://github.com/acme/api/pull/42' },
      }),
    });
    mocks.answerQuestion.mockImplementation(
      async ({
        adapter,
      }: {
        adapter: {
          postReply: (reply: unknown) => Promise<unknown>;
          replaceReply?: (handle: unknown, reply: unknown) => Promise<unknown>;
        };
      }) => {
        const notice = await adapter.postReply({
          purpose: 'progress',
          message: 'Inference is being retried.',
        });
        expect(adapter.replaceReply).toBeDefined();
        await adapter.replaceReply!(notice, {
          purpose: 'closeout',
          message: 'Done after the retry.',
        });
        return 'Done';
      },
    );

    await deliverFastAgentParentEventWithLock(
      {
        parent,
        event: {
          type: 'human_follow_up',
          eventId: 'github:comment:901',
          currentMessageId: 'github:comment:901',
          userId: 'user-2',
          question: 'Please retry that.',
          senderDisplayName: 'alice',
          sourceControlReplyTarget: {
            provider: 'github',
            host: 'github.com',
            repositoryFullName: 'acme/api',
            kind: 'pull',
            number: 42,
            url: 'https://github.com/acme/api/pull/42',
          },
        },
      },
      mocks.releaseTurnLock,
    );

    // The notice went to both surfaces...
    expect(mocks.postSourceControlComment).toHaveBeenCalledOnce();
    expect(
      (mocks.postSourceControlComment.mock.calls[0]?.[0] as { body: string })
        .body,
    ).toContain('Inference is being retried.');
    expect(JSON.stringify(mocks.postMessage.mock.calls)).toContain(
      'Inference is being retried.',
    );
    // ...and so did the replacement: the pull request comment is edited in
    // place to the real answer instead of keeping the retry notice.
    expect(mocks.updateSourceControlComment).toHaveBeenCalledOnce();
    const update = mocks.updateSourceControlComment.mock.calls[0]?.[0] as {
      messageId: string;
      body: string;
    };
    expect(update.messageId).toBe('comment-1');
    expect(update.body).toContain('Done after the retry.');
    expect(update.body).not.toContain('Inference is being retried.');
    expect(JSON.stringify(mocks.updateMessage.mock.calls)).toContain(
      'Done after the retry.',
    );
  });

  it('replaces the mirrored pull request comment on a resumed turn that only has the persisted handle', async () => {
    mocks.buildSourceControlFastDelivery.mockResolvedValue({
      postComment: async (input: unknown) => {
        mocks.postSourceControlComment(input);
        return { messageId: 'comment-1' };
      },
      updateCommentById: async (input: unknown) => {
        mocks.updateSourceControlComment(input);
      },
      resolveTarget: async () => ({
        repositoryId: 'repo-1',
        branch: 'feature/ship',
        pullRequest: { url: 'https://github.com/acme/api/pull/42' },
      }),
    });
    const event = {
      type: 'human_follow_up' as const,
      eventId: 'github:comment:902',
      currentMessageId: 'github:comment:902',
      userId: 'user-2',
      question: 'Please retry that.',
      senderDisplayName: 'alice',
      sourceControlReplyTarget: {
        provider: 'github' as const,
        host: 'github.com',
        repositoryFullName: 'acme/api',
        kind: 'pull' as const,
        number: 42,
        url: 'https://github.com/acme/api/pull/42',
      },
    };

    // First process: the retry notice is posted and its handle persisted.
    let persistedHandle: { messageId: string } | undefined;
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
      }: {
        adapter: {
          postReply: (reply: unknown) => Promise<{ messageId: string } | void>;
        };
      }) => {
        persistedHandle =
          (await adapter.postReply({
            purpose: 'progress',
            message: 'Inference is being retried.',
          })) ?? undefined;
        return 'Parked';
      },
    );
    await deliverFastAgentParentEventWithLock(
      { parent, event },
      mocks.releaseTurnLock,
    );
    expect(persistedHandle).toBeDefined();
    // Both surfaces' ids travel in the one persisted message id.
    expect(persistedHandle?.messageId).toBe('101.001|scm:comment-1');

    // Second process: a fresh wrapper receives only the persisted handle.
    mocks.answerQuestion.mockImplementationOnce(
      async ({
        adapter,
      }: {
        adapter: {
          replaceReply?: (handle: unknown, reply: unknown) => Promise<unknown>;
        };
      }) => {
        await adapter.replaceReply!(
          { messageId: persistedHandle!.messageId },
          { purpose: 'closeout', message: 'Done after the resume.' },
        );
        return 'Done';
      },
    );
    await deliverFastAgentParentEventWithLock(
      { parent, event, resumedAfterInferenceRetry: true },
      mocks.releaseTurnLock,
    );

    // The pull request comment from the first process is edited, not
    // duplicated, and Slack replaces its own message by its own ts.
    expect(mocks.postSourceControlComment).toHaveBeenCalledOnce();
    expect(mocks.updateSourceControlComment).toHaveBeenCalledOnce();
    expect(mocks.updateSourceControlComment.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        messageId: 'comment-1',
        body: expect.stringContaining('Done after the resume.'),
      }),
    );
    expect(mocks.updateMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ts: '101.001' }),
    );
  });

  it('edits the mirrored pull request comment for a Linear home that cannot replace its own reply', async () => {
    const linearParent = {
      sessionId: parent.sessionId,
      conversation: {
        surface: 'linear' as const,
        workspaceId: 'linear-org',
        conversationId: 'agent-session-1',
        replyTarget: { channelId: 'agent-session-1' },
      },
    };
    mocks.linearEmitResponse.mockResolvedValue({ success: true });
    mocks.buildSourceControlFastDelivery.mockResolvedValue({
      postComment: async (input: unknown) => {
        mocks.postSourceControlComment(input);
        return { messageId: 'comment-1' };
      },
      updateCommentById: async (input: unknown) => {
        mocks.updateSourceControlComment(input);
      },
      resolveTarget: async () => ({
        repositoryId: 'repo-1',
        branch: 'feature/ship',
        pullRequest: { url: 'https://github.com/acme/api/pull/42' },
      }),
    });
    mocks.answerQuestion.mockImplementation(
      async ({
        adapter,
      }: {
        adapter: {
          postReply: (reply: unknown) => Promise<unknown>;
          replaceReply?: (handle: unknown, reply: unknown) => Promise<unknown>;
        };
      }) => {
        const notice = await adapter.postReply({
          purpose: 'progress',
          message: 'Inference is being retried.',
        });
        expect(adapter.replaceReply).toBeDefined();
        await adapter.replaceReply!(notice, {
          purpose: 'closeout',
          message: 'Done from Linear.',
        });
        return 'Done';
      },
    );

    await deliverFastAgentParentEventWithLock(
      {
        parent: linearParent,
        event: {
          type: 'human_follow_up',
          eventId: 'github:comment:903',
          currentMessageId: 'github:comment:903',
          userId: 'user-2',
          question: 'Please retry that.',
          senderDisplayName: 'alice',
          sourceControlReplyTarget: {
            provider: 'github',
            host: 'github.com',
            repositoryFullName: 'acme/api',
            kind: 'pull',
            number: 42,
            url: 'https://github.com/acme/api/pull/42',
          },
        },
      },
      mocks.releaseTurnLock,
    );

    // Linear cannot edit, so it receives the final reply as a new response,
    // the same as it would without a routed target; the pull request comment
    // is edited in place rather than duplicated.
    expect(mocks.linearEmitResponse).toHaveBeenCalledTimes(2);
    expect(mocks.linearEmitResponse.mock.calls[1]?.[1]).toContain(
      'Done from Linear.',
    );
    expect(mocks.postSourceControlComment).toHaveBeenCalledOnce();
    expect(mocks.updateSourceControlComment).toHaveBeenCalledOnce();
    expect(mocks.updateSourceControlComment.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        messageId: 'comment-1',
        body: expect.stringContaining('Done from Linear.'),
      }),
    );
  });
});
