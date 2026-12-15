# Product usage data and diagnostics

**Foredeck sends no telemetry.** The server holds no code that sends product usage events or agent feedback reports, so no environment variable, setting or policy can turn them on. It sends no traces, metrics or logs either: relay connection traces, the mobile app's connection traces and OpenTelemetry (OTLP) export are removed, and `OTEL_*` or `T3CODE_OTLP_*` variables have no effect. Foredeck's mobile app sends no crash or error reports. Local logs and traces under the state directory and the [Diagnostics view](./diagnostics.md#diagnostics-view) still work.

## Agent activity for mobile notifications

**Settings → Sharing & access → Publish agent activity** sends project/thread titles, model names, and turn status to the T3 Connect relay for [mobile notifications and live activities](./mobile-notifications.md). This is independent of telemetry—turn it off directly on the host if you don't want it.
