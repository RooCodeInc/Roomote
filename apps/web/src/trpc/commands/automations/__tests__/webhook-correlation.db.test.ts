import {
  createCustomAutomation,
  customAutomations,
  db,
  eq,
  getCustomAutomationById,
  userFactory,
  users,
} from '@roomote/db/server';
import { FAST_EXECUTION } from '@roomote/types';
import type { UserAuthSuccess } from '@/types';
import { updateCustomAutomationCommand } from '../custom-automations';

vi.mock('@roomote/telemetry/server', () => ({
  captureActivationCustomAutomationChanged: vi.fn(),
}));

describe('webhook correlation configuration permissions', () => {
  const userIds: string[] = [];
  const automationIds: string[] = [];
  afterEach(async () => {
    for (const id of automationIds.splice(0))
      await db.delete(customAutomations).where(eq(customAutomations.id, id));
    for (const id of userIds.splice(0))
      await db.delete(users).where(eq(users.id, id));
  });
  it('persists for the owner and admin, preserves omission, clears null, and denies other members', async () => {
    const owner = await userFactory.create();
    const stranger = await userFactory.create();
    userIds.push(owner.id, stranger.id);
    const input = {
      name: `Webhook config ${crypto.randomUUID()}`,
      prompt: 'Summarize issue updates.',
      enabled: true,
      scheduleMode: 'on_demand' as const,
      environmentId: FAST_EXECUTION,
      target: {},
      model: null,
      reasoningEffort: null,
    };
    const row = await createCustomAutomation({
      ...input,
      createdByUserId: owner.id,
    });
    automationIds.push(row.id);
    const auth = { userId: owner.id, isAdmin: false } as UserAuthSuccess;
    await updateCustomAutomationCommand(auth, {
      ...input,
      id: row.id,
      webhookCorrelationKey: 'jira:{{issue.id}}',
    });
    expect((await getCustomAutomationById(row.id))?.webhookCorrelationKey).toBe(
      'jira:{{issue.id}}',
    );
    await updateCustomAutomationCommand(auth, { ...input, id: row.id });
    expect((await getCustomAutomationById(row.id))?.webhookCorrelationKey).toBe(
      'jira:{{issue.id}}',
    );
    await expect(
      updateCustomAutomationCommand(
        { ...auth, userId: stranger.id },
        { ...input, id: row.id, webhookCorrelationKey: null },
      ),
    ).rejects.toThrow('not found');
    expect((await getCustomAutomationById(row.id))?.webhookCorrelationKey).toBe(
      'jira:{{issue.id}}',
    );
    await updateCustomAutomationCommand(
      { ...auth, userId: stranger.id, isAdmin: true },
      { ...input, id: row.id, webhookCorrelationKey: null },
    );
    expect(
      (await getCustomAutomationById(row.id))?.webhookCorrelationKey,
    ).toBeNull();
    expect((await getCustomAutomationById(row.id))?.createdByUserId).toBe(
      owner.id,
    );
    await expect(
      updateCustomAutomationCommand(auth, {
        ...input,
        id: row.id,
        webhookCorrelationKey: 'jira:{{missing',
      }),
    ).rejects.toThrow();
  });
});
