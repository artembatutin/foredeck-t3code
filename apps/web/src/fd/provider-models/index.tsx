import { T, Var, useGT } from "gt-react";

/** Native estimates stay visible independently of the truncated model label. */
export function ModelMetadata({
  model,
}: {
  model: {
    costSummary?: string | undefined;
    contextWindow?: number | undefined;
    maxOutputTokens?: number | undefined;
    supportsImages?: boolean | undefined;
  };
}) {
  const gt = useGT();
  if (
    !model.costSummary &&
    !model.contextWindow &&
    !model.maxOutputTokens &&
    model.supportsImages !== false
  )
    return null;
  return (
    <div className="mt-1 whitespace-normal text-2xs leading-snug text-muted-foreground">
      {model.supportsImages === false ? (
        <div>
          <T>Text only</T>
        </div>
      ) : null}
      {model.costSummary ? (
        <div>
          <T>
            Estimate: <Var>{model.costSummary}</Var>
          </T>
        </div>
      ) : null}
      {model.contextWindow && model.maxOutputTokens ? (
        <div>
          {gt("{context} context · {output} max output tokens", {
            context: model.contextWindow.toLocaleString(),
            output: model.maxOutputTokens.toLocaleString(),
          })}
        </div>
      ) : model.contextWindow ? (
        <div>
          {gt("{context} context tokens", { context: model.contextWindow.toLocaleString() })}
        </div>
      ) : model.maxOutputTokens ? (
        <div>
          {gt("{output} max output tokens", { output: model.maxOutputTokens.toLocaleString() })}
        </div>
      ) : null}
    </div>
  );
}
