const {
  mockFindFirstSlackInstallation,
  mockFindActiveSlackInstallationForChannel,
  mockResolveTeamsCredentials,
  mockResolveTelegramCredentials,
  mockResolveDiscordCredentials,
  mockTeamsServiceUrlRows,
  mockFindTeamsPrimaryConversation,
  mockFindTelegramPrimaryChatId,
  mockFindDiscordDefaultDestination,
  mockFindConfiguredDiscordDefaultChannel,
  mockFindUserDirectMessageDestination,
  mockCanStartAgentMailConversationWithUser,
  mockPrepareAgentMailConversation,
  mockAgentMailPostMessage,
} = vi.hoisted(() => ({
  mockFindFirstSlackInstallation: vi.fn(),
  mockFindActiveSlackInstallationForChannel: vi.fn(),
  mockResolveTeamsCredentials: vi.fn(),
  mockResolveTelegramCredentials: vi.fn(),
  mockResolveDiscordCredentials: vi.fn(),
  mockTeamsServiceUrlRows: vi.fn(),
  mockFindTeamsPrimaryConversation: vi.fn(),
  mockFindTelegramPrimaryChatId: vi.fn(),
  mockFindDiscordDefaultDestination: vi.fn(),
  mockFindConfiguredDiscordDefaultChannel: vi.fn(),
  mockFindUserDirectMessageDestination: vi.fn(),
  mockCanStartAgentMailConversationWithUser: vi.fn(),
  mockPrepareAgentMailConversation: vi.fn(),
  mockAgentMailPostMessage: vi.fn(),
}));

vi.mock('../../lib/agentmail/outbound', () => ({
  canStartAgentMailConversationWithUser:
    mockCanStartAgentMailConversationWithUser,
  prepareAgentMailConversation: mockPrepareAgentMailConversation,
}));

vi.mock('../../lib/agentmail-communication', () => ({
  createAgentMailCommunicationProviderFromRuntimeCredentials: vi.fn(
    async () => ({ postMessage: mockAgentMailPostMessage }),
  ),
}));

vi.mock('@roomote/db/server', () => ({
  findActiveSlackInstallationForChannel:
    mockFindActiveSlackInstallationForChannel,
  db: {
    query: {
      slackInstallations: { findFirst: mockFindFirstSlackInstallation },
    },
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: mockTeamsServiceUrlRows,
        })),
      })),
    })),
  },
  and: vi.fn((...args: unknown[]) => ({ and: args })),
  eq: vi.fn((left: unknown, right: unknown) => ({ eq: [left, right] })),
  isNotNull: vi.fn((column: unknown) => ({ isNotNull: column })),
  resolveTeamsBotRuntimeCredentials: mockResolveTeamsCredentials,
  resolveTelegramRuntimeCredentials: mockResolveTelegramCredentials,
  resolveDiscordRuntimeCredentials: mockResolveDiscordCredentials,
  slackInstallations: { id: 'id', isActive: 'isActive' },
  teamsInstallations: {
    conversationId: 'conversationId',
    serviceUrl: 'serviceUrl',
    isActive: 'isActive',
  },
}));

vi.mock('../../lib/teams-primary-conversation', () => ({
  findTeamsPrimaryConversation: mockFindTeamsPrimaryConversation,
}));

vi.mock('../../lib/telegram-primary-chat', () => ({
  findTelegramPrimaryChatId: mockFindTelegramPrimaryChatId,
}));

vi.mock('../../lib/discord-persistence', () => ({
  findDiscordDefaultDestination: mockFindDiscordDefaultDestination,
  findConfiguredDiscordDefaultChannel: mockFindConfiguredDiscordDefaultChannel,
}));

vi.mock('../../lib/user-direct-message', () => ({
  findUserDirectMessageDestination: mockFindUserDirectMessageDestination,
}));

import {
  buildDestinationPromptContext,
  buildDestinationTaskPayloadFields,
  hasAutomationEmailTarget,
  listConnectedCommunicationProviders,
  resolveAutomationRuntimeDestination,
  prepareAutomationReportDestination,
  sendAutomationEmailReport,
} from '../destination';

