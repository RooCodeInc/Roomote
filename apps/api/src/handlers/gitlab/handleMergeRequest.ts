import pMap from 'p-map';

import {
  buildFastAgentSessionAttachment,
  type TaskPayload,
  DEFAULT_PR_REVIEW_SETTINGS,
  type PrReviewSettings,
  TaskPayloadKind,
} from '@roomote/types';
import {
  db,
  repositories,
  and,
  eq,
  findActiveGitHubPrReviewTask,
} from '@roomote/db/server';
import {
  enqueueTask,
  getPrOriginFastAgentParent,
} from '@roomote/cloud-agents/server';
import {
  recordPrStatusChangeInTaskHistory,
  updateTaskPrStatus,
} from '@roomote/sdk/server';

import type { WebhookResponse } from '../../types';
import { scheduleNotifyPullRequestTerminalStatus } from '../github/notifyPullRequestTerminalStatus';
import {
  scheduleSourceControlPullRequestFactSync,
  toValidDate,
} from '../pull-request-fact-sync';
import { pickHostScopedRepository, toHostFromUrl } from '../utils';
import { getGitLabAutomationTargets } from './getGitLabAutomationTargets';
import type { GitLabMergeRequestWebhook } from './types';

function getMergeRequestHeadSha(payload: GitLabMergeRequestWebhook): string {
  return payload.object_attributes.last_commit?.id ?? '';
}

// A draft -> ready update without new commits. GitLab sends it as an
// `update` with `changes.draft` and no `oldrev`.
function isDraftToReady(payload: GitLabMergeRequestWebhook): boolean {
  const draftChange = payload.changes?.draft as
    | { previous?: unknown; current?: unknown }
    | undefined;
  return (
    payload.object_attributes.action === 'update' &&
    !payload.object_attributes.oldrev &&
    draftChange?.previous === true &&
    draftChange?.current === false
  );
}

function getReviewTaskType(
  payload: GitLabMergeRequestWebhook,
):
  | typeof TaskPayloadKind.GithubPrReview
  | typeof TaskPayloadKind.GithubPrReviewSync
  | null {
  const action = payload.object_attributes.action;

  if (action === 'open' || action === 'reopen') {
    return TaskPayloadKind.GithubPrReview;
  }

  // Full review on draft -> ready, like GitHub `ready_for_review`.
  if (isDraftToReady(payload)) {
    return TaskPayloadKind.GithubPrReview;
  }

  if (action === 'update' && payload.object_attributes.oldrev) {
    return TaskPayloadKind.GithubPrReviewSync;
  }

  return null;
}

/**
 * Notifies Slack, Teams, Telegram, Discord, and Linear threads/sessions linked to the
 * MR after it becomes terminal (merged or closed). GitLab has no installation
 * gate, so verify the repository is an active synced GitLab row before
 * notifying (fire-and-forget, mirroring the GitHub status handler).
 */
async function notifyTerminalMergeRequestThreads(
  payload: GitLabMergeRequestWebhook,
  repoFullName: string,
  status: 'merged' | 'closed',
): Promise<void> {
  const webhookHost = toHostFromUrl(payload.object_attributes.url);
  const repositoryRows = await db.query.repositories.findMany({
    where: and(
      eq(repositories.sourceControlProvider, 'gitlab'),
      eq(repositories.fullName, repoFullName),
      eq(repositories.isActive, true),
    ),
    columns: { id: true, host: true },
  });
  const repositoryRow = pickHostScopedRepository(repositoryRows, webhookHost);

  if (!repositoryRow) {
    return;
  }

  scheduleNotifyPullRequestTerminalStatus(
    {
      sourceControlProvider: 'gitlab',
      repository: repoFullName,
      repositoryId: repositoryRow.id,
      host: repositoryRow.host ?? webhookHost,
      prNumber: payload.object_attributes.iid,
      prTitle: payload.object_attributes.title,
      prUrl: payload.object_attributes.url,
      status,
      actorLogin:
        payload.user?.username ?? payload.user?.name ?? 'someone on GitLab',
    },
    `MR !${payload.object_attributes.iid}`,
  );
}

