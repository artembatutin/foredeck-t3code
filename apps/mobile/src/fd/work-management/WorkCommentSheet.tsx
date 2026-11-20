import { parseWorkItemRouteRef } from "@t3tools/client-runtime/fd/work-management";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { uuidv4 } from "../../lib/uuid";
import { useAtomCommand } from "../../state/use-atom-command";
import { Action, workCommandError } from "./shared";
import { workCommands } from "./state";
import type { WorkItemParams } from "./WorkItemScreen";

/** Adds a comment to a Work item. Comments are add-only; a retry reuses its request id. */
export function WorkCommentSheet({ route }: StaticScreenProps<WorkItemParams>) {
  const navigation = useNavigation();
  const gt = useGT();
  const ref = parseWorkItemRouteRef(route.params);
  const comment = useAtomCommand(workCommands.comment);
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(uuidv4());

  const submit = async () => {
    if (ref === undefined || body.trim().length === 0 || pending) return;
    setPending(true);
    setError(null);
    const result = await comment({
      environmentId: route.params.environmentId,
      input: { ref, body, clientRequestId: requestId.current },
    });
    setPending(false);
    if (result._tag === "Success") navigation.goBack();
    else setError(workCommandError(result));
  };

  return (
    <View className="flex-1 gap-3 bg-sheet p-4">
      <Text className="text-lg font-t3-bold text-foreground">
        <T>Add a comment</T>
      </Text>
      <AppTextInput
        accessibilityLabel={gt("Comment", { $context: "noun, comment text field" })}
        className="min-h-32"
        multiline
        autoFocus
        value={body}
        onChangeText={setBody}
        placeholder={gt("Write a comment in Markdown")}
        textAlignVertical="top"
      />
      {error ? <ErrorBanner message={error} /> : null}
      <View className="flex-row justify-end gap-2">
        <Action label={gt("Cancel")} onPress={() => navigation.goBack()} />
        <Action
          label={pending ? gt("Posting…") : gt("Comment", { $context: "verb, posts a comment" })}
          primary
          disabled={pending || body.trim().length === 0}
          onPress={() => void submit()}
        />
      </View>
    </View>
  );
}
