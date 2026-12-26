import { useGT } from "gt-react-native";

import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";

/** A run not on screen yet: loading says so, a failed read offers to read it again. */
export function WorkflowRunUnloaded(props: {
  readonly error: string | null;
  readonly isPending: boolean;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  return (
    <EmptyState
      variant="plain"
      title={props.error === null ? gt`Loading the run…` : gt`Could not load the run`}
      detail={props.error ?? gt`One moment.`}
      action={
        props.error === null ? undefined : (
          <Button
            label={gt`Try again`}
            tone="secondary"
            loading={props.isPending}
            onPress={props.onRetry}
          />
        )
      }
    />
  );
}
