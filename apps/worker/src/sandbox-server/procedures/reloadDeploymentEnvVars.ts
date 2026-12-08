import { delimiter } from 'node:path';

import { TRPCError } from '@trpc/server';

import { sdk } from '@roomote/sdk/client';
import { resolveTaskWorkspace } from '@roomote/types';

import { resolveRuntimePathsForWorker } from '../../commands/setup/workspace/shared';
import { injectEnvVars } from '../../commands/utils/env-vars';
import type { WorkerEnv } from '../../env';
import { runUnlessCredentialWriteBarrier } from '../../lib';
import { ignoreRepositoryToolConfig } from '../../workspace/tool-config-policy';

import type { Harness } from '../lib/harness';
import { publicProcedure } from '../trpc';

function omitKeys(
  env: Record<string, string>,
  keys: readonly string[],
): Record<string, string> {
  const nextEnv = { ...env };

  for (const key of keys) {
    delete nextEnv[key];
  }

  return nextEnv;
}

/**
 * Fetch the deployment's current env vars and rewrite the sandbox env
 * (env.sh, runtime env, harness command env) from them. Shared by the live
 * reload mutation and the post-snapshot-failure credential restore. The
 * returned `envVars` carry raw values and must never be returned to RPC
 * callers.
 */
export async function applyDeploymentEnvVarsReload(input: {
  runId: number;
  workerEnv: WorkerEnv;
  harness: Harness;
}): Promise<{ names: string[]; envVars: Record<string, string> }> {
  const { runId, workerEnv, harness } = input;

  const [freshEnvVars, taskRun] = await Promise.all([
    sdk.taskRuns.getResolvedRuntimeEnvVars({ runId }),
    sdk.taskRuns.findFirstById(runId),
  ]);

  if (!taskRun) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Task run not found',
    });
  }

  const currentRuntimeEnv = workerEnv.getRuntimeEnv();
  // Deployment env never carries Session-egress settings; re-apply the
  // launcher-delivered client configuration so a reload cannot drop it.
  const nextRuntimeEnv: Record<string, string> = {
    ...freshEnvVars,
    ...workerEnv.buildCredentialEgressClientEnv(),
    MISE_AUTO_INSTALL: 'false',
  };
  const workspace = resolveTaskWorkspace(taskRun.payload);
  const isEnvironmentWorkspace = workspace.type === 'environment';
  const workspaceRoot = resolveRuntimePathsForWorker().workspaceReposDir;
  const existingIgnoredPaths =
    workerEnv.buildUserFacingEnv().MISE_IGNORED_CONFIG_PATHS;
  // Carry forward only checkout guards. Other ignored paths come from the
  // deployment and follow its fresh value, so removing one takes effect.
  for (const path of existingIgnoredPaths?.split(delimiter) ?? []) {
    if (path.startsWith(`${workspaceRoot}/`)) {
      ignoreRepositoryToolConfig(nextRuntimeEnv, path);
    }
  }
  const toolConfigGuardEnv = {
    ...(nextRuntimeEnv.MISE_IGNORED_CONFIG_PATHS
      ? { MISE_IGNORED_CONFIG_PATHS: nextRuntimeEnv.MISE_IGNORED_CONFIG_PATHS }
      : {}),
    MISE_AUTO_INSTALL: 'false',
  };

  await injectEnvVars(nextRuntimeEnv, taskRun, {
    previewProxyBaseUrl: workerEnv.previewProxyBaseUrl,
    previewProxySubdomainSuffix: workerEnv.previewProxySubdomainSuffix,
    syncSourceControlTokenFiles: false,
    omitInheritedModelRuntimeEnvFromShell: isEnvironmentWorkspace,
    explicitShellEnvVars: isEnvironmentWorkspace
      ? { ...workerEnv.getUserEnv(), ...toolConfigGuardEnv }
      : undefined,
  });

  workerEnv.setRuntimeEnv(nextRuntimeEnv);
  workerEnv.addUserEnv(toolConfigGuardEnv);

  const currentCommandEnv = harness.getCommandEnv?.() ?? {};
  const baseCommandEnv = omitKeys(
    currentCommandEnv,
    Object.keys(currentRuntimeEnv),
  );

  harness.setCommandEnv?.({
    ...baseCommandEnv,
    ...nextRuntimeEnv,
  });

  return {
    names: Object.keys(freshEnvVars).sort((left, right) =>
      left.localeCompare(right),
    ),
    envVars: freshEnvVars,
  };
}

export const reloadDeploymentEnvVars = publicProcedure.mutation(
  async ({ ctx }) => {
    if (!ctx.runId) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Task run context is required',
      });
    }

    if (!ctx.workerEnv) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Worker environment is not available for live reload',
      });
    }

    const { runId, workerEnv, harness } = ctx;

    // Wrapped in the credential write barrier: the reload rewrites env.sh,
    // which must not happen between the pre-snapshot scrub and the provider
    // filesystem snapshot.
    const reloadResult = await runUnlessCredentialWriteBarrier(() =>
      applyDeploymentEnvVarsReload({ runId, workerEnv, harness }),
    );

    if (!reloadResult) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message:
          'Environment reload is unavailable while the sandbox prepares for a snapshot',
      });
    }

    // Only the names leave the sandbox; the raw values stay in-process.
    return { success: true as const, names: reloadResult.names };
  },
);
