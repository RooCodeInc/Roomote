import {
  resolveWebhookCorrelationKey,
  webhookCorrelationKeySchema,
} from './webhook-correlation';

describe('webhook correlation keys', () => {
  it('resolves multiple own JSON paths, including numeric array segments', () => {
    expect(
      resolveWebhookCorrelationKey('jira:{{ issue.id }}:{{comments.0.id}}', {
        issue: { id: 0 },
        comments: [{ id: ' 42 ' }],
      }),
    ).toBe('jira:0:42');
  });
  it.each([
    null,
    {},
    { issue: {} },
    { issue: { id: null } },
    { issue: { id: '' } },
    { issue: { id: ' ' } },
    { issue: { id: {} } },
    { issue: { id: false } },
    'text',
  ])('rejects unresolved or nonscalar paths: %j', (payload) => {
    expect(() =>
      resolveWebhookCorrelationKey('jira:{{issue.id}}', payload),
    ).toThrow('Webhook correlation key');
  });
  it.each([
    '',
    'jira',
    '{{}}',
    '{{issue.id',
    '{{issue.id}}}',
    '{{issue[id]}}',
    '{{issue.id || fallback}}',
  ])('rejects invalid templates: %s', (template) => {
    expect(webhookCorrelationKeySchema.safeParse(template).success).toBe(false);
  });
  it('rejects inherited paths and overlong resolved keys', () => {
    expect(() => resolveWebhookCorrelationKey('{{toString}}', {})).toThrow();
    expect(() =>
      resolveWebhookCorrelationKey('jira:{{id}}', { id: 'a'.repeat(500) }),
    ).toThrow();
  });
});
