import { useAtomValue } from "@effect/atom-react";
import { factoryCreateFinish } from "@t3tools/client-runtime/fd/factory";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import { msg, useGT } from "gt-react";

import { m } from "../../i18n/messages";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { type CreateWorkItemAction, useWorkToasts } from "../work-management";
import { useFactoryStart, useRequestFactoryStartDialog } from "./hooks";
import { factoryEnvironment } from "./state";

/**
 * Factory's second way to finish Work's New item dialog: "Create and queue" adds the queue label
 * in the one create call where the project starts deliveries by itself, "Create and deliver"
 * starts a delivery of the new item as Deliver does, opening its Start dialog when setup is missing.
 * Work's route passes it in.
 */
export const FactoryCreateAction: CreateWorkItemAction = ({
  environmentId,
  projectId,
  source,
  children,
}) => {
  const gt = useGT();
  const toasts = useWorkToasts();
  const supported = useAtomValue(factoryEnvironment.supported(environmentId));
  const connected = useConnectedEnvironmentIds().some((id) => id === environmentId);
  const startPermitted = useAtomValue(factoryEnvironment.start.permissionAtom(environmentId));
  const settings = useEnvironmentQuery(
    supported ? factoryEnvironment.settings({ environmentId, input: { projectId } }) : null,
  );
  const start = useFactoryStart();
  const openStartDialog = useRequestFactoryStartDialog();
  const finish = factoryCreateFinish({
    supported,
    connected,
    startPermitted,
    labelsAllowed: source.capabilities.fields.includes("labels"),
    settings: settings.data,
  });
  if (finish === "none") return children(null);
  if (finish === "queue") {
    return children({
      label: gt({
        context: "button that creates a work item queued for Factory",
      })`Create and queue`,
      labels: [FACTORY_AUTOPILOT_LABEL],
    });
  }
  return children({
    label: gt({
      context: "button that creates a work item and starts its Factory delivery",
    })`Create and deliver`,
    labels: [],
    afterCreate: async (item) => {
      const target = { environmentId, projectId, itemRef: item.ref };
      const failure = await start(target);
      if (failure === null) return;
      // The new item opens either way; its Start dialog asks for missing setup in place.
      if (failure.needsSetup) return openStartDialog(target);
      toasts.add({
        type: "error",
        title: m(msg`Could not deliver ${{ item: item.key }}`),
        description: failure.message,
      });
    },
  });
};
