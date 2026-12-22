import { createRequire } from 'node:module';

import type { RepeatOptions } from 'bullmq';
import { defaultRepeatStrategy, getNextMillis } from 'bullmq';
import { defaultRepeatStrategy as esmScheduler } from 'bullmq/dist/esm/classes/job-scheduler';
import { getNextMillis as esmRepeat } from 'bullmq/dist/esm/classes/repeat';

const require = createRequire(import.meta.url);
const cjs = require('bullmq') as typeof import('bullmq');

// Exercise the installed patch, including both module formats used by bundlers.
// These fixed expectations protect the cron-parser 4 -> 5 adapter from silently
// shifting schedules while keeping BullMQ 5's queue/worker and Redis contracts.
describe.each([
  ['package scheduler', defaultRepeatStrategy],
  ['package repeat', getNextMillis],
  ['CJS scheduler', cjs.defaultRepeatStrategy],
  ['CJS repeat', cjs.getNextMillis],
  ['ESM scheduler', esmScheduler],
  ['ESM repeat', esmRepeat],
] as const)('%s cron-parser compatibility', (_name, strategy) => {
  const now = Date.parse('2026-12-22T06:58:10Z');

  it.each([
    ['0 7 * * *', '2026-12-22T07:00:00Z'],
    ['*/5 * * * *', '2026-12-22T07:00:00Z'],
    ['*/30 * * * * *', '2026-12-22T06:58:30Z'],
    ['0 0 * * 1#1', '2027-01-04T00:00:00Z'],
    ['0 0 L * *', '2026-12-31T00:00:00Z'],
  ])('keeps the next occurrence for %s', (pattern, expected) => {
    expect(strategy(now, { pattern, tz: 'UTC' })).toBe(Date.parse(expected));
  });

  it('retains UTC precedence over an explicit timezone', () => {
    expect(
      strategy(now, {
        pattern: '0 7 * * *',
        utc: true,
        tz: 'America/New_York',
      }),
    ).toBe(Date.parse('2026-12-22T07:00:00Z'));
  });

  it('keeps timezone handling across a daylight-saving boundary', () => {
    expect(
      strategy(Date.parse('2026-03-07T13:00:00Z'), {
        pattern: '0 7 * * *',
        tz: 'America/New_York',
      }),
    ).toBe(Date.parse('2026-03-08T11:00:00Z'));
  });

  it('honors a future start date', () => {
    expect(
      strategy(now, {
        pattern: '0 7 * * *',
        startDate: '2026-12-23T08:00:00Z',
        tz: 'UTC',
      }),
    ).toBe(Date.parse('2026-12-24T07:00:00Z'));
  });

  it('stops once no occurrence remains before endDate', () => {
    const opts: RepeatOptions = {
      pattern: '0 7 * * *',
      endDate: '2026-12-22T06:59:00Z',
      tz: 'UTC',
    };
    expect(strategy(now, opts)).toBeUndefined();
    expect(strategy(now + 86_400_000, opts)).toBeUndefined();
  });

  it('continues rejecting invalid patterns', () => {
    expect(() => strategy(now, { pattern: '61 * * * * *' })).toThrow();
  });

  it('retains immediate execution', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now);
      expect(strategy(now, { pattern: '0 7 * * *', immediately: true })).toBe(
        now,
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

it('keeps interval schedules independent of the cron parser', () => {
  expect(getNextMillis(65_000, { every: 60_000 })).toBe(120_000);
  expect(getNextMillis(65_000, { every: 60_000, immediately: true })).toBe(
    60_000,
  );
});
