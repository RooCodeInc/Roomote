import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

import { resolveOnDemandRepositoryPath } from '../workspace/on-demand-repositories';

/** Run-local policy state, independent of deployment/user environment values. */
export class ToolConfigGuard {
  private readonly checkoutPaths = new Set<string>();

  addRepositories(
    workspaceRoot: string,
    repositories: readonly string[],
  ): void {
    for (const repository of repositories) {
      const path = resolveOnDemandRepositoryPath(workspaceRoot, repository);
      if (!path)
        throw new Error('Invalid repository path for tool config guard');
      this.checkoutPaths.add(path);
      // Snapshot resume can reuse the legacy single-segment checkout layout.
      const legacyPath = resolveOnDemandRepositoryPath(
        workspaceRoot,
        repository.split('/').pop() ?? repository,
      );
      if (
        legacyPath &&
        legacyPath !== path &&
        !existsSync(path) &&
        existsSync(join(legacyPath, '.git'))
      ) {
        this.checkoutPaths.add(legacyPath);
      }
    }
  }

  /** Project after ordinary env precedence is resolved; never infer policy from it. */
  project(
    env: Record<string, string | undefined>,
  ): Record<string, string> & { MISE_AUTO_INSTALL: string } {
    const paths = new Set([
      ...(env.MISE_IGNORED_CONFIG_PATHS?.split(delimiter).filter(Boolean) ??
        []),
      ...this.checkoutPaths,
    ]);
    const result: Record<string, string> & { MISE_AUTO_INSTALL: string } = {
      ...Object.fromEntries(
        Object.entries(env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
      MISE_AUTO_INSTALL: 'false',
    };
    if (paths.size)
      result.MISE_IGNORED_CONFIG_PATHS = [...paths].join(delimiter);
    else delete result.MISE_IGNORED_CONFIG_PATHS;
    return result;
  }

  shellEnv(env: Record<string, string | undefined>): {
    MISE_AUTO_INSTALL: string;
    MISE_IGNORED_CONFIG_PATHS?: string;
  } {
    const projected = this.project(env);
    return {
      MISE_AUTO_INSTALL: projected.MISE_AUTO_INSTALL,
      ...(projected.MISE_IGNORED_CONFIG_PATHS
        ? { MISE_IGNORED_CONFIG_PATHS: projected.MISE_IGNORED_CONFIG_PATHS }
        : {}),
    };
  }
}