export async function handleGitLabMergeRequest(
  payload: GitLabMergeRequestWebhook,
): Promise<WebhookResponse> {
  const { object_attributes: mergeRequest } = payload;
  const repoFullName = payload.project.path_with_namespace;

  if (!repoFullName) {
    return { status: 'error', message: 'missing_project_path_with_namespace' };
  }

  if (mergeRequest.action === 'close' || mergeRequest.action === 'merge') {
    const status =
      mergeRequest.action === 'merge'
        ? ('merged' as const)
        : ('closed' as const);

    await updateTaskPrStatus('gitlab', repoFullName, mergeRequest.iid, status, {
      host: toHostFromUrl(mergeRequest.url),
      ...(status === 'merged'
        ? { mergedAt: toValidDate(mergeRequest.updated_at) }
        : {}),
    });

    scheduleSourceControlPullRequestFactSync({
      provider: 'gitlab',
      repositoryFullName: repoFullName,
      pullRequest: {
        number: mergeRequest.iid,
        externalId: mergeRequest.id ?? null,
        title: mergeRequest.title,
        body: mergeRequest.description ?? null,
        url: mergeRequest.url,
        // The merge-request webhook carries the acting user, not the MR
        // author; the scheduled sync backfills authorLogin.
        authorLogin: null,
        state: status,
        createdAt: mergeRequest.created_at ?? null,
        updatedAt: mergeRequest.updated_at ?? null,
      },
    });

    await Promise.resolve(
      recordPrStatusChangeInTaskHistory({
        sourceControlProvider: 'gitlab',
        repository: repoFullName,
        prNumber: mergeRequest.iid,
        prTitle: mergeRequest.title,
        prUrl: mergeRequest.url,
        targetBranch: mergeRequest.target_branch,
        status,
        actorLogin:
          payload.user?.username ?? payload.user?.name ?? 'someone on GitLab',
      }),
    ).catch((error) => {
      console.warn(
        `[handleGitLabMergeRequest] Failed to record PR status in task history for ${repoFullName}!${mergeRequest.iid}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });

    if (mergeRequest.action === 'merge' || mergeRequest.action === 'close') {
      await notifyTerminalMergeRequestThreads(payload, repoFullName, status);
    }

    return { status: 'ok' };
  }

  if (mergeRequest.action === 'open' || mergeRequest.action === 'reopen') {
    await updateTaskPrStatus(
      'gitlab',
      repoFullName,
      mergeRequest.iid,
      mergeRequest.draft ? 'draft' : 'open',
      { host: toHostFromUrl(mergeRequest.url) },
    );
  }

  const taskType = getReviewTaskType(payload);

  if (!taskType) {
    return {
      status: 'ok',
      message: `unsupported_merge_request_action:${mergeRequest.action}`,
    };
  }

  const result = await getGitLabAutomationTargets({
    workflow: 'pr_review',
    payload,
    // The MR web URL carries the instance host, matching repositories.host.
    webhookHost: toHostFromUrl(mergeRequest.url),
  });

  if (result.status === 'error') {
    return result;
  }

  const targets = result.targets.filter((target) => {
    const settings = target.settings as PrReviewSettings | null;
    const reviewOnCommit =
      settings?.reviewOnCommit ?? DEFAULT_PR_REVIEW_SETTINGS.reviewOnCommit;
    const reviewDraftPrs =
      settings?.reviewDraftPrs ?? DEFAULT_PR_REVIEW_SETTINGS.reviewDraftPrs;

    if (!reviewOnCommit) {
      return false;
    }

    // As on GitHub, drafts that were already reviewed are not reviewed
    // again on draft -> ready.
    if (isDraftToReady(payload)) {
      return !reviewDraftPrs;
    }

    return !mergeRequest.draft || reviewDraftPrs;
  });

  if (targets.length === 0) {
    return { status: 'ok', message: 'No GitLab MR reviewer targets found.' };
  }

  const headSha = getMergeRequestHeadSha(payload);

  if (taskType === TaskPayloadKind.GithubPrReviewSync && headSha) {
    const activeReview = await findActiveGitHubPrReviewTask({
      repoFullName,
      prNumber: mergeRequest.iid,
      headSha,
      sourceControlProvider: 'gitlab',
    });

    if (activeReview?.taskId) {
      console.log(
        `[handleGitLabMergeRequest] ${repoFullName}!${mergeRequest.iid} -> skip_already_reviewed_head (task: ${activeReview.taskId})`,
      );

      return {
        status: 'ok',
        message: 'GitLab MR head SHA already has an active review job.',
      };
    }
  }

  const mrAuthorId =
    payload.user?.id != null ? String(payload.user.id) : payload.user?.username;
  const mrAuthorName = payload.user?.name ?? payload.user?.username;

  const enqueued = await pMap(targets, async (target) => {
    // A PR opened by a session-delegated task pulls its review into that
    // same session, so the review shows up as a task there instead of
    // spawning an unrelated one.
    const reviewBranch = mergeRequest.source_branch;
    const originParent = reviewBranch
      ? await getPrOriginFastAgentParent({
          repository: repoFullName,
          prNumber: mergeRequest.iid,
          branchName: reviewBranch,
          sourceControlProvider: 'gitlab',
          repositoryId: target.repo.id,
          // Legacy repository rows may lack a host; fall back to the
          // webhook's own host so a same-named repository on another
          // instance can never supply this review's session.
          host: target.repo.host ?? toHostFromUrl(mergeRequest.url),
        }).catch(() => null)
      : null;
    return enqueueTask(
      {
        task: {
          type: taskType,
          payload: {
            repo: repoFullName,
            sourceControlProvider: 'gitlab',
            // Pin repository resolution to the webhook repository's host so
            // same-name repositories on other hosts cannot be picked up.
            // Legacy rows without a recorded host omit the field.
            ...(target.repo.host
              ? { sourceControlHost: target.repo.host }
              : {}),
            ...(originParent
              ? buildFastAgentSessionAttachment(originParent)
              : {}),
            prNumber: mergeRequest.iid,
            prTitle: mergeRequest.title,
            prUrl: mergeRequest.url,
            headSha,
            branchName: mergeRequest.source_branch,
            ...(mergeRequest.source_branch
              ? { branch: mergeRequest.source_branch }
              : {}),
            ...(headSha ? { sha: headSha } : {}),
            targetBranch: mergeRequest.target_branch,
          } satisfies TaskPayload<typeof taskType>,
        },
        initiator: {
          kind: 'automation',
          key: 'review_code',
          ...(mrAuthorId
            ? {
                actor: {
                  externalId: mrAuthorId,
                  displayName: mrAuthorName,
                },
              }
            : {}),
        },
        workflow: 'pr_review',
        surface: 'gitlab',
        trigger: 'webhook',
        prLinkage: {
          provider: 'gitlab',
          ...(target.repo.host ? { host: target.repo.host } : {}),
          repositoryId: target.repo.id,
          repository: repoFullName,
          prNumber: mergeRequest.iid,
          prUrl: mergeRequest.url,
          prTitle: mergeRequest.title,
          prSha: headSha || null,
          prBaseRef: mergeRequest.target_branch ?? null,
        },
      },
      {
        launchClass: 'automation',
      },
    );
  });

  return {
    status: 'ok',
    metadata: {
      ids: enqueued.flatMap((item) => (item ? [item.id] : [])),
    },
  };
}
