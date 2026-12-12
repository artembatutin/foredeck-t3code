import type { WorkSource } from "@t3tools/contracts/fd/work-management";
import { T, Var } from "gt-react";

import { useClientSettings } from "~/hooks/useSettings";
import { formatUpcomingTimestamp } from "../../timestampFormat";

type HealthOf = Pick<WorkSource, "label" | "health">;

/** What a source's health asks of the owner, as one sentence naming the source. */
export function WorkSourceHealthSentence({ source }: { source: HealthOf }) {
  const label = source.label;
  switch (source.health.status) {
    case "ok":
      return null;
    case "auth_required":
      return (
        <T>
          <Var>{label}</Var> needs a token
        </T>
      );
    case "rate_limited":
      return (
        <T>
          <Var>{label}</Var> is rate limited
        </T>
      );
    case "error":
      return (
        <T>
          <Var>{label}</Var> could not be read
        </T>
      );
  }
}

/** The health sentence, then the server's message and when the source is tried next. */
export function WorkSourceHealthNotice({ source }: { source: HealthOf }) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { message, retryAt } = source.health;
  const nextTry = retryAt ? formatUpcomingTimestamp(retryAt, timestampFormat) : "";
  return (
    <>
      <WorkSourceHealthSentence source={source} />
      {message ? <> · {message}</> : null}
      {nextTry ? (
        <>
          {" · "}
          <T>
            Next try: <Var>{nextTry}</Var>
          </T>
        </>
      ) : null}
    </>
  );
}
