import { z } from 'zod';

const PATH = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/u;
export const WEBHOOK_CORRELATION_KEY_MAX_LENGTH = 500;

/** A deliberately small interpolation language: own JSON properties only. */
export const webhookCorrelationKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(WEBHOOK_CORRELATION_KEY_MAX_LENGTH)
  .superRefine((template, ctx) => {
    const tokens = [...template.matchAll(/\{\{([^{}]*)\}\}/gu)];
    if (
      !tokens.length ||
      tokens.some((token) => !PATH.test(token[1]!.trim())) ||
      /[{}]/u.test(template.replace(/\{\{[^{}]*\}\}/gu, ''))
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Use a payload-derived correlation key such as jira:{{issue.id}} with dot-separated JSON paths.',
      });
    }
  });

export function resolveWebhookCorrelationKey(
  template: string,
  payload: unknown,
): string {
  const parsed = webhookCorrelationKeySchema.safeParse(template);
  if (!parsed.success)
    throw new Error('Webhook correlation key template is invalid.');
  const resolved = parsed.data
    .replace(/\{\{([^{}]*)\}\}/gu, (_token, path: string) => {
      let value: unknown = payload;
      for (const part of path.trim().split('.')) {
        if (
          !value ||
          typeof value !== 'object' ||
          !Object.hasOwn(value, part)
        ) {
          throw new Error(
            'Webhook correlation key could not be resolved from the payload.',
          );
        }
        value = (value as Record<string, unknown>)[part];
      }
      if (
        (typeof value !== 'string' && typeof value !== 'number') ||
        !String(value).trim()
      ) {
        throw new Error(
          'Webhook correlation key requires nonempty string or number payload values.',
        );
      }
      return String(value).trim();
    })
    .trim();
  if (!resolved || resolved.length > WEBHOOK_CORRELATION_KEY_MAX_LENGTH) {
    throw new Error(
      'Webhook correlation key is empty or exceeds 500 characters.',
    );
  }
  return resolved;
}
