import { Env } from '@roomote/env';
import { getRedis } from '@roomote/redis';
import { PRODUCT_NAME } from '@roomote/types';

import { apiLogger } from '../logging.js';
import { appendAccountLinkHelpText } from './account-link-help.js';

type SourceControlCommentProvider =
  | 'github'
  | 'gitlab'
  | 'gitea'
  | 'bitbucket'
  | 'ado';

const sourceControlCommentProviderCopy = {
  github: {
    accountLabel: 'GitHub',
    commentSurface: 'issue and PR comments',
    settingsQuery: 'github',
  },
  gitlab: {
    accountLabel: 'GitLab',
    commentSurface: 'issue and merge request comments',
    settingsQuery: 'gitlab',
  },
  gitea: {
    accountLabel: 'Gitea',
    // Gitea routes both plain-issue and PR @mentions through the same link
    // gate; keep wording provider-level so neither surface misleads.
    commentSurface: 'issue and pull request comments',
    settingsQuery: 'gitea',
  },
  bitbucket: {
    accountLabel: 'Bitbucket',
    commentSurface: 'pull request comments',
    settingsQuery: 'bitbucket',
  },
  ado: {
    accountLabel: 'Azure DevOps',
    commentSurface: 'work item and pull request comments',
    settingsQuery: 'ado',
  },
} satisfies Record<
  SourceControlCommentProvider,
  {
    accountLabel: string;
    commentSurface: string;
    settingsQuery: string;
  }
>;

// Public repositories let anyone mention the app. Answer an unlinked commenter
// once per window so repeated mentions (including probes from accounts that
// will never link) do not produce a public bot reply every time.
const ACCOUNT_LINK_REPLY_PREFIX = 'source-control:account-link-reply:';
const ACCOUNT_LINK_REPLY_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * Claims the one account-link reply allowed per unlinked commenter, provider,
 * and window. Returns false when that commenter was already told recently.
 * Fails open (allows the reply) when the sender is unknown or Redis is down.
 */
export async function claimSourceControlAccountLinkReply(
  provider: SourceControlCommentProvider,
  senderKey: string | number | null | undefined,
): Promise<boolean> {
  const normalizedSenderKey =
    senderKey === null || senderKey === undefined
      ? ''
      : String(senderKey).trim().toLowerCase();

  if (!normalizedSenderKey) {
    return true;
  }

  try {
    const result = await getRedis().set(
      `${ACCOUNT_LINK_REPLY_PREFIX}${provider}:${normalizedSenderKey}`,
      '1',
      'EX',
      ACCOUNT_LINK_REPLY_TTL_SECONDS,
      'NX',
    );
    return result === 'OK';
  } catch (error) {
    apiLogger.warn(
      `[${provider}] Account-link reply dedupe check failed; replying: ${error instanceof Error ? error.message : String(error)}`,
    );
    return true;
  }
}

function getLinkedAccountsSettingsUrl(
  provider: SourceControlCommentProvider,
): string | null {
  try {
    return new URL(
      `/settings?service=${sourceControlCommentProviderCopy[provider].settingsQuery}`,
      Env.R_APP_URL,
    ).toString();
  } catch {
    return null;
  }
}

export async function buildSourceControlAccountLinkRequiredMessage(
  provider: SourceControlCommentProvider,
): Promise<string> {
  const copy = sourceControlCommentProviderCopy[provider];

  const settingsUrl = getLinkedAccountsSettingsUrl(provider);
  const settingsText = settingsUrl
    ? `[Settings -> Linked Accounts](${settingsUrl})`
    : 'Settings -> Linked Accounts';
  const linkInstruction = `Link it from ${settingsText} and then mention me again.`;

  if (
    provider === 'gitlab' ||
    provider === 'gitea' ||
    provider === 'bitbucket' ||
    provider === 'ado'
  ) {
    return appendAccountLinkHelpText(
      `I saw the mention, but I need your ${copy.accountLabel} account linked to ${PRODUCT_NAME} before ${copy.commentSurface} can start work here. ${linkInstruction} If ${copy.accountLabel} is missing from Linked Accounts, ask an admin to add the ${copy.accountLabel} OAuth client credentials in Settings -> Environments -> Source Control first.`,
    );
  }

  return appendAccountLinkHelpText(
    `I saw the mention, but I need your ${copy.accountLabel} account linked to ${PRODUCT_NAME} before ${copy.commentSurface} can start work here. ${linkInstruction}`,
  );
}
