import { useAtom } from "@effect/atom-react";
import {
  parseWorkItemRouteRef,
  workMentionsIn,
  workReplyBody,
} from "@t3tools/client-runtime/fd/work-management";
import type { WorkPerson } from "@t3tools/contracts/fd/work-management";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";

import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { uuidv4 } from "../../lib/uuid";
import { useAtomCommand } from "../../state/use-atom-command";
import { Field, workCommandError, WorkSheet } from "./shared";
import {
  useWorkItem,
  workCommands,
  type WorkItemParams,
  workOlderCommentsAtom,
  workOlderCommentsKey,
} from "./state";

export type WorkCommentParams = WorkItemParams & {
  /** The comment a reply answers: its quote goes in front of what is typed when it is sent. */
  readonly reply?: {
    readonly quote: string;
    readonly author: string;
    readonly preview: string;
  };
  /** One's own comment to edit, with the people it mentions so they stay mentioned. */
  readonly edit?: {
    readonly commentId: string;
    readonly body: string;
    readonly mentions?: ReadonlyArray<WorkPerson>;
  };
};

/** Adds a comment to a Work item, a reply that quotes one, or edits one's own. */
export function WorkCommentSheet({ route }: StaticScreenProps<WorkCommentParams>) {
  const navigation = useNavigation();
  const gt = useGT();
  const { edit, reply } = route.params;
  const ref = parseWorkItemRouteRef(route.params);
  const { item } = useWorkItem(route.params);
  const comment = useAtomCommand(workCommands.comment);
  const editComment = useAtomCommand(workCommands.editComment);
  const [, setOlder] = useAtom(workOlderCommentsAtom(workOlderCommentsKey(route.params)));
  const [body, setBody] = useState(() => edit?.body ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(uuidv4());
  const editable = item?.capabilities.commentEdits === true;

  const submit = async () => {
    if (ref === undefined || body.trim().length === 0 || pending) return;
    setPending(true);
    setError(null);
    const environmentId = route.params.environmentId;
    if (edit === undefined) {
      const result = await comment({
        environmentId,
        input: {
          ref,
          body: reply === undefined ? body : workReplyBody(reply.quote, body),
          clientRequestId: requestId.current,
        },
      });
      setPending(false);
      if (result._tag === "Success") navigation.goBack();
      else setError(workCommandError(result));
      return;
    }
    const mentions = workMentionsIn(body, edit.mentions ?? []);
    const result = await editComment({
      environmentId,
      input: {
        ref,
        commentId: edit.commentId,
        body,
        ...(mentions.length === 0 ? {} : { mentions }),
      },
    });
    setPending(false);
    if (result._tag !== "Success") return setError(workCommandError(result));
    // An older page's comment is not read again, so it takes the edit here.
    setOlder((older) =>
      older === null
        ? null
        : {
            ...older,
            comments: older.comments.map((each) =>
              each.id === edit.commentId ? { ...each, body, edited: true, mentions } : each,
            ),
          },
    );
    navigation.goBack();
  };

  const label = gt({ context: "noun, comment text field" })`Comment`;
  return (
    <WorkSheet
      title={
        edit !== undefined ? gt`Edit comment` : reply !== undefined ? gt`Reply` : gt`Add comment`
      }
      busy={pending}
      footer={
        <Button
          fullWidth
          tone="contrast"
          label={
            edit !== undefined
              ? pending
                ? gt`Saving…`
                : gt`Save`
              : pending
                ? gt`Posting…`
                : gt`Post comment`
          }
          loading={pending}
          disabled={body.trim().length === 0}
          onPress={() => void submit()}
        />
      }
    >
      {reply === undefined ? null : (
        <AppText numberOfLines={1} className="px-1 text-sm text-foreground-muted">
          {gt({
            context: "followed by the author and first line of the comment a reply answers",
          })`Replying to ${{ author: reply.author }}: ${{ preview: reply.preview }}`}
        </AppText>
      )}
      <Field
        label={label}
        hint={
          editable
            ? gt`Markdown is supported.`
            : gt`Markdown is supported. Comments cannot be edited afterwards.`
        }
      >
        <AppTextInput
          accessibilityLabel={label}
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
