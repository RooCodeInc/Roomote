import type { Context } from 'hono';

import { and, db, environments, eq } from '@roomote/db/server';
import {
  environmentConfigSchema,
  redactEnvironmentStoredValues,
} from '@roomote/types';

import type { Variables } from '../../types';
import type { McpAuth } from '../mcp/middleware';
import { logHandlerError } from '../utils';
import {
  ENVIRONMENT_ADMIN_REQUIRED_ERROR,
  canAdministerEnvironments,
  resolveEnvironmentWriteUserId,
} from './createEnvironment';

const STORED_ENVIRONMENT_DEFINITION_INVALID_ERROR =
  'The stored definition for this environment does not match the current schema. Open it in Settings > Environments, review it, and save it there first.';

// Environment ids are Postgres uuids. Anything else cannot match a row, and
// passing it to the query would surface a database error instead of a 404.
const ENVIRONMENT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/mcp/environments/:id
 *
 * Returns one environment's definition so an admin's agent can read the
 * current config before editing it. Admin-only, like create and update.
 *
 * Stored values (environment variables, build args, MCP server headers and
 * env, a literal auth bypass secret) are never returned: each is replaced by
 * a placeholder that `updateEnvironment` resolves back to the stored value.
 */
export async function getEnvironment(
  c: Context<{ Variables: Variables & { mcpAuth: McpAuth } }>,
): Promise<Response> {
  const auth = c.get('mcpAuth');
  const userId = await resolveEnvironmentWriteUserId(auth);

  if (!userId || !(await canAdministerEnvironments(userId))) {
    return c.json({ error: ENVIRONMENT_ADMIN_REQUIRED_ERROR }, 403);
  }

  const id = c.req.param('id');

  if (!id || !ENVIRONMENT_ID_PATTERN.test(id)) {
    return c.json({ error: 'Environment not found' }, 404);
  }

  try {
    const environment = await db.query.environments.findFirst({
      where: and(eq(environments.id, id), eq(environments.isEval, false)),
      columns: {
        id: true,
        name: true,
        description: true,
        config: true,
        isVerified: true,
        verificationError: true,
      },
    });

    if (!environment) {
      return c.json({ error: 'Environment not found' }, 404);
    }

    // Parse before redacting so only schema-known fields are returned. A
    // stored definition that no longer parses is withheld entirely, because
    // fields the schema does not know cannot be redacted reliably.
    const parsedConfig = environmentConfigSchema.safeParse(environment.config);

    if (!parsedConfig.success) {
      return c.json(
        { error: STORED_ENVIRONMENT_DEFINITION_INVALID_ERROR },
        422,
      );
    }

    return c.json({
      environment: {
        ...environment,
        config: redactEnvironmentStoredValues(parsedConfig.data),
      },
    });
  } catch (error) {
    logHandlerError('getEnvironment', error);
    return c.json({ error: 'Failed to get environment' }, 500);
  }
}
