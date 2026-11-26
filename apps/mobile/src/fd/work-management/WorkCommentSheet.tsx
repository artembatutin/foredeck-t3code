import { parseWorkItemRouteRef } from "@t3tools/client-runtime/fd/work-management";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";

import { AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { uuidv4 } from "../../lib/uuid";
import { useAtomCommand } from "../../state/use-atom-command";
import { Field, workCommandError, WorkSheet } from "./shared";
import { workCommands, type WorkItemParams } from "./state";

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
    <WorkSheet
      title={gt("Add comment")}
      busy={pending}
      footer={
        <Button
          fullWidth
          tone="contrast"
          label={pending ? gt("Posting…") : gt("Post comment")}
          loading={pending}
          disabled={body.trim().length === 0}
          onPress={() => void submit()}
        />
      }
    >
      <Field
        label={gt("Comment", { $context: "noun, comment text field" })}
        hint={gt("Markdown is supported. Comments cannot be edited afterwards.")}
      >
        <AppTextInput
          accessibilityLabel={gt("Comment", { $context: "noun, comment text field" })}
          className="min-h-32"
          multiline
          autoFocus
          value={body}
          onChangeText={setBody}
          textAlignVertical="top"
        />
      </Field>
      {error ? <ErrorBanner message={error} /> : null}
    </WorkSheet>
  );
}