describe('listConnectedCommunicationProviders', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCanStartAgentMailConversationWithUser.mockResolvedValue(true);
  });

  it('resolves the exact Email identity before chat fallbacks', async () => {
    await expect(
      resolveAutomationRuntimeDestination({
        runtime: {
          destination: {
            provider: 'slack',
            channelId: 'C_MANAGER',
            source: 'manager_channel',
          },
          targets: [
            {
              provider: 'email',
              targetKind: 'email_user',
              externalRef: 'user-1',
              metadata: { emailIdentityId: 'verified:user-1:opaque' },
            },
          ],
        },
        slackConnected: true,
      }),
    ).resolves.toEqual({
      provider: 'email',
      channelId: 'user-1',
      userId: 'user-1',
      identityId: 'verified:user-1:opaque',
      source: 'automation_target',
    });
  });

  it('does not substitute chat when an explicit Email identity is unavailable', async () => {
    mockCanStartAgentMailConversationWithUser.mockResolvedValue(false);
    await expect(
      resolveAutomationRuntimeDestination({
        runtime: {
          destination: {
            provider: 'slack',
            channelId: 'C_MANAGER',
            source: 'manager_channel',
          },
          targets: [
            {
              provider: 'email',
              targetKind: 'email_user',
              externalRef: 'user-1',
              metadata: { emailIdentityId: 'verified:user-1:opaque' },
            },
          ],
        },
        slackConnected: true,
      }),
    ).resolves.toBeNull();
  });

  it('lists providers in waterfall order', async () => {
    mockFindFirstSlackInstallation.mockResolvedValue({ id: 'inst-1' });
    mockResolveTeamsCredentials.mockResolvedValue({
      botAppId: 'app',
      botAppPassword: 'secret',
    });
    mockResolveTelegramCredentials.mockResolvedValue({ botToken: '123:abc' });
    mockResolveDiscordCredentials.mockResolvedValue({ botToken: 'discord' });

    await expect(listConnectedCommunicationProviders()).resolves.toEqual([
      'slack',
      'teams',
      'telegram',
      'discord',
    ]);
  });

  it('returns empty when nothing is connected', async () => {
    mockFindFirstSlackInstallation.mockResolvedValue(undefined);
    mockResolveTeamsCredentials.mockResolvedValue({
      botAppId: null,
      botAppPassword: null,
    });
    mockResolveTelegramCredentials.mockResolvedValue({ botToken: null });
    mockResolveDiscordCredentials.mockResolvedValue({ botToken: null });

    await expect(listConnectedCommunicationProviders()).resolves.toEqual([]);
  });
});

