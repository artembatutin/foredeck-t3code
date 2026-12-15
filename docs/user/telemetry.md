# Product usage data and diagnostics

**Foredeck sends no telemetry.** The server holds no code that sends product usage events or agent feedback reports, so no environment variable, setting or policy can turn them on. Relay connection traces need a collector token that only upstream T3 Code release builds carry. Local logs and traces under the state directory, and an [OpenTelemetry receiver of your own](#export-diagnostics-to-your-own-opentelemetry-receiver), still work.

## Relay connection diagnostics

T3 Connect can send connection timings, request paths, environment/thread IDs, and error types (no addresses, logs, or stack frames) to Axiom, only with the collector token upstream release builds carry. `T3CODE_OTEL_SDK_DISABLED` / `OTEL_SDK_DISABLED` also turn it off. On mobile, toggle **Send connection traces** in **Settings → About T3 Code → Diagnostics**. Foredeck's mobile app sends no crash or error reports.

## Agent activity for mobile notifications

**Settings → Sharing & access → Publish agent activity** sends project/thread titles, model names, and turn status to the T3 Connect relay for [mobile notifications and live activities](./mobile-notifications.md). This is independent of telemetry—turn it off directly on the host if you don't want it.

## Export diagnostics to your own OpenTelemetry receiver

Open **Settings → Maintenance → Diagnostics** (per environment) and enter OTLP HTTP endpoints (e.g. `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to verify connectivity.

`T3CODE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` env vars override saved settings (use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents for auth and protobuf).
