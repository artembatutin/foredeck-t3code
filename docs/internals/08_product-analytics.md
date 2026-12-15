# Product analytics

Foredeck has no product analytics. Its owner wants it to send data only to the AI providers and the
trackers and forges a user configures, so the server holds no ingest host, project key or delivery
code, creates no install id, and has no agent feedback tool or queue. A setting, policy or
environment variable cannot turn any of it on, because there is nothing left to turn on.

- [`AnalyticsService`](../../apps/server/src/telemetry/AnalyticsService.ts) keeps upstream's
  service tag so its call sites merge unchanged; its `record` does nothing and answers `false`.
  When an upstream update changes that file, keep it a service that records nothing.
- [`FeedbackStore`](../../apps/server/src/feedback/FeedbackStore.ts) only closes feedback cards a
  thread kept from before, without storing or sending them. The `agent_feedback` table and the
  feedback events stay readable.
- [The fd telemetry test](../../apps/server/src/fd/telemetry/telemetry.test.ts) fails if analytics
  makes a request with telemetry switched on, or if the server's source names the ingest again.