describe('resolveAutomationRuntimeDestination', () => {
  it('resolves an explicit cross-provider user target before manager fallback', async () => {
    mockFindUserDirectMessageDestination.mockResolvedValue({
      channelId: 'discord-dm-1',
    });

    await expect(
      resolveAutomationRuntimeDestination({
        runtime: {
          destination: {
            provider: 'slack',
            channelId: 'C_MANAGER',
            source: 'manager_channel',
          },
          targets: [
            {
              provider: 'discord',
              targetKind: 'discord_user',
              externalRef: 'user-1',
            },
          ],
        },
        slackConnected: true,
      }),
    ).resolves.toEqual({
      provider: 'discord',
      channelId: 'discord-dm-1',
      source: 'automation_target',
    });
    expect(mockFindUserDirectMessageDestination).toHaveBeenCalledWith(
      'discord',
      'user-1',
    );
  });

  it('resolves a deployment DM default when no explicit target exists', async () => {
    mockFindUserDirectMessageDestination.mockResolvedValue({
      channelId: 'discord-default-dm',
    });

    await expect(
      resolveAutomationRuntimeDestination({
        runtime: {
          destination: null,
          defaultAutomationTarget: {
            provider: 'discord',
            targetKind: 'discord_user',
            externalRef: 'default-recipient',
          },
        },
        slackConnected: false,
      }),
    ).resolves.toEqual({
      provider: 'discord',
      channelId: 'discord-default-dm',
      source: 'manager_channel',
    });
  });

  it('resolves a deployment email default when no explicit target exists', async () => {
    mockCanStartAgentMailConversationWithUser.mockResolvedValue(true);

    await expect(
      resolveAutomationRuntimeDestination({
        runtime: {
          destination: null,
          defaultAutomationTarget: {
            provider: 'email',
            targetKind: 'email_user',
            externalRef: 'default-recipient',
            metadata: { emailIdentityId: 'identity-1' },
          },
        },
        slackConnected: false,
      }),
    ).resolves.toEqual({
      provider: 'email',
      channelId: 'default-recipient',
      userId: 'default-recipient',
      identityId: 'identity-1',
      source: 'manager_channel',
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('binds the manager fallback to its resolved active Slack owner', async () => {
    mockFindActiveSlackInstallationForChannel.mockResolvedValue({
      teamId: 'T-B',
    });
    await expect(
      resolveAutomationRuntimeDestination({
        runtime: {
          destination: {
            provider: 'slack',
            channelId: 'C123',
            source: 'manager_channel',
          },
        },
        slackConnected: true,
      }),
    ).resolves.toEqual({
      provider: 'slack',
      channelId: 'C123',
      source: 'manager_channel',
      teamId: 'T-B',
    });
    expect(mockFindActiveSlackInstallationForChannel).toHaveBeenCalledWith(
      'C123',
    );
  });

  it('fails closed when the manager channel has no safe active installation', async () => {
    mockFindActiveSlackInstallationForChannel.mockResolvedValue(null);
    await expect(
      resolveAutomationRuntimeDestination({
        runtime: {
          destination: {
            provider: 'slack',
            channelId: 'C123',
            source: 'manager_channel',
          },
        },
        slackConnected: true,
      }),
    ).resolves.toBeNull();
    expect(mockFindTeamsPrimaryConversation).not.toHaveBeenCalled();
  });

  it('preserves explicit Slack destinations without consulting manager ownership', async () => {
    const destination = {
      provider: 'slack',
      channelId: 'C123',
      teamId: 'T-EXPLICIT',
      source: 'automation_target',
    } as const;
    await expect(
      resolveAutomationRuntimeDestination({
        runtime: { destination },
        slackConnected: true,
      }),
    ).resolves.toEqual(destination);
    expect(mockFindActiveSlackInstallationForChannel).not.toHaveBeenCalled();
  });

  it('ignores a saved slack destination after Slack disconnects and falls back', async () => {
    mockFindTeamsPrimaryConversation.mockResolvedValue({
      conversationId: '19:primary@thread.v2',
      serviceUrl: 'https://smba.example/amer/',
      conversationType: 'channel',
    });

    await expect(
      resolveAutomationRuntimeDestination({
        runtime: {
          destination: {
            provider: 'slack',
            channelId: 'C123',
            source: 'manager_channel',
          },
        },
        slackConnected: false,
      }),
    ).resolves.toEqual({
      provider: 'teams',
      channelId: '19:primary@thread.v2',
      serviceUrl: 'https://smba.example/amer/',
      source: 'primary_conversation',
    });
  });

  it('resolves the serviceUrl for a teams destination', async () => {
    mockTeamsServiceUrlRows.mockResolvedValue([
      { serviceUrl: 'https://smba.example/amer/' },
    ]);

    await expect(
      resolveAutomationRuntimeDestination({
        runtime: {
          destination: {
            provider: 'teams',
            channelId: '19:conv@thread.v2',
            source: 'automation_target',
          },
        },
        slackConnected: false,
      }),
    ).resolves.toEqual({
      provider: 'teams',
      channelId: '19:conv@thread.v2',
      serviceUrl: 'https://smba.example/amer/',
      source: 'automation_target',
    });
  });

  it('returns null for a teams destination with no resolvable serviceUrl', async () => {
    mockTeamsServiceUrlRows.mockResolvedValue([]);

    await expect(
      resolveAutomationRuntimeDestination({
        runtime: {
          destination: {
            provider: 'teams',
            channelId: '19:conv@thread.v2',
            source: 'automation_target',
          },
        },
        slackConnected: false,
      }),
    ).resolves.toBeNull();
  });

  it('keeps the manager-channel nudge on Slack deployments without a destination', async () => {
    await expect(
      resolveAutomationRuntimeDestination({
        runtime: { destination: null },
        slackConnected: true,
      }),
    ).resolves.toBeNull();
    expect(mockFindTeamsPrimaryConversation).not.toHaveBeenCalled();
  });

  it('falls back to the triggering admin DM when requested', async () => {
    mockFindFirstSlackInstallation.mockResolvedValue({ id: 'inst-1' });
    mockResolveTeamsCredentials.mockResolvedValue({
      botAppId: null,
      botAppPassword: null,
    });
    mockResolveTelegramCredentials.mockResolvedValue({ botToken: null });
    mockResolveDiscordCredentials.mockResolvedValue({ botToken: null });
    mockFindUserDirectMessageDestination.mockResolvedValue({
      channelId: 'D123',
      teamId: 'T123',
    });

    await expect(
      resolveAutomationRuntimeDestination({
        runtime: { destination: null },
        slackConnected: true,
        fallbackUserId: 'user-1',
      }),
    ).resolves.toEqual({
      provider: 'slack',
      channelId: 'D123',
      teamId: 'T123',
      source: 'automation_target',
    });
    expect(mockFindUserDirectMessageDestination).toHaveBeenCalledWith(
      'slack',
      'user-1',
    );
  });

  it('prefers the selected Discord channel to an inferred owner DM', async () => {
    mockFindConfiguredDiscordDefaultChannel.mockResolvedValueOnce({
      guildId: 'guild-1',
      defaultChannelId: 'channel-1',
    });
    mockFindDiscordDefaultDestination.mockResolvedValueOnce({
      guildId: 'guild-1',
      channelId: 'channel-1',
    });
    await expect(
      resolveAutomationRuntimeDestination({
        runtime: { destination: null },
        slackConnected: false,
        fallbackUserId: 'user-1',
      }),
    ).resolves.toEqual({
      provider: 'discord',
      channelId: 'channel-1',
      source: 'primary_conversation',
    });
    expect(mockFindUserDirectMessageDestination).not.toHaveBeenCalled();
  });

  it('does not replace an unavailable selected channel with an owner DM', async () => {
    mockFindConfiguredDiscordDefaultChannel.mockResolvedValueOnce({
      guildId: 'guild-1',
      defaultChannelId: 'channel-1',
    });
    mockFindDiscordDefaultDestination.mockResolvedValueOnce(null);
    await expect(
      resolveAutomationRuntimeDestination({
        runtime: { destination: null },
        slackConnected: false,
        fallbackUserId: 'user-1',
      }),
    ).resolves.toBeNull();
    expect(mockFindUserDirectMessageDestination).not.toHaveBeenCalled();
  });

  it('preserves an explicit Discord DM even when a shared channel exists', async () => {
    const target = {
      provider: 'discord' as const,
      targetKind: 'discord_user' as const,
      externalRef: 'user-1',
    };
    mockFindUserDirectMessageDestination.mockResolvedValueOnce({
      channelId: 'explicit-dm',
    });
    await expect(
      resolveAutomationRuntimeDestination({
        runtime: { destination: null, targets: [target] },
        slackConnected: false,
      }),
    ).resolves.toEqual({
      provider: 'discord',
      channelId: 'explicit-dm',
      source: 'automation_target',
    });
    expect(mockFindConfiguredDiscordDefaultChannel).not.toHaveBeenCalled();
  });

  it('falls back to the primary Teams conversation on Slack-less deployments', async () => {
    mockFindTeamsPrimaryConversation.mockResolvedValue({
      conversationId: '19:primary@thread.v2',
      serviceUrl: 'https://smba.example/amer/',
      conversationType: 'channel',
    });

    await expect(
      resolveAutomationRuntimeDestination({
        runtime: { destination: null },
        slackConnected: false,
      }),
    ).resolves.toEqual({
      provider: 'teams',
      channelId: '19:primary@thread.v2',
      serviceUrl: 'https://smba.example/amer/',
      source: 'primary_conversation',
    });
  });

  it('falls back to the Telegram primary chat after Teams', async () => {
    mockFindTeamsPrimaryConversation.mockResolvedValue(null);
    mockFindTelegramPrimaryChatId.mockResolvedValue('-100123');

    await expect(
      resolveAutomationRuntimeDestination({
        runtime: { destination: null },
        slackConnected: false,
      }),
    ).resolves.toEqual({
      provider: 'telegram',
      channelId: '-100123',
      source: 'primary_conversation',
    });
  });

  it('falls back to the Discord default destination after Telegram', async () => {
    mockFindTeamsPrimaryConversation.mockResolvedValue(null);
    mockFindTelegramPrimaryChatId.mockResolvedValue(null);
    mockFindDiscordDefaultDestination.mockResolvedValue({
      guildId: 'guild-1',
      channelId: 'channel-1',
      channelType: 0,
    });

    await expect(
      resolveAutomationRuntimeDestination({
        runtime: { destination: null },
        slackConnected: false,
      }),
    ).resolves.toEqual({
      provider: 'discord',
      channelId: 'channel-1',
      source: 'primary_conversation',
    });
  });
});

describe('payload fields and prompt context', () => {
  it('prepares a durable Email conversation and stamps its internal thread', async () => {
    mockPrepareAgentMailConversation.mockResolvedValue({
      conversationId: 'conversation-1',
      inboxId: 'roomote@example.test',
      messageId: null,
    });
    const prepared = await prepareAutomationReportDestination(
      {
        provider: 'email',
        channelId: 'user-1',
        userId: 'user-1',
        identityId: 'verified:user-1:opaque',
        source: 'automation_target',
      },
      { subject: 'Report', conversationKey: 'builtin:test:1' },
    );
    expect(buildDestinationTaskPayloadFields(prepared)).toEqual({
      communicationProvider: 'agentmail',
      communicationChannelId: 'roomote@example.test',
      communicationThreadId: 'conversation-1',
    });
    expect(buildDestinationPromptContext(prepared)).toEqual({
      channelTag: 'channel_id',
      destinationRef: 'roomote@example.test',
      postToolName: 'send_chat_reply',
      surfaceLabel: 'Email',
    });
  });

  it('sends a first Email report through the prepared AgentMail thread', async () => {
    mockPrepareAgentMailConversation.mockResolvedValue({
      conversationId: 'conversation-1',
      inboxId: 'roomote@example.test',
      messageId: null,
    });
    await sendAutomationEmailReport(
      {
        provider: 'email',
        channelId: 'user-1',
        userId: 'user-1',
        identityId: 'verified:user-1:opaque',
        source: 'automation_target',
      },
      {
        subject: 'Report',
        conversationKey: 'builtin:test:1',
        text: 'Finished',
        idempotencyKey: 'builtin:test:1:report',
      },
    );
    expect(mockAgentMailPostMessage).toHaveBeenCalledWith({
      channelId: 'roomote@example.test',
      threadId: 'conversation-1',
      text: 'Finished',
      textFormat: 'markdown',
      idempotencyKey: 'builtin:test:1:report',
    });
  });
  it('stamps the resolved Slack team into task payloads', () => {
    expect(
      buildDestinationTaskPayloadFields({
        provider: 'slack',
        channelId: 'C123',
        teamId: 'T-B',
        source: 'manager_channel',
      }),
    ).toEqual({
      communicationProvider: 'slack',
      communicationChannelId: 'C123',
      teamId: 'T-B',
    });
  });
  it('stamps nothing for slack destinations', () => {
    expect(
      buildDestinationTaskPayloadFields({
        provider: 'slack',
        channelId: 'C123',
        source: 'manager_channel',
      }),
    ).toEqual({
      communicationProvider: 'slack',
      communicationChannelId: 'C123',
    });
  });

  it('stamps communication fields for teams destinations', () => {
    expect(
      buildDestinationTaskPayloadFields({
        provider: 'teams',
        channelId: '19:conv@thread.v2',
        serviceUrl: 'https://smba.example/amer/',
        source: 'automation_target',
      }),
    ).toEqual({
      communicationProvider: 'teams',
      communicationChannelId: '19:conv@thread.v2',
      communicationServiceUrl: 'https://smba.example/amer/',
    });
  });

  it('builds surface-correct prompt context', () => {
    expect(
      buildDestinationPromptContext({
        provider: 'slack',
        channelId: 'C1',
        source: 'manager_channel',
      }),
    ).toEqual({
      channelTag: 'chat_destination',
      destinationRef: 'slack:current',
      postToolName: 'send_chat_message',
      surfaceLabel: 'Slack',
    });
    expect(
      buildDestinationPromptContext({
        provider: 'telegram',
        channelId: '1',
        source: 'automation_target',
      }),
    ).toEqual({
      channelTag: 'chat_destination',
      destinationRef: 'telegram:current',
      postToolName: 'send_chat_message',
      surfaceLabel: 'Telegram',
    });
    expect(
      buildDestinationPromptContext({
        provider: 'discord',
        channelId: 'channel-1',
        source: 'automation_target',
      }),
    ).toEqual({
      channelTag: 'chat_destination',
      destinationRef: 'discord:current',
      postToolName: 'send_chat_message',
      surfaceLabel: 'Discord',
    });
  });
});

describe('hasAutomationEmailTarget', () => {
  const emailDefault = {
    provider: 'email' as const,
    targetKind: 'email_user' as const,
    externalRef: 'default-recipient',
    metadata: { emailIdentityId: 'identity-1' },
  };

  it('applies an Email deployment default only without an explicit destination', () => {
    expect(
      hasAutomationEmailTarget({
        targets: [],
        defaultAutomationTarget: emailDefault,
      }),
    ).toBe(true);
    expect(
      hasAutomationEmailTarget({
        targets: [
          {
            provider: 'slack',
            targetKind: 'slack_channel',
            externalRef: 'C-EXPLICIT',
          },
        ],
        defaultAutomationTarget: emailDefault,
      }),
    ).toBe(false);
  });

  it('keeps an explicit Email target regardless of the deployment default', () => {
    expect(
      hasAutomationEmailTarget({
        targets: [emailDefault],
        defaultAutomationTarget: {
          provider: 'slack',
          targetKind: 'slack_channel',
          externalRef: 'C-DEFAULT',
        },
      }),
    ).toBe(true);
  });
});
