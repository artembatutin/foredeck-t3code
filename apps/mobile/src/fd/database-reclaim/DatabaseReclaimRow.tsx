import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  databaseReclaimMinutes,
  type DatabaseStorageStatus,
  type EnvironmentId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Alert } from "react-native";

import { ListActionRow } from "../../components/ui/ListActionRow";
import { m } from "../../i18n/messages";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

const reclaimPermissionsAtom = Atom.family((key: string) =>
  Atom.make((get) =>
    key === ""
      ? []
      : (key.split("\n") as EnvironmentId[]).map((environmentId) =>
          get(serverEnvironment.reclaimDatabaseSpace.permissionAtom(environmentId)),
        ),
  ).pipe(Atom.withLabel(`mobile-database-reclaim-permissions:${key}`)),
);

/** Whether each machine can reclaim its space from here, in the order given. */
export function useDatabaseReclaimable(
  recommendations: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly status: DatabaseStorageStatus;
  }>,
): readonly boolean[] {
  const permissions = useAtomValue(
    reclaimPermissionsAtom(recommendations.map(({ environmentId }) => environmentId).join("\n")),
  );
  return recommendations.map(
    ({ status }, index) => status.canReclaim === true && permissions[index] === true,
  );
}

const formatGiB = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

/** Asks, then has the machine restart and rebuild its database. */
export function DatabaseReclaimRow({
  environmentId,
  label,
  status,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly status: DatabaseStorageStatus;
}) {
  const gt = useGT();
  const reclaim = useAtomCommand(serverEnvironment.reclaimDatabaseSpace);
  const [running, setRunning] = useState(false);
  const [requested, setRequested] = useState(false);
  // The server clears the last failure before it accepts; a new one ends the restart.
  const busy = running || (requested && status.reclaimFailure === undefined);
  const minutes = databaseReclaimMinutes(status);
  const size = formatGiB(status.reclaimableBytes);

  const start = async () => {
    setRunning(true);
    const result = await reclaim({ environmentId, input: {} });
    setRunning(false);
    if (result._tag === "Success") {
      setRequested(true);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    Alert.alert(
      gt`Could not reclaim space on ${{ environment: label }}`,
      thrownErrorMessage(error, m) ?? gt`An error occurred.`,
    );
  };

  const confirm = () =>
    Alert.alert(
      gt`Reclaim ${{ size }} GiB on ${{ environment: label }}?`,
      gt`The server on ${{ environment: label }} stops, rebuilds its database and starts again. It is offline for about ${{ minutes }} min. Running agents stop when it restarts.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Restart and reclaim`, onPress: () => void start() },
      ],
    );

  return (
    <ListActionRow
      icon="arrow.clockwise"
      label={gt`Reclaim on ${{ environment: label }}`}
      description={
        busy
          ? gt`Restarting…`
          : status.reclaimFailure === undefined
            ? gt`Restarts the server there. It is offline for about ${{ minutes }} min.`
            : gt`The last attempt failed: ${{ reason: status.reclaimFailure }}`
      }
      detail={gt`${{ size }} GiB`}
      loading={busy}
      onPress={confirm}
    />
  );
}
