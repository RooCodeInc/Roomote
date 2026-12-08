import { delimiter } from 'node:path';

import {
  TaskPayloadKind,
  type TaskPayloadKind as TaskPayloadKindType,
  type TaskWorkspace,
} from '@roomote/types';

import type { WorkspaceConfig } from './types';

/** PR heads and commit-pinned checkouts can contain files from an unreviewed contributor. */
export function shouldIgnoreRepositoryToolConfig(
  taskRunType: TaskPayloadKindType,
  workspace: WorkspaceConfig | TaskWorkspace,
): boolean {
  return (
    taskRunType === TaskPayloadKind.GithubPrReview ||
    taskRunType === TaskPayloadKind.GithubPrReviewSync ||
    taskRunType === TaskPayloadKind.GithubPrReviewFollowUp ||
    taskRunType === TaskPayloadKind.GithubPrConflictResolve ||
    (workspace.type === 'repository' && Boolean(workspace.sha)) ||
    (workspace.type === 'environment' && Boolean(workspace.sourceSha))
  );
}

/** Keep mise shims from loading or installing tools selected by a checkout. */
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
  envVars.MISE_SAFE = '1';
}
