import { useAtomValue } from "@effect/atom-react";
import { factoryCreateFinish } from "@t3tools/client-runtime/fd/factory";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import { msg, useGT } from "gt-react";

import { toastManager } from "../../components/ui/toast";
import { m } from "../../i18n/messages";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import type { CreateWorkItemAction } from "../work-management";
import { useFactoryStart } from "./hooks";
import { factoryEnvironment } from "./state";

/**
 * Factory's second way to finish Work's New item dialog: "Create and queue" adds the queue label
 * in the one create call where the project starts deliveries by itself, "Create and deliver"
 * starts a delivery of the new item as Deliver does. Work's route passes it in.
 */
export const FactoryCreateAction: CreateWorkItemAction = ({
  environmentId,
  projectId,
  source,
  children,
}) => {
  const gt = useGT();
  const supported = useAtomValue(factoryEnvironment.supported(environmentId));
  const connected = useConnectedEnvironmentIds().some((id) => id === environmentId);
  const startPermitted = useAtomValue(factoryEnvironment.start.permissionAtom(environmentId));
  const settings = useEnvironmentQuery(
    supported ? factoryEnvironment.settings({ environmentId, input: { projectId } }) : null,
  );
  const start = useFactoryStart();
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
      const failure = await start({ environmentId, projectId, itemRef: item.ref });
      // The new item opens either way; a refusal, setup included, is said beside it.
      if (failure === null) return;
      toastManager.add({
        type: "error",
        title: m(msg`Could not deliver ${{ item: item.key }}`),
        description: failure.message,
      });
    },
  });
};
