import { buildFastSessionUrl } from '@roomote/communication';
import {
  findConfiguredDiscordDefaultChannel,
  findDiscordDefaultDestination,
} from './discord-persistence';
import { createDiscordCommunicationProviderFromRuntimeCredentials } from './discord-communication';
import { sendUserDirectMessageBestEffortWithReceipts } from './user-direct-message';

/** Automatic web alerts honor the shared channel; explicit DM tools stay personal. */
export async function sendProactiveNotificationWithReceipts(
  input: Parameters<typeof sendUserDirectMessageBestEffortWithReceipts>[0] & {
    sessionId?: string;
    href: string;
  },
): ReturnType<typeof sendUserDirectMessageBestEffortWithReceipts> {
  const sharedDelivery = await sendConfiguredDiscordNotification(input);
  if (!sharedDelivery) {
    // A former guild-channel receipt must never become a personal-DM anchor
    // when the shared destination is cleared.
    const { replyAnchor, ...rest } = input;
    return sendUserDirectMessageBestEffortWithReceipts({
      ...rest,
      ...(replyAnchor &&
      !(replyAnchor.provider === 'discord' && replyAnchor.workspaceId !== 'dm')
        ? { replyAnchor }
        : {}),
    });
  }
  return sharedDelivery;
}

/** Null means no channel was configured; an empty result means delivery failed. */
export async function sendConfiguredDiscordNotification(input: {
  sessionId?: string;
  href: string;
  logContext: string;
  idempotencyKey?: string;
  replyAnchor?: Parameters<
    typeof sendUserDirectMessageBestEffortWithReceipts
  >[0]['replyAnchor'];
}): Promise<Awaited<
  ReturnType<typeof sendUserDirectMessageBestEffortWithReceipts>
> | null> {
  const configured = await findConfiguredDiscordDefaultChannel();
  if (!configured) return null;

  // Web transcript visibility does not authorize publishing its contents into
  // a shared channel. Send a link, without prompt/response/continuation quotes.
  const href = input.sessionId
    ? buildFastSessionUrl('discord', input.sessionId)
    : input.href;
  const text = input.sessionId
    ? `A session update is ready. [View the session](${href})`
    : `A Roomote update is ready. [View update](${href})`;
  try {
    const destination = await findDiscordDefaultDestination(configured.guildId);
    if (!destination) return { deliveredProviders: [], receipts: [] };
    const provider =
      await createDiscordCommunicationProviderFromRuntimeCredentials();
    if (!provider) return { deliveredProviders: [], receipts: [] };
    const anchor = input.replyAnchor;
    const sameChannel =
      anchor?.provider === 'discord' &&
      anchor.workspaceId === destination.guildId &&
      anchor.channelId === destination.channelId;
    const threadId = sameChannel ? anchor.threadId : undefined;
    // Forum/media channels require a post; ordinary guild channels accept a
    // root message with a deterministic nonce just like personal alerts.
    if (
      !threadId &&
      (destination.channelType === 15 || destination.channelType === 16)
    ) {
      const thread = await provider.createTaskThread({
        channelId: destination.channelId,
        name: 'Session update',
        initialText: text,
      });
      return {
        deliveredProviders: ['discord'],
        receipts: [
          {
            provider: 'discord',
            workspaceId: destination.guildId,
            channelId: destination.channelId,
            threadId: thread.channelId,
            messageId: thread.messageId!,
          },
        ],
      };
    }
    const posted = await provider.postMessage({
      channelId: destination.channelId,
      ...(threadId ? { threadId } : {}),
      text,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    });
    return {
      deliveredProviders: ['discord'],
      receipts: [
        {
          provider: 'discord',
          workspaceId: destination.guildId,
          channelId: destination.channelId,
          messageId: posted.lastTextMessageId ?? posted.messageId,
          ...(threadId ? { threadId } : {}),
        },
      ],
    };
  } catch (error) {
    console.warn(
      `[${input.logContext}] Configured Discord channel notification failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    // An inaccessible configured channel is not consent to open a DM.
    return { deliveredProviders: [], receipts: [] };
  }
}
