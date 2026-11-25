import * as NodeNet from "node:net";

import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * A Sentry issue's body: Markdown built from its latest event. Only what is named here is read
 * from the event, so its user, request headers, cookies and request body never reach the text;
 * free text an application wrote (messages, breadcrumbs) has email and IP addresses replaced.
 * Pure, so the exact text an agent receives is tested rather than inferred.
 */

const nullish = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

const FrameJson = Schema.Struct({
  filename: nullish(Schema.String),
  absPath: nullish(Schema.String),
  module: nullish(Schema.String),
  function: nullish(Schema.String),
  lineNo: nullish(Schema.Number),
  inApp: nullish(Schema.Boolean),
});
type FrameJson = typeof FrameJson.Type;

const ExceptionData = Schema.Struct({
  values: nullish(
    Schema.Array(
      Schema.Struct({
        type: nullish(Schema.String),
        value: nullish(Schema.String),
        mechanism: nullish(
          Schema.Struct({ type: nullish(Schema.String), handled: nullish(Schema.Boolean) }),
        ),
        stacktrace: nullish(Schema.Struct({ frames: nullish(Schema.Array(FrameJson)) })),
      }),
    ),
  ),
});

const BreadcrumbsData = Schema.Struct({
  values: nullish(
    Schema.Array(
      Schema.Struct({
        timestamp: nullish(Schema.Union([Schema.String, Schema.Number])),
        category: nullish(Schema.String),
        level: nullish(Schema.String),
        message: nullish(Schema.String),
        data: nullish(
          Schema.Struct({
            url: nullish(Schema.String),
            method: nullish(Schema.String),
            status_code: nullish(Schema.Union([Schema.String, Schema.Number])),
          }),
        ),
      }),
    ),
  ),
});

const MessageData = Schema.Struct({ formatted: nullish(Schema.String) });

/** The event JSON the body reads. Entry payloads stay unknown until their type is known. */
export const EventJson = Schema.Struct({
  release: Schema.optional(Schema.Unknown),
  tags: nullish(Schema.Array(Schema.Struct({ key: Schema.String, value: nullish(Schema.String) }))),
  entries: nullish(
    Schema.Array(Schema.Struct({ type: Schema.String, data: Schema.optional(Schema.Unknown) })),
  ),
});
export type EventJson = typeof EventJson.Type;

const decodeException = Schema.decodeUnknownOption(ExceptionData);
const decodeBreadcrumbs = Schema.decodeUnknownOption(BreadcrumbsData);
const decodeMessage = Schema.decodeUnknownOption(MessageData);
const decodeRelease = Schema.decodeUnknownOption(
  Schema.Struct({ version: nullish(Schema.String) }),
);

const BREADCRUMBS_MAX = 20;
const FRAMES_MAX = 30;
const LINE_MAX_CHARS = 2_000;
/** Tags that say where and how the event happened. None of them names a person. */
const SELECTED_TAGS = ["transaction", "handled", "mechanism", "runtime", "browser", "os", "device"];

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const IPV6_CANDIDATE = /(?<![\w:.])[0-9A-Fa-f:]{2,39}(?:(?:\d{1,3}\.){3}\d{1,3})?(?![\w:])/g;
const IPV4_CANDIDATE = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?!\w|\.\d)/g;

const scrubEmails = (text: string): string => text.replace(EMAIL, "[email]");

/** Free text without the email and IP addresses in it. */
export const scrubText = (text: string): string =>
  scrubEmails(text)
    .replace(IPV6_CANDIDATE, (match) => (NodeNet.isIPv6(match) ? "[ip]" : match))
    .replace(IPV4_CANDIDATE, (match) => (NodeNet.isIPv4(match) ? "[ip]" : match));

