const {
  mockCreateDiscordProvider,
  mockDiscordPostMessage,
  mockSlackOpenConversation,
  mockSlackPostMessage,
  mockSlackConstructor,
  mockConfiguredChannelDelivery,
} = vi.hoisted(() => ({
  mockCreateDiscordProvider: vi.fn(),
  mockDiscordPostMessage: vi.fn(),
  mockSlackOpenConversation: vi.fn(),
  mockSlackPostMessage: vi.fn(),
  mockSlackConstructor: vi.fn(),
  mockConfiguredChannelDelivery: vi.fn(),
}));

vi.mock('../../proactive-notification-delivery', () => ({
  sendConfiguredDiscordNotification: mockConfiguredChannelDelivery,
}));

vi.mock('../../discord-communication', () => ({
  createDiscordCommunicationProviderFromRuntimeCredentials:
    mockCreateDiscordProvider,
}));

// Keep selection and persistence real; only replace the Slack transport.
vi.mock('@roomote/slack', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@roomote/slack')>();

  class MockSlackNotifier {
    constructor(token: string) {
      mockSlackConstructor(token);
    }

    postMessage(...args: unknown[]) {
      return mockSlackPostMessage(...args);
    }

    openConversation(...args: unknown[]) {
      return mockSlackOpenConversation(...args);
    }
  }

  return { ...actual, SlackNotifier: MockSlackNotifier };
});

import {
  db,
  deploymentSettings,
  eq,
  findBackgroundAutomationSlackThread,
  fastAgentConversations,
  ensureSessionForFastConversation,
  slackInstallations,
  slackInstallationChannels,
  slackInstallationFactory,
  slackUserMappings,
  taskFactory,
  taskPlatformIssueReports,
  taskRuns,
  tasks,
  sessions,
  upsertAutomation,
  upsertBackgroundAutomationSlackThread,
  updateBackgroundAutomationSlackThreadMetadata,
  users,
  userFactory,
} from '@roomote/db/server';
import {
  ACP_ENVELOPE_EVENT_TYPES,
  TaskPayloadKind,
  type AcpPersistedEnvelope,
} from '@roomote/types';

import { recordTaskMessageEnvelope } from '../record-task-message-envelope';
import { createFastSessionPlatformIssueReport } from '../../platform-issue-reporting';

const REPORT = {
  title: 'Broken webhook secret',
  summary: 'The GitHub webhook secret is rejected; deliveries are failing.',
};

let messageTs = 1_000;

function buildReportEnvelope(): AcpPersistedEnvelope {
  messageTs += 1;

  return {
    ts: messageTs,
    eventType: ACP_ENVELOPE_EVENT_TYPES.ToolResult,
    role: 'assistant',
    protocol: 'roomote_runtime',
    contentBlocks: [],
    metadata: null,
    payload: {
      isMcp: true,
      toolName: 'report_platform_issue',
      output: JSON.stringify({ success: true, report: REPORT }),
    },
  };
}

async function seedTaskRun(taskId: string): Promise<number> {
  await taskFactory.create({
    id: taskId,
    modelProvider: 'roomote',
    model: 'test-model',
    title: 'Platform issue task',
    workflow: 'pr_review',
    surface: 'github',
    trigger: 'webhook',
  });

  const [run] = await db
    .insert(taskRuns)
    .values({
      payloadKind: TaskPayloadKind.GithubPrReviewSync,
      payload: { repo: 'owner/repo' },
      taskId,
    })
    .returning({ id: taskRuns.id });

  if (!run) {
    throw new Error('Failed to seed task run');
  }

  return run.id;
}

async function findReportRow(taskId: string) {
  return db.query.taskPlatformIssueReports.findFirst({
    where: eq(taskPlatformIssueReports.taskId, taskId),
    columns: { report: true, slackPostedAt: true },
  });
}

