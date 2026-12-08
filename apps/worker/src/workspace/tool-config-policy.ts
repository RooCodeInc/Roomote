import { readdir } from 'node:fs/promises';
import { delimiter } from 'node:path';

import { sdk } from '@roomote/sdk/client';
import {
  TaskPayloadKind,
  type SourceControlProvider,
  type TaskPayloadKind as TaskPayloadKindType,
} from '@roomote/types';

import { resolveOnDemandRepositoryPath } from './on-demand-repositories';
import type { WorkspaceConfig } from './types';

const PR_TASK_TYPES = new Set<TaskPayloadKindType>([
  TaskPayloadKind.GithubPrReview,
  TaskPayloadKind.GithubPrReviewSync,
  TaskPayloadKind.GithubPrReviewFollowUp,
  TaskPayloadKind.GithubPrConflictResolve,
]);

export function isNonDefaultBranch(
  branch: string | undefined,
  defaultBranch: string | null | undefined,
): boolean {
  return Boolean(branch && (!defaultBranch || branch !== defaultBranch));
}

async function sourceRunContext(
  taskRunType: TaskPayloadKindType,
  payload: Record<string, unknown> | undefined,
  runId: number | undefined,
): Promise<{
  taskRunType: TaskPayloadKindType;
  payload: Record<string, unknown> | undefined;
  guardedRepositoryNames: string[];
  sourceUnavailable: boolean;
}> {
  if (taskRunType === TaskPayloadKind.SnapshotResume) {
    try {
      if (runId === undefined) throw new Error('Run ID is unavailable');
      const source = await sdk.taskRuns.findToolConfigSourceRun({ runId });
      return {
        taskRunType: source.taskRunType,
        payload: source.payload as Record<string, unknown>,
        guardedRepositoryNames: source.guardedRepositoryNames,
        sourceUnavailable: false,
      };
    } catch {
      console.warn(
        'Snapshot source is unavailable; guarding all workspace checkouts',
      );
      return {
        taskRunType,
        payload,
        guardedRepositoryNames: [],
        sourceUnavailable: true,
      };
    }
  }
  return {
    taskRunType,
    payload,
    guardedRepositoryNames: [],
    sourceUnavailable: false,
  };
}

function workspaceRepositories(workspace: WorkspaceConfig): string[] {
  switch (workspace.type) {
    case 'repository':
      return [workspace.repository];
    case 'repository_set':
      return workspace.repositories;
    case 'environment':
      return workspace.environmentConfig.repositories.map(
        (repo) => repo.repository,
      );
    default:
      return [];
  }
}

/** Include on-demand checkouts retained in a snapshot when its run history is gone. */
async function discoverExistingCheckouts(
  workspaceRoot: string,
): Promise<string[]> {
  const names: string[] = [];
  async function visit(relativePath: string, depth: number): Promise<void> {
    if (depth > 4) return;
    let entries;
    try {
      entries = await readdir(
        relativePath ? `${workspaceRoot}/${relativePath}` : workspaceRoot,
        { withFileTypes: true },
      );
    } catch {
      return;
    }
    if (relativePath && entries.some((entry) => entry.name === '.git')) {
      names.push(relativePath);
      return;
    }
    await Promise.all(
      entries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map((entry) =>
          visit(
            relativePath ? `${relativePath}/${entry.name}` : entry.name,
            depth + 1,
          ),
        ),
    );
  }
  await visit('', 0);
  return names;
}

/** Resolve only checkouts whose selected content may be contributor-controlled. */
export async function resolveGuardedRepositoryNames({
  runId,
  taskRunType,
  workspace,
  taskRunPayload,
  repositoryProviders,
  workspaceRoot,
}: {
  runId?: number;
  taskRunType: TaskPayloadKindType;
  workspace: WorkspaceConfig;
  taskRunPayload?: Record<string, unknown>;
  repositoryProviders?: Record<string, SourceControlProvider>;
  workspaceRoot: string;
}): Promise<string[]> {
  const source = await sourceRunContext(taskRunType, taskRunPayload, runId);
  const names = new Set<string>(source.guardedRepositoryNames);
  const repositories = workspaceRepositories(workspace);
  if (source.sourceUnavailable) {
    for (const name of [
      ...repositories,
      ...Object.keys(repositoryProviders ?? {}),
      ...(await discoverExistingCheckouts(workspaceRoot)),
    ]) {
      if (resolveOnDemandRepositoryPath(workspaceRoot, name)) names.add(name);
    }
    return [...names];
  }
  const sourceRepo =
    typeof source.payload?.repo === 'string' ? source.payload.repo : undefined;

  if (PR_TASK_TYPES.has(source.taskRunType)) {
    for (const repository of sourceRepo && repositories.includes(sourceRepo)
      ? [sourceRepo]
      : repositories) {
      names.add(repository);
    }
  }

  if (workspace.type === 'repository') {
    const sha = workspace.sha ?? source.payload?.sha;
    if (sha) names.add(workspace.repository);
    const branch =
      workspace.branch ??
      (typeof source.payload?.branch === 'string'
        ? source.payload.branch
        : undefined);
    if (branch && !names.has(workspace.repository)) {
      const repository = await sdk.repositories.findRepository({
        fullName: workspace.repository,
        sourceControlProvider: repositoryProviders?.[workspace.repository],
      });
      if (isNonDefaultBranch(branch, repository?.defaultBranch)) {
        names.add(workspace.repository);
      }
    }
  }

  if (workspace.type === 'environment') {
    for (const repo of workspace.environmentConfig.repositories) {
      const isSource = repo.repository === (workspace.sourceRepo ?? sourceRepo);
      const sha = isSource
        ? (workspace.sourceSha ?? source.payload?.sha)
        : undefined;
      if (sha) names.add(repo.repository);
      // A branch configured by an administrator in the environment is trusted.
      // Only a task-selected override can introduce contributor-controlled code.
      const branch = isSource
        ? workspace.sourceBranch ||
          (typeof source.payload?.branch === 'string'
            ? source.payload.branch
            : undefined)
        : undefined;
      if (branch && !names.has(repo.repository)) {
        const repository = await sdk.repositories.findRepository({
          fullName: repo.repository,
          sourceControlProvider: repositoryProviders?.[repo.repository],
        });
        if (isNonDefaultBranch(branch, repository?.defaultBranch)) {
          names.add(repo.repository);
        }
      }
    }
  }

  for (const name of names) {
    if (!resolveOnDemandRepositoryPath(workspaceRoot, name)) {
      throw new Error('Invalid repository path for tool config guard');
    }
  }
  return [...names];
}

/** Keep mise shims from loading or installing tools selected by a checkout. */
export function ignoreRepositoryToolConfig(
  envVars: Record<string, string | undefined>,
  repositoryPath: string,
): void {
  const paths = envVars.MISE_IGNORED_CONFIG_PATHS?.split(delimiter) ?? [];
  if (!paths.includes(repositoryPath)) {
    envVars.MISE_IGNORED_CONFIG_PATHS = [...paths, repositoryPath].join(
      delimiter,
    );
  }
  envVars.MISE_AUTO_INSTALL = 'false';
}
