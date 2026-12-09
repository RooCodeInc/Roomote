import { DiscordCommunicationProvider } from '@roomote/communication/discord-provider';
import { MockDiscordServer } from '@roomote/communication/mock-discord-server';

const mocks = vi.hoisted(() => ({
  configured: vi.fn(),
  destination: vi.fn(),
  provider: vi.fn(),
  post: vi.fn(),
  thread: vi.fn(),
  dm: vi.fn(),
}));
vi.mock('./discord-persistence', () => ({
  findConfiguredDiscordDefaultChannel: mocks.configured,
  findDiscordDefaultDestination: mocks.destination,
}));
vi.mock('./discord-communication', () => ({
  createDiscordCommunicationProviderFromRuntimeCredentials: mocks.provider,
}));
vi.mock('./user-direct-message', () => ({
  sendUserDirectMessageBestEffortWithReceipts: mocks.dm,
}));
vi.mock('@roomote/communication', () => ({
  buildFastSessionUrl: (_provider: string, sessionId: string) =>
    `https://roomote.test/sessions/${sessionId}`,
}));

import { sendProactiveNotificationWithReceipts as sendWebNotificationWithReceipts } from './proactive-notification-delivery';

const input = {
  userId: 'user-1',
  sessionId: 'session-1',
  href: 'https://roomote.test/task/task-1',
  text: 'Private response content',
  logContext: 'test',
  idempotencyKey: 'event-1',
  presentation: {
    sessionId: 'session-1',
    initialUserMessage: { senderDisplayName: 'User', text: 'Private prompt' },
  },
  replyAnchor: {
    provider: 'discord' as const,
    workspaceId: 'dm',
    channelId: 'old-dm',
    messageId: 'old-message',
  },
};