async function seedSlackOwners() {
  const memberA = await userFactory.create();
  const memberB = await userFactory.create();
  const a = await slackInstallationFactory.create({
    installedByUserId: memberA.id,
    botAccessToken: 'xoxb-owner-a',
    isActive: true,
  });
  const b = await slackInstallationFactory.create({
    installedByUserId: memberB.id,
    botAccessToken: 'xoxb-owner-b',
    isActive: true,
  });
  await db.insert(slackUserMappings).values([
    { userId: memberA.id, slackTeamId: a.teamId, slackUserId: 'UOWNER_A' },
    { userId: memberB.id, slackTeamId: b.teamId, slackUserId: 'UOWNER_B' },
  ]);
  await db.insert(slackInstallationChannels).values({
    slackInstallationId: b.id,
    channelId: 'C_OWNER_B',
  });
  await db.insert(deploymentSettings).values({
    id: 'default',
    managerSlackChannelId: 'C_OWNER_B',
  });
  await upsertAutomation(db, {
    key: 'platform_issue_alerts',
    enabled: true,
    settings: {},
    targets: [],
  });
  return { a, b };
}

describe('platform issue alert delivery', () => {
  beforeEach(async () => {
    mockConfiguredChannelDelivery.mockReset().mockResolvedValue(null);
    process.env.R_APP_URL = 'https://app.example.com';
    mockCreateDiscordProvider.mockReset();
    mockDiscordPostMessage.mockReset();
    mockSlackPostMessage.mockReset();
    mockSlackConstructor.mockReset();
    mockSlackOpenConversation.mockReset();
    mockCreateDiscordProvider.mockResolvedValue({
      postMessage: mockDiscordPostMessage,
    });
    mockDiscordPostMessage.mockResolvedValue({
      provider: 'discord',
      channelId: 'D111',
      messageId: 'm1',
    });
    mockSlackPostMessage.mockResolvedValue('1727000000.000100');
    mockSlackOpenConversation.mockResolvedValue('DADMIN');

    await db.delete(taskPlatformIssueReports);
    await db.delete(deploymentSettings);
    await db.delete(slackUserMappings);
    await db.delete(slackInstallations);
  });

  it('persists a Fast report with canonical session and actor identity', async () => {
    const user = await userFactory.create();
    const [conversation] = await db
      .insert(fastAgentConversations)
      .values({
        userId: user.id,
        surface: 'web',
        workspaceId: `platform-issue-${Date.now()}`,
        conversationId: `platform-issue-${Date.now()}`,
      })
      .returning({ id: fastAgentConversations.id });
    const session = await ensureSessionForFastConversation(
      db,
      conversation!.id,
    );

    await expect(
      createFastSessionPlatformIssueReport({
        fastConversationId: conversation!.id,
        fastEventId: 'turn-1:tool:0',
        report: REPORT,
        userId: user.id,
      }),
    ).resolves.toEqual({
      success: true,
      reportCreated: true,
      report: REPORT,
    });

    await expect(
      db.query.taskPlatformIssueReports.findFirst({
        where: eq(
          taskPlatformIssueReports.fastConversationId,
          conversation!.id,
        ),
        columns: {
          taskId: true,
          runId: true,
          sessionId: true,
          fastConversationId: true,
          fastEventId: true,
          reportedByUserId: true,
          report: true,
        },
      }),
    ).resolves.toMatchObject({
      taskId: null,
      runId: null,
      sessionId: session.id,
      fastConversationId: conversation!.id,
      fastEventId: 'turn-1:tool:0',
      reportedByUserId: user.id,
      report: REPORT,
    });
  });

  it('rejects a Fast report from a non-owner of a private session', async () => {
    const owner = await userFactory.create();
    const otherUser = await userFactory.create();
    const [conversation] = await db
      .insert(fastAgentConversations)
      .values({
        userId: owner.id,
        surface: 'web',
        workspaceId: `private-platform-issue-${Date.now()}`,
        conversationId: `private-platform-issue-${Date.now()}`,
      })
      .returning({ id: fastAgentConversations.id });
    const session = await ensureSessionForFastConversation(
      db,
      conversation!.id,
    );
    await db
      .update(sessions)
      .set({
        privacy: 'private',
        privateOwnerUserId: owner.id,
      })
      .where(eq(sessions.id, session.id));

    await expect(
      createFastSessionPlatformIssueReport({
        fastConversationId: conversation!.id,
        fastEventId: 'turn-2:tool:0',
        report: REPORT,
        userId: otherUser.id,
      }),
    ).rejects.toThrow(
      'This user cannot report issues from this private session.',
    );
  });

  it('posts the alert to the automation Discord channel when its own destination is Discord', async () => {
    const taskId = 'task-platform-issue-discord';
    const runId = await seedTaskRun(taskId);

    await upsertAutomation(db, {
      key: 'platform_issue_alerts',
      enabled: true,
      targets: [
        {
          provider: 'discord',
          targetKind: 'discord_channel',
          externalRef: 'D111',
        },
      ],
    });

    await recordTaskMessageEnvelope({
      runId,
      taskId,
      envelope: buildReportEnvelope(),
    });

    expect(mockDiscordPostMessage).toHaveBeenCalledTimes(1);
    const [post] = mockDiscordPostMessage.mock.calls[0] ?? [];
    expect(post).toMatchObject({
      channelId: 'D111',
      textFormat: 'markdown',
    });
    expect(post.text).toContain(`**${REPORT.title}**`);
    expect(post.text).toContain(REPORT.summary);
    expect(post.text).toContain(
      `[View task](https://app.example.com/task/${taskId}`,
    );
    expect(post.text).toContain('utm_source=discord');

    // No Slack post: the Discord destination owns the alert.
    expect(mockSlackPostMessage).not.toHaveBeenCalled();

    const reportRow = await findReportRow(taskId);
    expect(reportRow?.report).toEqual(REPORT);
    expect(reportRow?.slackPostedAt).not.toBeNull();
  });

  it.each(['manager', 'automation'] as const)(
    'uses workspace B rather than first-installed A for the %s channel',
    async (destination) => {
      const { a, b } = await seedSlackOwners();
      const taskId = `task-platform-owner-${destination}`;
      const runId = await seedTaskRun(taskId);
      if (destination === 'automation') {
        await upsertAutomation(db, {
          key: 'platform_issue_alerts',
          enabled: true,
          targets: [
            {
              provider: 'slack',
              targetKind: 'slack_channel',
              externalRef: 'C_OWNER_B',
            },
          ],
        });
        await db
          .update(deploymentSettings)
          .set({ managerSlackChannelId: 'C_OWNER_A' });
        await db.insert(slackInstallationChannels).values({
          slackInstallationId: a.id,
          channelId: 'C_OWNER_A',
        });
      }

      await recordTaskMessageEnvelope({
        runId,
        taskId,
        envelope: buildReportEnvelope(),
      });

      expect(mockSlackConstructor.mock.calls).toEqual([['xoxb-owner-b']]);
      expect(mockSlackPostMessage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ channel: 'C_OWNER_B' }),
      );
      expect((await findReportRow(taskId))?.slackPostedAt).toBeInstanceOf(Date);
      await expect(
        findBackgroundAutomationSlackThread({
          surface: 'slack',
          slackTeamId: b.teamId,
          slackChannelId: 'C_OWNER_B',
          threadTs: '1727000000.000100',
        }),
      ).resolves.toMatchObject({
        metadata: { sourceTaskId: taskId, slackTeamId: b.teamId },
      });
      await expect(
        findBackgroundAutomationSlackThread({
          surface: 'slack',
          slackTeamId: a.teamId,
          slackChannelId: 'C_OWNER_B',
          threadTs: '1727000000.000100',
        }),
      ).resolves.toBeUndefined();
    },
  );

  it.each([
    'no installations',
    'unmapped multiple installations',
    'inactive owner',
    'ambiguous owners',
  ] as const)(
    'leaves a configured Slack report pending with %s',
    async (scenario) => {
      const { a, b } = await seedSlackOwners();
      const taskId = `task-platform-owner-${scenario}`;
      const runId = await seedTaskRun(taskId);
      if (scenario === 'no installations') {
        await db.delete(slackInstallations);
      } else if (scenario === 'unmapped multiple installations') {
        await db.delete(slackInstallationChannels);
      } else if (scenario === 'inactive owner') {
        await db
          .update(slackInstallations)
          .set({ isActive: false })
          .where(eq(slackInstallations.id, b.id));
      } else {
        await db
          .insert(slackInstallationChannels)
          .values({ slackInstallationId: a.id, channelId: 'C_OWNER_B' });
      }

      await recordTaskMessageEnvelope({
        runId,
        taskId,
        envelope: buildReportEnvelope(),
      });

      expect(mockSlackConstructor).not.toHaveBeenCalled();
      expect(mockSlackPostMessage).not.toHaveBeenCalled();
      expect(mockSlackOpenConversation).not.toHaveBeenCalled();
      expect((await findReportRow(taskId))?.slackPostedAt).toBeNull();
    },
  );

  it.each(['empty result', 'rejection'] as const)(
    'keeps the report pending on Slack %s without trying another workspace',
    async (failure) => {
      const { b } = await seedSlackOwners();
      const taskId = `task-platform-owner-failure-${failure}`;
      const runId = await seedTaskRun(taskId);
      if (failure === 'empty result') {
        mockSlackPostMessage.mockResolvedValueOnce(null);
      } else {
        mockSlackPostMessage.mockRejectedValueOnce(
          new Error('Slack unavailable'),
        );
      }

      await recordTaskMessageEnvelope({
        runId,
        taskId,
        envelope: buildReportEnvelope(),
      });

      expect(mockSlackConstructor.mock.calls).toEqual([['xoxb-owner-b']]);
      expect(mockSlackPostMessage).toHaveBeenCalledTimes(1);
      expect((await findReportRow(taskId))?.slackPostedAt).toBeNull();
      await expect(
        findBackgroundAutomationSlackThread({
          surface: 'slack',
          slackTeamId: b.teamId,
          slackChannelId: 'C_OWNER_B',
          threadTs: '1727000000.000100',
        }),
      ).resolves.toBeUndefined();
    },
  );

  it('keeps the Slack manager-channel fallback when no Discord destination is configured', async () => {
    const taskId = 'task-platform-issue-slack';
    const runId = await seedTaskRun(taskId);
    await db
      .update(tasks)
      .set({
        slackChannelId: 'C111SOURCE',
        slackThreadTs: '1726999999.000100',
      })
      .where(eq(tasks.id, taskId));
    await db
      .update(taskRuns)
      .set({
        payload: {
          repo: 'owner/repo',
          channel: 'C111SOURCE',
          teamId: 'T123',
          thread_ts: '1726999999.000100',
        } as never,
      })
      .where(eq(taskRuns.id, runId));

    await upsertAutomation(db, {
      key: 'platform_issue_alerts',
      enabled: false,
      targets: [],
    });
    await db.insert(deploymentSettings).values({
      id: 'default',
      managerSlackChannelId: 'C999MANAGER',
    });
    await db
      .insert(users)
      .values({
        id: 'user-admin',
        name: 'Admin',
        email: 'admin@example.com',
        imageUrl: '',
        entity: {},
      })
      .onConflictDoNothing();
    await db.insert(slackInstallations).values({
      teamId: 'T123',
      teamName: 'Acme',
      appId: 'A123',
      botUserId: 'B123',
      botAccessToken: 'xoxb-test',
      scopes: { bot: ['chat:write'] },
      installedByUserId: 'user-admin',
      isActive: true,
    });

    await recordTaskMessageEnvelope({
      runId,
      taskId,
      envelope: buildReportEnvelope(),
    });

    expect(mockSlackConstructor.mock.calls).toEqual([['xoxb-test']]);

    expect(mockDiscordPostMessage).not.toHaveBeenCalled();
    expect(mockSlackPostMessage).toHaveBeenCalledTimes(1);
    const [post] = mockSlackPostMessage.mock.calls[0] ?? [];
    expect(post).toMatchObject({ channel: 'C999MANAGER' });
    expect(post.text).toContain(`*${REPORT.title}*`);
    expect(post.blocks).toEqual([
      expect.objectContaining({
        type: 'container',
        title: expect.objectContaining({ text: 'Alert on Config Errors' }),
        icon: expect.objectContaining({
          image_url:
            'https://app.example.com/automation-icons/triangle-alert.png',
        }),
        child_blocks: expect.arrayContaining([
          expect.objectContaining({
            type: 'actions',
            elements: expect.arrayContaining([
              expect.objectContaining({
                action_id: 'platform_issue_review_and_send',
                url: expect.stringContaining('/platform-issues/'),
              }),
              expect.objectContaining({
                action_id: 'late_bound_automation_view_task',
                url: expect.stringContaining('utm_source=slack'),
              }),
              expect.objectContaining({
                action_id: 'late_bound_automation_configure',
                url: 'https://app.example.com/automations#platform-issue-alerts',
              }),
            ]),
          }),
        ]),
      }),
    ]);

    await expect(
      db.query.tasks.findFirst({
        where: eq(tasks.id, taskId),
        columns: { slackChannelId: true, slackThreadTs: true },
      }),
    ).resolves.toMatchObject({
      slackChannelId: 'C111SOURCE',
      slackThreadTs: '1726999999.000100',
    });
    await expect(
      db.query.taskRuns.findFirst({
        where: eq(taskRuns.id, runId),
        columns: { payload: true },
      }),
    ).resolves.toMatchObject({
      payload: expect.objectContaining({
        channel: 'C111SOURCE',
        teamId: 'T123',
        thread_ts: '1726999999.000100',
      }),
    });
    await expect(
      findBackgroundAutomationSlackThread({
        surface: 'slack',
        slackTeamId: 'T123',
        slackChannelId: 'C999MANAGER',
        threadTs: '1727000000.000100',
      }),
    ).resolves.toMatchObject({
      automationKey: 'platform_issue_alerts',
      metadata: { sourceTaskId: taskId, slackTeamId: 'T123' },
    });
    await updateBackgroundAutomationSlackThreadMetadata(db, {
      surface: 'slack',
      slackTeamId: 'T123',
      slackChannelId: 'C999MANAGER',
      threadTs: '1727000000.000100',
      metadata: { footerMessageTs: '1727000000.000300' },
    });
    await expect(
      findBackgroundAutomationSlackThread({
        surface: 'slack',
        slackTeamId: 'T123',
        slackChannelId: 'C999MANAGER',
        threadTs: '1727000000.000100',
      }),
    ).resolves.toMatchObject({
      metadata: {
        sourceTaskId: taskId,
        slackTeamId: 'T123',
        footerMessageTs: '1727000000.000300',
      },
    });

    await upsertBackgroundAutomationSlackThread(db, {
      surface: 'slack',
      automationKey: 'platform_issue_alerts',
      slackTeamId: 'T999',
      slackChannelId: 'C999MANAGER',
      threadTs: '1727000000.000100',
      summaryText: 'Other workspace alert',
      postedAt: new Date(),
      metadata: { sourceTaskId: 'task-other', slackTeamId: 'T999' },
    });
    await expect(
      findBackgroundAutomationSlackThread({
        surface: 'slack',
        slackTeamId: 'T123',
        slackChannelId: 'C999MANAGER',
        threadTs: '1727000000.000100',
      }),
    ).resolves.toMatchObject({
      metadata: { sourceTaskId: taskId, slackTeamId: 'T123' },
    });
    await expect(
      findBackgroundAutomationSlackThread({
        surface: 'slack',
        slackTeamId: 'T999',
        slackChannelId: 'C999MANAGER',
        threadTs: '1727000000.000100',
      }),
    ).resolves.toMatchObject({
      metadata: { sourceTaskId: 'task-other', slackTeamId: 'T999' },
    });

    await upsertBackgroundAutomationSlackThread(db, {
      surface: 'slack',
      automationKey: 'announcer',
      slackChannelId: 'CLEGACY',
      threadTs: '1727000000.000200',
      summaryText: 'Legacy alert',
      postedAt: new Date(),
      metadata: { sourceTaskId: 'task-legacy' },
    });
    await expect(
      findBackgroundAutomationSlackThread({
        surface: 'slack',
        slackTeamId: 'T123',
        slackChannelId: 'CLEGACY',
        threadTs: '1727000000.000200',
      }),
    ).resolves.toMatchObject({
      metadata: { sourceTaskId: 'task-legacy' },
    });

    const reportRow = await findReportRow(taskId);
    expect(reportRow?.slackPostedAt).not.toBeNull();
  });

  it('posts to the Discord manager channel when no automation destination is configured', async () => {
    const taskId = 'task-platform-issue-discord-manager';
    const runId = await seedTaskRun(taskId);

    await upsertAutomation(db, {
      key: 'platform_issue_alerts',
      enabled: false,
      targets: [],
    });
    await db.insert(deploymentSettings).values({
      id: 'default',
      managerDiscordChannelId: 'D999MANAGER',
    });

    await recordTaskMessageEnvelope({
      runId,
      taskId,
      envelope: buildReportEnvelope(),
    });

    expect(mockDiscordPostMessage).toHaveBeenCalledTimes(1);
    expect(mockDiscordPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'D999MANAGER',
        textFormat: 'markdown',
      }),
    );
    expect(mockSlackPostMessage).not.toHaveBeenCalled();

    const reportRow = await findReportRow(taskId);
    expect(reportRow?.slackPostedAt).not.toBeNull();
  });

  it.each([true, false])(
    'honors the comms Discord channel before admin DMs (delivered=%s)',
    async (delivered) => {
      const taskId = `task-platform-comms-channel-${delivered}`;
      const runId = await seedTaskRun(taskId);
      await db.insert(deploymentSettings).values({ id: 'default' });
      await upsertAutomation(db, {
        key: 'platform_issue_alerts',
        enabled: true,
        settings: {},
        targets: [],
      });
      mockConfiguredChannelDelivery.mockResolvedValue({
        deliveredProviders: delivered ? ['discord'] : [],
        receipts: [],
      });
      await recordTaskMessageEnvelope({
        taskId,
        runId,
        envelope: buildReportEnvelope(),
      });
      expect(mockConfiguredChannelDelivery).toHaveBeenCalledOnce();
      expect(mockSlackOpenConversation).not.toHaveBeenCalled();
      const report = await findReportRow(taskId);
      expect(Boolean(report?.slackPostedAt)).toBe(delivered);
    },
  );

  it('direct-messages deployment admins when no channel is configured', async () => {
    const taskId = 'task-platform-issue-admin-dm';
    const runId = await seedTaskRun(taskId);

    await upsertAutomation(db, {
      key: 'platform_issue_alerts',
      // Legacy rows used false to mean "no channel". Without an explicit
      // opt-out setting, alerts remain enabled by default.
      enabled: false,
      settings: {},
      targets: [],
    });
    await db
      .insert(users)
      .values({
        id: 'user-platform-admin',
        name: 'Platform Admin',
        email: 'platform-admin@example.com',
        imageUrl: '',
        entity: {},
        role: 'admin',
      })
      .onConflictDoUpdate({
        target: users.id,
        set: { role: 'admin', deletedAt: null },
      });
    await db.insert(slackInstallations).values({
      teamId: 'T123',
      teamName: 'Acme',
      appId: 'A123',
      botUserId: 'B123',
      botAccessToken: 'xoxb-test',
      scopes: { bot: ['chat:write'] },
      installedByUserId: 'user-platform-admin',
      isActive: true,
    });
    await db.insert(slackUserMappings).values({
      userId: 'user-platform-admin',
      slackTeamId: 'T123',
      slackUserId: 'UADMIN',
    });

    await recordTaskMessageEnvelope({
      runId,
      taskId,
      envelope: buildReportEnvelope(),
    });

    expect(mockSlackOpenConversation).toHaveBeenCalledWith('UADMIN');
    expect(mockSlackPostMessage).toHaveBeenCalledTimes(1);
    const [post] = mockSlackPostMessage.mock.calls[0] ?? [];
    const expectedText =
      `Platform issue reported: *${REPORT.title}*\n> ${REPORT.summary}\n` +
      `Roomote has not received this report. Review what will be shared, then send it to Roomote if you'd like help.`;
    expect(post).toMatchObject({
      channel: 'DADMIN',
      text: expectedText,
      blocks: [
        expect.objectContaining({
          type: 'container',
          title: expect.objectContaining({ text: 'Alert on Config Errors' }),
          icon: expect.objectContaining({
            image_url:
              'https://app.example.com/automation-icons/triangle-alert.png',
          }),
          child_blocks: expect.arrayContaining([
            {
              type: 'section',
              text: {
                type: 'mrkdwn',
                text: expectedText,
              },
            },
          ]),
        }),
      ],
    });
    expect(post.text).not.toContain('View task');
    expect(post.text).not.toContain('Manage manager posts');
    expect(JSON.stringify(post.blocks)).toContain(
      'late_bound_automation_view_task',
    );
    expect(JSON.stringify(post.blocks)).toContain(
      'late_bound_automation_configure',
    );
    expect(JSON.stringify(post.blocks)).toContain(
      'platform_issue_review_and_send',
    );
    expect((await findReportRow(taskId))?.slackPostedAt).not.toBeNull();
  });

  it('leaves the report pending when any linked admin DM fails', async () => {
    const taskId = 'task-platform-issue-partial-admin-dm';
    const runId = await seedTaskRun(taskId);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await upsertAutomation(db, {
      key: 'platform_issue_alerts',
      enabled: true,
      settings: {},
      targets: [],
    });
    await db
      .insert(users)
      .values([
        {
          id: 'user-platform-admin-fail',
          name: 'Failing Admin',
          email: 'failing-platform-admin@example.com',
          imageUrl: '',
          entity: {},
          role: 'admin',
        },
        {
          id: 'user-platform-admin-success',
          name: 'Successful Admin',
          email: 'successful-platform-admin@example.com',
          imageUrl: '',
          entity: {},
          role: 'admin',
        },
      ])
      .onConflictDoNothing();
    await db.insert(slackInstallations).values({
      teamId: 'T123',
      teamName: 'Acme',
      appId: 'A123',
      botUserId: 'B123',
      botAccessToken: 'xoxb-test',
      scopes: { bot: ['chat:write'] },
      installedByUserId: 'user-platform-admin-success',
      isActive: true,
    });
    await db.insert(slackUserMappings).values([
      {
        userId: 'user-platform-admin-fail',
        slackTeamId: 'T123',
        slackUserId: 'UFAIL',
      },
      {
        userId: 'user-platform-admin-success',
        slackTeamId: 'T123',
        slackUserId: 'USUCCESS',
      },
    ]);
    mockSlackOpenConversation.mockImplementation((userId: string) =>
      Promise.resolve(userId === 'UFAIL' ? 'DFAIL' : 'DSUCCESS'),
    );
    mockSlackPostMessage.mockImplementation(
      ({ channel }: { channel: string }) =>
        channel === 'DFAIL'
          ? Promise.reject(new Error('temporary Slack failure'))
          : Promise.resolve('1727000000.000200'),
    );

    await recordTaskMessageEnvelope({
      runId,
      taskId,
      envelope: buildReportEnvelope(),
    });

    expect(mockSlackPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'DFAIL' }),
    );
    expect(mockSlackPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'DSUCCESS' }),
    );
    expect((await findReportRow(taskId))?.slackPostedAt).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('leaving it pending for retry'),
    );
    warnSpy.mockRestore();
  });

  it('does not deliver after an admin explicitly opts out', async () => {
    const taskId = 'task-platform-issue-opted-out';
    const runId = await seedTaskRun(taskId);

    await upsertAutomation(db, {
      key: 'platform_issue_alerts',
      enabled: false,
      settings: { optedOut: true },
      targets: [],
    });

    await recordTaskMessageEnvelope({
      runId,
      taskId,
      envelope: buildReportEnvelope(),
    });

    expect(mockSlackOpenConversation).not.toHaveBeenCalled();
    expect(mockSlackPostMessage).not.toHaveBeenCalled();
    expect((await findReportRow(taskId))?.slackPostedAt).toBeNull();
  });

  it('leaves the report unposted when the Discord destination has no runtime credentials', async () => {
    const taskId = 'task-platform-issue-no-creds';
    const runId = await seedTaskRun(taskId);

    await upsertAutomation(db, {
      key: 'platform_issue_alerts',
      enabled: true,
      targets: [
        {
          provider: 'discord',
          targetKind: 'discord_channel',
          externalRef: 'D111',
        },
      ],
    });
    mockCreateDiscordProvider.mockResolvedValue(null);

    await recordTaskMessageEnvelope({
      runId,
      taskId,
      envelope: buildReportEnvelope(),
    });

    expect(mockDiscordPostMessage).not.toHaveBeenCalled();
    expect(mockSlackPostMessage).not.toHaveBeenCalled();

    const reportRow = await findReportRow(taskId);
    expect(reportRow?.report).toEqual(REPORT);
    expect(reportRow?.slackPostedAt).toBeNull();
  });
});
