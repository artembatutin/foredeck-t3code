import { useAtomValue } from "@effect/atom-react";
import {
  factoryOtherModelChoices,
  factoryProjectProviders,
  type FactoryFleetRow,
} from "@t3tools/client-runtime/fd/factory";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { useServerConfigs } from "../../state/entities";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { factoryErrorText } from "./deliver";
import { factoryEnvironment } from "./state";

/**
 * Restarts a stage that waits for its model's usage limit on a model its owner picks, for this
 * delivery only, from the models the role picker offers the project. Factory never picks one itself.
 */
export function FactoryRunOnModelDialog({
  row,
  open,
  onOpenChange,
  onError,
}: {
  row: FactoryFleetRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onError: (error: string | null) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, deliveryId, projectId, limitedModel } = row;
  const providers = factoryProjectProviders(
    useAtomValue(providersIgnoringCheckedAtAtom(environmentId)),
    useServerConfigs().get(environmentId)?.settings,
    projectId,
  );
  const runOnModel = useAtomCommand(factoryEnvironment.runOnModel);
  const [chosen, setChosen] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const options =
    limitedModel === undefined ? [] : factoryOtherModelChoices(providers, limitedModel, messages);
  const selected = options.find((option) => option.value === chosen);

  const run = async () => {
    if (selected === undefined) return;
    setRunning(true);
    onError(null);
    const result = await runOnModel({
      environmentId,
      input: { deliveryId, modelSelection: selected.selection },
    });
    setRunning(false);
    onOpenChange(false);
    if (result._tag === "Failure") onError(factoryErrorText(result.cause));
  };

  return (
    <AlertDialog open={open && limitedModel !== undefined} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>
              Run <Var>{row.itemKey ?? row.title}</Var> on another model?
            </T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>
              Its stage restarts now on the model you pick, for this delivery only. The project's
              settings stay as they are.
            </T>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="px-6 pb-6">
          {options.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              <T>This environment offers no other model.</T>
            </p>
          ) : (
            <Select value={chosen ?? ""} onValueChange={(value) => setChosen(value as string)}>
              <SelectTrigger aria-label={gt`Model`} size="sm">
                <SelectValue>{selected?.label ?? gt`Choose a model`}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          )}
        </div>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button size="sm" variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button size="sm" disabled={selected === undefined || running} onClick={() => void run()}>
            {running ? gt`Starting…` : gt`Run on this model`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
