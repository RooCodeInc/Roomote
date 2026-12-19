import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  ENVIRONMENT_DEFINITION_CREATE_IMPACT,
  ENVIRONMENT_DEFINITION_UPDATE_IMPACT,
  ENVIRONMENT_STORED_VALUE_PLACEHOLDER,
  type EnvironmentConfig,
  PRODUCT_NAME,
  buildEnvironmentDefinitionSummary,
  configToYaml,
  getEnvironmentStoredValuePlaceholderErrors,
  parseEnvironmentDefinition,
} from '@roomote/types';

import { environmentsRouter } from '../environments';
import {
  invokeInProcessApi,
  toolError,
  toolResultFromApi,
} from './in-process-api';
import type { McpAuth } from './middleware';
import { toMcpToolResult } from './proxy-utils';

export const MANAGE_ENVIRONMENTS_TOOL_NAME = 'manage_environments';

const ENVIRONMENT_DEFINITION_DOCS_URL =
  'https://docs.roomote.dev/environments/definition';

/**
 * Upper bound on a submitted definition. Definitions are parsed inside the API
 * process for any signed-in caller, before the admin check in the handler, so
 * the size is capped where the input is first accepted. Real definitions are
 * a few kilobytes.
 */
const MAX_ENVIRONMENT_DEFINITION_LENGTH = 200_000;

const STORED_VALUES_NOTE = `Values shown as ${ENVIRONMENT_STORED_VALUE_PLACEHOLDER} are stored values that are not returned. Leave one unchanged in an update to keep the stored value, or replace it with a new value to change it. The placeholder is only valid where it already appears.`;

const MANAGE_ENVIRONMENTS_ACTIONS = [
  'list',
  'get',
  'preview',
  'create',
  'update',
] as const;

type ManageEnvironmentsInput = {
  action: (typeof MANAGE_ENVIRONMENTS_ACTIONS)[number];
  environmentId?: string;
  definition?: string;
};

const manageEnvironmentsInputSchema = z
  .object({
    action: z
      .enum(MANAGE_ENVIRONMENTS_ACTIONS)
      .describe(
        'list: environments with their ids. get: one environment as YAML, with stored values hidden. preview: validate a definition and summarize it without saving. create/update: save a definition.',
      ),
    environmentId: z
      .string()
      .optional()
      .describe('Existing environment id. Required for get and update.'),
    definition: z
      .string()
      .max(MAX_ENVIRONMENT_DEFINITION_LENGTH)
      .optional()
      .describe(
        `Environment definition YAML (JSON also accepted). Required for preview, create, and update. Schema: ${ENVIRONMENT_DEFINITION_DOCS_URL}`,
      ),
  })
  .strict();

function invokeEnvironmentsApi(
  auth: McpAuth,
  path: string,
  init?: RequestInit,
) {
  return invokeInProcessApi({
    auth,
    mount: (app) => app.route('/environments', environmentsRouter),
    path: `/environments${path}`,
    init,
  });
}

function parseDefinition(
  definition: string | undefined,
  action: string,
):
  | { ok: true; config: EnvironmentConfig }
  | { ok: false; result: ReturnType<typeof toolError> } {
  if (!definition?.trim()) {
    return {
      ok: false,
      result: toolError({ error: `definition is required for ${action}` }),
    };
  }
  try {
    return {
      ok: true,
      config: parseEnvironmentDefinition({ definition }),
    };
  } catch (error) {
    return {
      ok: false,
      result: toolError({
        error: error instanceof Error ? error.message : String(error),
        docs: ENVIRONMENT_DEFINITION_DOCS_URL,
      }),
    };
  }
}

