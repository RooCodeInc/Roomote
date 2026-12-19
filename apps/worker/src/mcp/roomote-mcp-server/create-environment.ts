import {
  ENVIRONMENT_DEFINITION_CREATE_IMPACT,
  ENVIRONMENT_DEFINITION_UPDATE_IMPACT,
  type EnvironmentDefinitionFormat as ParseFormat,
  buildEnvironmentDefinitionSummary,
  parseEnvironmentDefinition as parseFinalDefinition,
} from '@roomote/types';

import {
  createEnvironment,
  recordEnvironmentVerification,
  updateEnvironment,
} from './tasks-api-client.js';
import { catchError, errorResult, successResult } from './tool-result.js';
import type { RoomoteConfig, ToolResult } from './types.js';

export async function handlePreviewEnvironment(params: {
  definition: unknown;
  format?: ParseFormat;
  name?: string;
  description?: string;
  environmentId?: string;
}): Promise<ToolResult> {
  try {
    const finalConfig = parseFinalDefinition(params);
    const preview = buildEnvironmentDefinitionSummary(finalConfig);
    return successResult({
      ...preview,
      action: params.environmentId ? 'update' : 'create',
      impact: params.environmentId
        ? ENVIRONMENT_DEFINITION_UPDATE_IMPACT
        : ENVIRONMENT_DEFINITION_CREATE_IMPACT,
      confirmationRequired: true,
      message:
        'Tell the user what this environment change will do, including its maximum configured setup time and disruption impact, then ask whether to proceed. Only create or update after the user responds affirmatively.',
    });
  } catch (error) {
    return catchError(error);
  }
}

export async function handleCreateEnvironment(
  params: {
    definition: unknown;
    format?: ParseFormat;
    name?: string;
    description?: string;
  },
  config: RoomoteConfig,
): Promise<ToolResult> {
  try {
    const finalConfig = parseFinalDefinition(params);
    const result = await createEnvironment(config, { config: finalConfig });

    return successResult({
      environmentId: result.environmentId,
      name: result.name,
      message: `Environment "${result.name}" created successfully.`,
    });
  } catch (error) {
    return catchError(error);
  }
}

export async function handleUpdateEnvironment(
  params: {
    environmentId: string;
    definition: unknown;
    format?: ParseFormat;
    name?: string;
    description?: string;
  },
  config: RoomoteConfig,
): Promise<ToolResult> {
  try {
    const environmentId = params.environmentId.trim();
    if (!environmentId) {
      return errorResult('environmentId is required for update');
    }

    const finalConfig = parseFinalDefinition(params);
    const result = await updateEnvironment(config, {
      environmentId,
      config: finalConfig,
    });

    return successResult({
      environmentId: result.environmentId,
      name: result.name,
      message: `Environment "${result.name}" updated successfully.`,
    });
  } catch (error) {
    return catchError(error);
  }
}

export async function handleRecordVerification(
  params: {
    environmentId: string;
    success: boolean;
    error?: string;
  },
  config: RoomoteConfig,
): Promise<ToolResult> {
  try {
    const environmentId = params.environmentId.trim();
    if (!environmentId) {
      return errorResult('environmentId is required for record_verification');
    }

    const result = await recordEnvironmentVerification(config, {
      environmentId,
      success: params.success,
      error: params.error,
    });

    return successResult({
      environmentId: result.environmentId,
      isVerified: result.isVerified,
      message: result.isVerified
        ? 'Environment verification recorded as successful.'
        : 'Environment verification recorded as failed.',
    });
  } catch (error) {
    return catchError(error);
  }
}
