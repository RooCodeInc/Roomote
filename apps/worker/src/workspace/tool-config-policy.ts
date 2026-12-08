import { delimiter } from 'node:path';

import {
  TaskPayloadKind,
  type TaskPayloadKind as TaskPayloadKindType,
  type TaskWorkspace,
} from '@roomote/types';

import type { WorkspaceConfig } from './types';

/** Guard task contexts that can prepare or later select a contributor branch. */
export function shouldIgnoreRepositoryToolConfig(
  taskRunType: TaskPayloadKindType,
  workspace: WorkspaceConfig | TaskWorkspace,
  hasOnDemandRepositoryScope = false,
): boolean {
  return (
    taskRunType === TaskPayloadKind.GithubPrReview ||
    taskRunType === TaskPayloadKind.GithubPrReviewSync ||
    taskRunType === TaskPayloadKind.GithubPrReviewFollowUp ||
    taskRunType === TaskPayloadKind.GithubPrConflictResolve ||
    taskRunType === TaskPayloadKind.SnapshotResume ||
    hasOnDemandRepositoryScope ||
    workspace.type === 'all_repositories' ||
    workspace.type === 'repository_set' ||
    (workspace.type === 'repository' &&
      Boolean(workspace.branch || workspace.sha)) ||
    (workspace.type === 'environment' &&
      (Boolean(workspace.sourceBranch || workspace.sourceSha) ||
        ('environmentConfig' in workspace &&
          workspace.environmentConfig.repositories.some((repo) =>
            Boolean(repo.branch),
          ))))
  );
}

/** Ignore checkout configs under the shared root. Admin pins live above it. */
export function ignoreRepositoryToolConfig(
  envVars: Record<string, string | undefined>,
  workspaceRoot: string,
): void {
  const ignoredPaths = envVars.MISE_IGNORED_CONFIG_PATHS;
  const paths = ignoredPaths?.split(delimiter) ?? [];
  if (!paths.includes(workspaceRoot)) {
    envVars.MISE_IGNORED_CONFIG_PATHS = [...paths, workspaceRoot].join(
      delimiter,
    );
  }

  envVars.MISE_AUTO_INSTALL = 'false';
}