/** A URL without its credentials, query and fragment, which carry tokens and personal data. */
const scrubUrl = (value: string): string => {
  try {
    const url = new URL(value);
    return scrubText(`${url.origin}${url.pathname}`);
  } catch {
    return scrubText(value.replace(/[?#].*$/s, ""));
  }
};

const line = (text: string) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > LINE_MAX_CHARS ? `${flat.slice(0, LINE_MAX_CHARS)}…` : flat;
};

const code = (text: string) => `\`${text.replaceAll("`", "'")}\``;

/** A frame's path as the repository names it: the source's prefix and any leading `./` cut. */
const framePath = (path: string, stripPathPrefix: string | undefined): string => {
  const cut =
    stripPathPrefix !== undefined && path.startsWith(stripPathPrefix)
      ? path.slice(stripPathPrefix.length)
      : path;
  return cut.replace(/^(?:\.?\/)+/, "");
};

const frameLine = (frame: FrameJson, stripPathPrefix: string | undefined) => {
  const path = frame.filename ?? frame.absPath ?? frame.module ?? "unknown";
  const at = `${framePath(path, stripPathPrefix)}${typeof frame.lineNo === "number" ? `:${frame.lineNo}` : ""}`;
  return `- ${code(at)}${frame.function ? ` in ${code(frame.function)}` : ""}`;
};

const timeOf = (timestamp: string | number | null | undefined): string => {
  if (timestamp === null || timestamp === undefined) return "";
  const made = DateTime.make(typeof timestamp === "number" ? timestamp * 1_000 : timestamp);
  return Option.isSome(made) ? `${DateTime.formatIso(made.value)} ` : "";
};

const entryOf = (event: EventJson, type: string): unknown =>
  (event.entries ?? []).find((entry) => entry.type === type)?.data;

const tagOf = (event: EventJson, key: string): string | undefined =>
  (event.tags ?? []).find((tag) => tag.key === key)?.value ?? undefined;

/** The Markdown body for an issue whose latest event is `event`; a short note without one. */
export const renderEventBody = (
  event: EventJson | undefined,
  options: { readonly stripPathPrefix?: string | undefined } = {},
): string => {
  if (event === undefined) return "Sentry returned no event for this issue.";
  const sections: Array<string> = [];

  const exceptions = Option.getOrUndefined(decodeException(entryOf(event, "exception")))?.values;
  const message = Option.getOrUndefined(decodeMessage(entryOf(event, "message")))?.formatted;
  // Sentry lists a chain cause first; the exception that was thrown comes last.
  for (const exception of (exceptions ?? []).toReversed()) {
    const heading = `**${line(exception.type ?? "Error")}**${exception.value ? `: ${line(scrubText(exception.value))}` : ""}`;
    const frames = (exception.stacktrace?.frames ?? []).toReversed();
    const inApp = frames.filter((frame) => frame.inApp === true);
    const shown = (inApp.length > 0 ? inApp : frames).slice(0, FRAMES_MAX);
    sections.push(
      shown.length === 0
        ? heading
        : `${heading}\n\n${inApp.length > 0 ? "In-app frames" : "Frames"}, most recent call first:\n${shown
            .map((frame) => frameLine(frame, options.stripPathPrefix))
            .join("\n")}`,
    );
  }
  if ((exceptions ?? []).length === 0 && message) sections.push(line(scrubText(message)));

  const release =
    Option.getOrUndefined(decodeRelease(event.release))?.version ?? tagOf(event, "release");
  const environment = tagOf(event, "environment");
  const facts = [
    // `package@1.4.2` is how a release is named, not an address.
    ...(release ? [`- Release: ${line(release)}`] : []),
    ...(environment ? [`- Environment: ${line(scrubEmails(environment))}`] : []),
    ...SELECTED_TAGS.flatMap((key) => {
      const value = tagOf(event, key);
      return value ? [`- ${key}: ${line(scrubEmails(value))}`] : [];
    }),
  ];
  if (facts.length > 0) sections.push(facts.join("\n"));

  const breadcrumbs = Option.getOrUndefined(decodeBreadcrumbs(entryOf(event, "breadcrumbs")));
  const recent = (breadcrumbs?.values ?? []).slice(-BREADCRUMBS_MAX);
  if (recent.length > 0) {
    sections.push(
      `Breadcrumbs, oldest first:\n${recent
        .map((crumb) => {
          const request = crumb.data?.url
            ? `${crumb.data.method ? `${crumb.data.method} ` : ""}${scrubUrl(crumb.data.url)}${
                crumb.data.status_code === null || crumb.data.status_code === undefined
                  ? ""
                  : ` → ${crumb.data.status_code}`
              }`
            : "";
          const text = [crumb.message ? scrubText(crumb.message) : "", request]
            .filter((part) => part.length > 0)
            .join(" ");
          return line(
            `- ${timeOf(crumb.timestamp)}[${crumb.category ?? "default"}]${crumb.level ? ` ${crumb.level}` : ""}${text.length > 0 ? `: ${text}` : ""}`,
          );
        })
        .join("\n")}`,
    );
  }
  return sections.length === 0 ? "The latest event carries no details." : sections.join("\n\n");
};
