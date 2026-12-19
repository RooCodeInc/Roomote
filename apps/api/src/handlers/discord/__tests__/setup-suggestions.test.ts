import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  buildRowsMock,
  claimWorkItemMock,
  createDirectMessageMock,
  createTaskThreadMock,
  enqueueFollowupMock,
  findDestinationMock,
  findConfiguredChannelMock,
  findUserMappingMock,
  findTrackedCardMock,
  hasTrackedMock,
  insertRowsMock,
  postMessageMock,
  resolveProviderMock,
  scheduleFollowupMock,
} = vi.hoisted(() => ({
  buildRowsMock: vi.fn(),
  claimWorkItemMock: vi.fn(),
  createDirectMessageMock: vi.fn(),
  createTaskThreadMock: vi.fn(),
  enqueueFollowupMock: vi.fn(),
  findDestinationMock: vi.fn(),
  findConfiguredChannelMock: vi.fn(),
  findUserMappingMock: vi.fn(),
  findTrackedCardMock: vi.fn(),
  hasTrackedMock: vi.fn(),
  insertRowsMock: vi.fn(),
  postMessageMock: vi.fn(),
  resolveProviderMock: vi.fn(),
  scheduleFollowupMock: vi.fn(),
}));

vi.mock('@roomote/db/server', () => ({
  and: vi.fn((...values: unknown[]) => values),
  eq: vi.fn((...values: unknown[]) => values),
  claimWorkItem: claimWorkItemMock,
  trackedMessages: {
    surface: 'surface',
    kind: 'kind',
    channelId: 'channelId',
    workItemId: 'workItemId',
  },
  db: {
    query: {
      trackedMessages: { findFirst: findTrackedCardMock },
    },
  },
}));

vi.mock('@roomote/sdk/server', () => ({
  enqueueDiscordSuggestedTasksOnboardingFollowup: enqueueFollowupMock,
  findDiscordDefaultDestination: findDestinationMock,
  findConfiguredDiscordDefaultChannel: findConfiguredChannelMock,
  findDiscordUserMappingByRoomoteUserId: findUserMappingMock,
}));

vi.mock('../../tasks/setup-suggestion-lifecycle.js', () => ({
  MAX_SETUP_SUGGESTIONS: 5,
  buildInlineSuggestionIdeaLines: vi.fn(() => [
    '**1. Fix tests**\nRepair the flaky test.',
  ]),
  buildSharedMessageSuggestionRows: buildRowsMock,
  hasTrackedSetupSuggestionMessages: hasTrackedMock,
  insertSetupSuggestionMessageRows: insertRowsMock,
  scheduleSuggestedTasksFollowupBestEffort: scheduleFollowupMock,
}));

vi.mock('../../tasks/communication-task-thread.js', () => ({
  buildCommunicationTaskThreadName: vi.fn((value: string) => value),
}));

vi.mock('../provider.js', () => ({
  resolveDiscordProvider: resolveProviderMock,
}));

import {
  claimDiscordSuggestionLaunch,
  postSetupTaskSuggestionsToDiscord,
} from '../setup-suggestions';