async function handleManageEnvironments(
  auth: McpAuth,
  params: ManageEnvironmentsInput,
) {
  const environmentId = params.environmentId?.trim();

  switch (params.action) {
    case 'list':
      return toolResultFromApi(await invokeEnvironmentsApi(auth, ''));

    case 'get': {
      if (!environmentId) {
        return toolError({ error: 'environmentId is required for get' });
      }
      const result = await invokeEnvironmentsApi(
        auth,
        `/${encodeURIComponent(environmentId)}`,
      );
      if (!result.ok) return toolResultFromApi(result);
      const environment = result.payload.environment as {
        id: string;
        name: string;
        isVerified: boolean;
        verificationError: string | null;
        config: EnvironmentConfig;
      };
      // The environments API has already replaced every stored value with
      // the placeholder; nothing here sees the stored values.
      const definition = configToYaml(environment.config);
      return toMcpToolResult({
        environmentId: environment.id,
        name: environment.name,
        isVerified: environment.isVerified,
        verificationError: environment.verificationError,
        definition,
        ...(definition.includes(ENVIRONMENT_STORED_VALUE_PLACEHOLDER)
          ? { storedValues: STORED_VALUES_NOTE }
          : {}),
        docs: ENVIRONMENT_DEFINITION_DOCS_URL,
      });
    }

    case 'preview': {
      const parsed = parseDefinition(params.definition, 'preview');
      if (!parsed.ok) return parsed.result;
      // Placement only: whether each kept value exists is checked on save,
      // against the stored definition.
      const placeholderErrors = getEnvironmentStoredValuePlaceholderErrors(
        parsed.config,
        { allowKeptValues: Boolean(environmentId) },
      );
      if (placeholderErrors.length > 0) {
        return toolError({
          error: `Invalid environment configuration: ${placeholderErrors.join(' ')}`,
          docs: ENVIRONMENT_DEFINITION_DOCS_URL,
        });
      }
      return toMcpToolResult({
        ...buildEnvironmentDefinitionSummary(parsed.config),
        action: environmentId ? 'update' : 'create',
        impact: environmentId
          ? ENVIRONMENT_DEFINITION_UPDATE_IMPACT
          : ENVIRONMENT_DEFINITION_CREATE_IMPACT,
        message:
          'The definition is valid. Tell the user what this change will do, then ask whether to save it. Only create or update after they agree.',
      });
    }

    case 'create':
    case 'update': {
      if (params.action === 'update' && !environmentId) {
        return toolError({ error: 'environmentId is required for update' });
      }
      const parsed = parseDefinition(params.definition, params.action);
      if (!parsed.ok) return parsed.result;
      const result = await invokeEnvironmentsApi(
        auth,
        params.action === 'update'
          ? `/${encodeURIComponent(environmentId!)}`
          : '',
        {
          method: params.action === 'update' ? 'PATCH' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ config: parsed.config }),
        },
      );
      if (!result.ok) return toolResultFromApi(result);
      return toMcpToolResult({
        ...result.payload,
        message: `Environment saved. New tasks use this definition. It starts unverified; run verification from the environment's page in ${PRODUCT_NAME} Settings, or launch a task in it to confirm setup works.`,
      });
    }
  }
}

export function registerRoomoteEnvironmentsTool(
  server: McpServer,
  auth: McpAuth,
): void {
  server.registerTool(
    MANAGE_ENVIRONMENTS_TOOL_NAME,
    {
      title: 'Manage Environments',
      description: `List, read, validate, create, or update ${PRODUCT_NAME} environments using the environment definition YAML (${ENVIRONMENT_DEFINITION_DOCS_URL}). To edit, call get, change the returned YAML, then preview it. get never returns stored values such as environment variables or MCP server headers: each appears as ${ENVIRONMENT_STORED_VALUE_PLACEHOLDER}, and leaving it unchanged in an update keeps the stored value. Before create or update, tell the user what will change and only save after they agree. Reading and saving definitions require a ${PRODUCT_NAME} admin.`,
      inputSchema: manageEnvironmentsInputSchema,
      annotations: {
        readOnlyHint: false,
        // update replaces the whole definition and resets verification.
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (params: ManageEnvironmentsInput) => handleManageEnvironments(auth, params),
  );
}
