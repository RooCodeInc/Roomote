import { completePendingGitHubInstallation } from '@roomote/github';
import { sendProactiveNotificationWithReceipts } from '@roomote/sdk/server';
import { requestBrainBackfill } from '@roomote/sdk/server/request-instance-ping';
import { Env } from '@roomote/env';

import type { WebhookResponse } from '../../types';

import type { WebhookInstallationCreated } from './types';

function buildInstallationApprovedMessage(accountLogin: string): string {
  const setupUrl = new URL('/setup', Env.R_APP_URL).toString();

  return `Your GitHub installation request for ${accountLogin} was approved, and Roomote is now connected. Continue setup here: ${setupUrl}`;
}

export async function handleInstallationCreated(
  payload: WebhookInstallationCreated,
): Promise<WebhookResponse> {
  try {
    const result = await completePendingGitHubInstallation(
      payload.installation.id,
    );

    // The webhook is the universal completion point for new installations
    // (pending-approval and direct installs alike): repositories just became
    // reachable, so start Memory ingestion now rather than waiting out the
    // 15-minute schedules.
    void requestBrainBackfill('github-installation-created');

    if (result.success) {
      // The requester was waiting on a GitHub org owner's approval; let them
      // know on whichever chat integrations they have linked.
      await sendProactiveNotificationWithReceipts({
        href: new URL('/setup', Env.R_APP_URL).toString(),
        userId: result.requestedByUserId,
        text: buildInstallationApprovedMessage(
          result.githubInstallation.accountLogin,
        ),
        logContext: 'handleInstallationCreated',
      });
    }
  } catch (error) {
    console.error(
      `[handleInstallationCreated] Failed to complete pending GitHub installation: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return { status: 'ok' };
}
