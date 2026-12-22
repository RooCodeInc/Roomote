# Dependency compatibility patches

## BullMQ 5.78.0 / cron-parser 5.10.6

BullMQ 5 still depends on vulnerable cron-parser 4.9.0, including in its latest
5.x release. The scoped override and patch migrate both its legacy repeat and
job-scheduler strategies to `CronExpressionParser.parse`, including CJS, ESM,
and type declarations. The adapter passes the date/timezone options used by
Roomote, preserves the legacy `utc` option's precedence over `tz`, and leaves
BullMQ's next-date, immediate, interval, and exhausted-range handling intact.
The old parser's internal `nthDayOfWeek` option is not exposed; nth weekdays
continue to use cron's `#` syntax. Roomote does not supply that internal option.

All three BullMQ consumers are pinned to the patched version. When upgrading
BullMQ, remove or port the scoped override and patch together, then run
`apps/bullmq/src/cron-parser-compatibility.test.ts` and Redis-backed scheduler
checks. A BullMQ 6 migration should be evaluated separately because it also
changes Redis-client integration. The application Dockerfile copies `patches/`
before its frozen workspace install; the patched library is bundled into the
server builds. These root-level pnpm settings apply to this workspace, not to
independent consumers of a published package.
