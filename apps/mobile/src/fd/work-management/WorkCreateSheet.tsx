import {
  normalizeWorkLabels,
  parseWorkLabelFilter,
  workNewItemBody,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { uuidv4 } from "../../lib/uuid";
import { useProject } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Field, Rows, workCommandError, WorkSheet } from "./shared";
import { workCommands, workEnvironment } from "./state";

export type WorkCreateParams = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly sourceId?: string;
};

/** Creates an item in one of the project's sources; cancel it later instead of deleting it. */
export function WorkCreateSheet({ route }: StaticScreenProps<WorkCreateParams>) {
  const { environmentId, projectId } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const project = useProject({ environmentId, projectId });
  const sourcesQuery = useEnvironmentQuery(
    workEnvironment.sources({ environmentId, input: { projectId, includeDisconnected: false } }),
  );
  const sources = (sourcesQuery.data?.sources ?? []).filter((entry) => entry.capabilities.create);
  const create = useAtomCommand(workCommands.createItem);
  const [sourceId, setSourceId] = useState<string | null>(route.params.sourceId ?? null);
  const [title, setTitle] = useState("");
  // Null until typed in, so the description shows the chosen source's item template.
  const [typedBody, setTypedBody] = useState<string | null>(null);
  const [labelText, setLabelText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Reused on retry so a lost response cannot create the item twice.
  const requestId = useRef(uuidv4());
  const source = sources.find((entry) => entry.sourceId === sourceId) ?? sources[0];
  const body = workNewItemBody(typedBody, source);
  const takesLabels = source?.capabilities.fields.includes("labels") === true;

  const submit = async () => {
    if (source === undefined || title.trim().length === 0 || pending) return;
    setPending(true);
    setError(null);
    const labels = takesLabels ? normalizeWorkLabels(parseWorkLabelFilter(labelText)) : [];
    const result = await create({
      environmentId,
      input: {
        sourceId: source.sourceId as WorkSourceId,
        title: title.trim(),
        ...(body.trim().length === 0 ? {} : { body }),
        ...(labels.length === 0 ? {} : { labels }),
        clientRequestId: requestId.current,
      },
    });
    setPending(false);
    if (result._tag !== "Success") return setError(workCommandError(result));
    navigation.goBack();
    navigation.navigate("WorkItem", {
      environmentId,
      projectId,
      sourceId: result.value.ref.sourceId,
      itemId: result.value.ref.itemId,
    });
  };

  return (
    <WorkSheet
      title={gt`New item`}
      subtitle={project?.title}
      busy={pending}
      footer={
        <Button
          fullWidth
          tone="contrast"
          label={pending ? gt`Creating…` : gt`Create item`}
          loading={pending}
          disabled={source === undefined || title.trim().length === 0}
          onPress={() => void submit()}
        />
      }
    >
      {sourcesQuery.data === null ? (
        sourcesQuery.error === null ? (
          <View className="items-center py-8">
            <AppActivityIndicator colorClassName="accent-icon" />
          </View>
        ) : (
          <>
            <ErrorBanner
              message={gt`Couldn't load Work sources: ${{ error: sourcesQuery.error }}`}
            />
            <Button
              tone="secondary"
              label={gt`Try again`}
              loading={sourcesQuery.isPending}
              onPress={sourcesQuery.refresh}
            />
          </>
        )
      ) : source === undefined ? (
        <Text className="px-1 text-sm text-foreground-muted">
          <T>None of this project's Work sources can create items from here.</T>
        </Text>
      ) : (
        <>
          {sources.length > 1 ? (
            <ListSection title={gt`Create in`}>
              <Rows>
                {sources.map((entry) => (
                  <ListChoiceRow
                    key={entry.sourceId}
                    label={entry.label}
                    selected={entry.sourceId === source.sourceId}
                    onPress={() => setSourceId(entry.sourceId)}
                  />
                ))}
              </Rows>
            </ListSection>
          ) : null}
          <Field label={gt`Title`}>
            <AppTextInput
              accessibilityLabel={gt`Title`}
              placeholder={gt`What needs doing?`}
              value={title}
              autoFocus
              onChangeText={setTitle}
            />
          </Field>
          <Field label={gt`Description`} hint={gt`Optional. Markdown is supported.`}>
            <AppTextInput
              accessibilityLabel={gt`Description`}
              className="min-h-24"
              multiline
              textAlignVertical="top"
              value={body}
              onChangeText={setTypedBody}
            />
          </Field>
          {takesLabels ? (
            <Field label={gt`Labels`} hint={gt`Optional. Separate several labels with commas.`}>
              <AppTextInput
                accessibilityLabel={gt`Labels`}
                value={labelText}
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={setLabelText}
              />
            </Field>
          ) : null}
        </>
      )}
      {error ? <ErrorBanner message={error} /> : null}
    </WorkSheet>
  );
}