describe('Discord setup suggestions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findDestinationMock.mockResolvedValue({
      guildId: 'guild-1',
      channelId: 'channel-1',
      channelType: 0,
    });
    findUserMappingMock.mockResolvedValue(null);
    hasTrackedMock.mockResolvedValue(false);
    createTaskThreadMock.mockResolvedValue({
      channelId: 'thread-1',
      parentChannelId: 'channel-1',
      messageId: 'message-1',
      kind: 'thread',
      name: 'Suggested tasks',
    });
    resolveProviderMock.mockResolvedValue({
      provider: {
        createDirectMessage: createDirectMessageMock,
        createTaskThread: createTaskThreadMock,
        postMessage: postMessageMock,
      },
    });
    buildRowsMock.mockReturnValue([{ id: 'tracked-1' }]);
    enqueueFollowupMock.mockResolvedValue({ enqueued: true, jobId: 'job-1' });
    scheduleFollowupMock.mockImplementation(
      async ({ enqueue }: { enqueue: () => Promise<unknown> }) => enqueue(),
    );
    findTrackedCardMock.mockResolvedValue({ id: 'tracked-1' });
    claimWorkItemMock.mockResolvedValue({
      id: 'suggestion-1',
      title: 'Fix tests',
      brief: 'Repair the flaky test.',
      investigationContext: null,
      targetRepositoryFullName: 'owner/repo',
      launchClaimedAt: new Date('2026-07-12T12:00:00.000Z'),
    });
  });

  it('sends setup suggestions to the linked user by DM when no server destination exists', async () => {
    findDestinationMock.mockResolvedValue(null);
    findUserMappingMock.mockResolvedValue({
      discordUserId: 'discord-user-1',
    });
    createDirectMessageMock.mockResolvedValue({
      id: 'dm-channel-1',
      name: 'Direct message',
      type: 1,
    });
    postMessageMock.mockResolvedValue({
      provider: 'discord',
      channelId: 'dm-channel-1',
      messageId: 'dm-message-1',
    });

    const delivered = await postSetupTaskSuggestionsToDiscord({
      sourceTaskId: 'setup-task-1',
      createdByUserId: 'user-1',
      suggestions: [
        { id: 'suggestion-1', title: 'Fix tests', brief: 'Repair it.' },
      ],
    });

    expect(delivered).toBe(true);
    // The DM is only the fallback: the default channel is consulted first.
    expect(findDestinationMock).toHaveBeenCalled();
    expect(createDirectMessageMock).toHaveBeenCalledWith('discord-user-1');
    expect(postMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'dm-channel-1',
        buttons: expect.any(Array),
      }),
    );
    expect(buildRowsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'dm-message-1',
        channelId: 'dm-channel-1',
      }),
    );
    expect(enqueueFollowupMock).toHaveBeenCalledWith({
      guildId: null,
      channelId: 'dm-channel-1',
      threadId: 'dm-channel-1',
      introMessageId: 'dm-message-1',
      sourceTaskId: 'setup-task-1',
    });
  });

  it('does not DM setup suggestions when the configured channel is unavailable', async () => {
    findDestinationMock.mockResolvedValue(null);
    findConfiguredChannelMock.mockResolvedValueOnce({
      guildId: 'guild-1',
      defaultChannelId: 'unavailable',
    });
    findUserMappingMock.mockResolvedValue({ discordUserId: 'discord-user-1' });
    await expect(
      postSetupTaskSuggestionsToDiscord({
        sourceTaskId: 'setup-task-1',
        createdByUserId: 'user-1',
        suggestions: [
          { id: 'suggestion-1', title: 'Fix tests', brief: 'Repair it.' },
        ],
      }),
    ).resolves.toBe(false);
    expect(createDirectMessageMock).not.toHaveBeenCalled();
    expect(findUserMappingMock).not.toHaveBeenCalled();
  });

  it('posts one thread with launch buttons and tracks the thread channel', async () => {
    // Even with a linked DM available, the default channel wins: onboarding
    // suggestions go where the team can see them, matching Slack.
    findUserMappingMock.mockResolvedValue({ discordUserId: 'discord-user-1' });

    const delivered = await postSetupTaskSuggestionsToDiscord({
      sourceTaskId: 'setup-task-1',
      createdByUserId: 'user-1',
      suggestions: [
        { id: 'suggestion-1', title: 'Fix tests', brief: 'Repair it.' },
      ],
    });

    expect(delivered).toBe(true);
    expect(createDirectMessageMock).not.toHaveBeenCalled();
    expect(createTaskThreadMock).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'channel-1',
        name: 'Suggested tasks',
        buttons: [
          [
            {
              text: '▶️ Start idea 1',
              callbackData: 'idea:suggestion-1',
            },
          ],
        ],
      }),
    );
    expect(buildRowsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: 'discord',
        messageId: 'message-1',
        channelId: 'thread-1',
      }),
    );
    expect(insertRowsMock).toHaveBeenCalledWith([{ id: 'tracked-1' }]);
    expect(enqueueFollowupMock).toHaveBeenCalledWith({
      guildId: 'guild-1',
      channelId: 'channel-1',
      threadId: 'thread-1',
      introMessageId: 'message-1',
      sourceTaskId: 'setup-task-1',
    });
  });

  it('requires the button to belong to the current Discord thread', async () => {
    findTrackedCardMock.mockResolvedValueOnce({
      id: 'tracked-1',
      metadata: { originSessionId: 'session-card' },
    });
    const claim = await claimDiscordSuggestionLaunch({
      suggestionId: 'suggestion-1',
      channelId: 'thread-1',
    });

    expect(findTrackedCardMock).toHaveBeenCalledWith(
      expect.objectContaining({ columns: { id: true, metadata: true } }),
    );
    expect(claimWorkItemMock).toHaveBeenCalledWith(expect.anything(), {
      id: 'suggestion-1',
    });
    expect(claim).toMatchObject({
      id: 'suggestion-1',
      targetRepositoryFullName: 'owner/repo',
      originSessionId: 'session-card',
    });

    findTrackedCardMock.mockResolvedValueOnce(null);
    await expect(
      claimDiscordSuggestionLaunch({
        suggestionId: 'suggestion-1',
        channelId: 'different-thread',
      }),
    ).resolves.toBeNull();
  });

  it('discards pinned metadata for router-launched suggestion cards', async () => {
    findTrackedCardMock.mockResolvedValue({
      id: 'tracked-1',
      metadata: { launchRouting: 'router' },
    });
    claimWorkItemMock.mockResolvedValue({
      id: 'suggestion-1',
      title: 'Fix tests',
      brief: 'Repair the flaky test.',
      investigationContext: 'Legacy context.',
      targetRepositoryFullName: 'wrong/repo',
      targetEnvironmentId: 'wrong-environment',
      launchClaimedAt: new Date('2026-07-12T12:00:00.000Z'),
    });

    const claim = await claimDiscordSuggestionLaunch({
      suggestionId: 'suggestion-1',
      channelId: 'thread-1',
    });

    expect(claim).toMatchObject({
      investigationContext: null,
      targetRepositoryFullName: null,
      targetEnvironmentId: null,
      usesRouterLaunch: true,
    });
    expect(claim?.launchTarget).toBeUndefined();
  });

  it("keeps the card's explicit launch target so a deleted environment fails loudly", async () => {
    findTrackedCardMock.mockResolvedValue({
      id: 'tracked-1',
      metadata: { launchTarget: 'env-1' },
    });
    claimWorkItemMock.mockResolvedValue({
      id: 'suggestion-1',
      title: 'Fix tests',
      brief: 'Repair the flaky test.',
      investigationContext: null,
      targetRepositoryFullName: null,
      // The environment FK was cleared after the card was posted.
      targetEnvironmentId: null,
      launchClaimedAt: new Date('2026-07-12T12:00:00.000Z'),
    });

    const claim = await claimDiscordSuggestionLaunch({
      suggestionId: 'suggestion-1',
      channelId: 'thread-1',
    });

    expect(claim).toMatchObject({
      launchTarget: 'env-1',
      usesRouterLaunch: false,
    });
  });
});