describe('automatic web notification delivery', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.configured.mockResolvedValue({
      guildId: 'guild-1',
      defaultChannelId: 'channel-1',
    });
    mocks.destination.mockResolvedValue({
      guildId: 'guild-1',
      channelId: 'channel-1',
      channelType: 0,
    });
    mocks.provider.mockResolvedValue({
      postMessage: mocks.post,
      createTaskThread: mocks.thread,
    });
    mocks.post.mockResolvedValue({ messageId: 'message-1' });
    mocks.thread.mockResolvedValue({
      channelId: 'thread-1',
      messageId: 'starter-1',
    });
  });

  it('uses the configured channel without a personal identity, ignoring stale DM anchors and transcript quotes', async () => {
    await expect(sendWebNotificationWithReceipts(input)).resolves.toEqual({
      deliveredProviders: ['discord'],
      receipts: [
        {
          provider: 'discord',
          workspaceId: 'guild-1',
          channelId: 'channel-1',
          messageId: 'message-1',
        },
      ],
    });
    expect(mocks.post).toHaveBeenCalledWith({
      channelId: 'channel-1',
      text: 'A session update is ready. [View the session](https://roomote.test/sessions/session-1)',
      idempotencyKey: 'event-1',
    });
    expect(mocks.dm).not.toHaveBeenCalled();
  });

  it.each([15, 16])(
    'creates a post for channel type %s',
    async (channelType) => {
      mocks.destination.mockResolvedValue({
        guildId: 'guild-1',
        channelId: 'channel-1',
        channelType,
      });
      const result = await sendWebNotificationWithReceipts(input);
      expect(result.receipts[0]).toMatchObject({
        workspaceId: 'guild-1',
        channelId: 'channel-1',
        threadId: 'thread-1',
        messageId: 'starter-1',
      });
      expect(mocks.thread).toHaveBeenCalledWith(
        expect.objectContaining({
          channelId: 'channel-1',
          initialText: expect.not.stringContaining('Private'),
        }),
      );
      expect(mocks.dm).not.toHaveBeenCalled();
    },
  );

  it('reuses only a thread in the currently selected guild channel', async () => {
    await sendWebNotificationWithReceipts({
      ...input,
      replyAnchor: {
        provider: 'discord',
        workspaceId: 'guild-1',
        channelId: 'channel-1',
        threadId: 'thread-1',
        messageId: 'last',
      },
    });
    expect(mocks.post).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: 'channel-1', threadId: 'thread-1' }),
    );
    expect(mocks.thread).not.toHaveBeenCalled();
  });

  it.each(['unavailable channel', 'send failure', 'missing credentials'])(
    'does not fall back to a DM after %s',
    async (failure) => {
      if (failure === 'unavailable channel')
        mocks.destination.mockResolvedValue(null);
      if (failure === 'send failure')
        mocks.post.mockRejectedValue(new Error('Forbidden'));
      if (failure === 'missing credentials')
        mocks.provider.mockResolvedValue(null);
      await expect(sendWebNotificationWithReceipts(input)).resolves.toEqual({
        deliveredProviders: [],
        receipts: [],
      });
      expect(mocks.dm).not.toHaveBeenCalled();
    },
  );

  it('preserves the personal waterfall when no shared destination is configured', async () => {
    mocks.configured.mockResolvedValue(null);
    mocks.dm.mockResolvedValue({
      deliveredProviders: ['discord'],
      receipts: [],
    });
    await sendWebNotificationWithReceipts(input);
    expect(mocks.dm).toHaveBeenCalledWith(input);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('does not reuse an obsolete guild receipt as a personal DM anchor', async () => {
    mocks.configured.mockResolvedValue(null);
    await sendWebNotificationWithReceipts({
      ...input,
      replyAnchor: {
        provider: 'discord',
        workspaceId: 'guild-1',
        channelId: 'old-channel',
        messageId: 'old-message',
      },
    });
    expect(mocks.dm.mock.calls[0]![0]).not.toHaveProperty('replyAnchor');
  });

  it('delivers and deduplicates real provider requests against the checked-in Discord harness without opening DMs', async () => {
    const server = new MockDiscordServer();
    mocks.provider.mockResolvedValue(
      new DiscordCommunicationProvider({
        botToken: server.botToken,
        apiBaseUrl: 'https://discord.example.test/api/v10',
        fetch: server.fetch as typeof fetch,
      }),
    );
    const channelId = '400000000000000001';
    mocks.destination.mockResolvedValue({
      guildId: server.guildId,
      channelId,
      channelType: 0,
    });
    const first = await sendWebNotificationWithReceipts(input);
    const retry = await sendWebNotificationWithReceipts(input);
    expect(retry).toEqual(first);
    const state = await (
      await server.fetch('https://discord.example.test/mock/state')
    ).json();
    expect(state.messages[channelId]).toHaveLength(1);
    expect(state.messages[channelId][0].content).not.toContain('Private');
    expect(
      state.requests.some((request: { path: string }) =>
        request.path.includes('/users/@me/channels'),
      ),
    ).toBe(false);
    expect(mocks.dm).not.toHaveBeenCalled();
  });

  it('continues forum alerts in the selected channel post with the real mock Discord transport', async () => {
    const server = new MockDiscordServer();
    const channelId = '400000000000000002';
    server.addChannel({
      id: channelId,
      guild_id: server.guildId,
      name: 'updates',
      type: 15,
    });
    mocks.provider.mockResolvedValue(
      new DiscordCommunicationProvider({
        botToken: server.botToken,
        apiBaseUrl: 'https://discord.example.test/api/v10',
        fetch: server.fetch as typeof fetch,
      }),
    );
    mocks.destination.mockResolvedValue({
      guildId: server.guildId,
      channelId,
      channelType: 15,
    });
    const first = await sendWebNotificationWithReceipts(input);
    expect(first.receipts).toHaveLength(1);
    await sendWebNotificationWithReceipts({
      ...input,
      idempotencyKey: 'event-2',
      replyAnchor: first.receipts[0],
    });
    const state = await (
      await server.fetch('https://discord.example.test/mock/state')
    ).json();
    const threadId = first.receipts[0]!.threadId!;
    expect(state.channels[threadId].parent_id).toBe(channelId);
    expect(state.messages[threadId]).toHaveLength(2);
    expect(
      state.requests.filter(
        (request: { method: string; path: string }) =>
          request.method === 'POST' && request.path.endsWith('/threads'),
      ),
    ).toHaveLength(1);
    expect(
      state.requests.some((request: { path: string }) =>
        request.path.includes('/users/@me/channels'),
      ),
    ).toBe(false);
    expect(mocks.dm).not.toHaveBeenCalled();
  });
});
