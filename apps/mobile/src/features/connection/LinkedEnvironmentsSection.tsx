import { useGT, plural, part, mSource as m } from "gt-react-native";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { peerLinkHealth } from "@t3tools/client-runtime/state/peerLinks";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useFocusEffect } from "@react-navigation/native";
import { AuthAccessReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { useCallback, useContext, useState } from "react";
import { AppState, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { useEnvironmentServerConfig } from "../../state/entities";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";

export function LinkedEnvironmentsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const config = useEnvironmentServerConfig(props.environmentId);
  const canRead = useEnvironmentScope(props.environmentId, AuthAccessReadScope);
  const supported = canRead && offersLinkedEnvironments(config);
  const listAtom = supported
    ? peerLinkEnvironment.list({ environmentId: props.environmentId, input: {} })
    : null;
  const links = useEnvironmentQuery(listAtom);
  const registry = useContext(RegistryContext);
  // Links change outside this client, and the shared list only revalidates when built, so
  // showing the screen and bringing the app back ask again.
  useFocusEffect(
    useCallback(() => {
      if (listAtom === null) return;
      const askAgain = () => {
        if (!registry.get(listAtom).waiting) registry.refresh(listAtom);
      };
      askAgain();
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") askAgain();
      });
      return () => subscription.remove();
    }, [listAtom, registry]),
  );
  const canUnlink = useAtomValue(peerLinkEnvironment.unlink.permissionAtom(props.environmentId));
  const [nowMs, setNowMs] = useState(Date.now);
  const hasLinks = supported && (links.data?.links.length ?? 0) > 0;
  useFocusEffect(
    useCallback(() => {
      if (!hasLinks) return;
      const updateNow = () => setNowMs(Date.now());
      updateNow();
      const timer = setInterval(updateNow, 60_000);
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") updateNow();
      });
      return () => {
        clearInterval(timer);
        subscription.remove();
      };
    }, [hasLinks]),
  );
  if (!supported || (!links.error && !hasLinks)) return null;
  const now = DateTime.makeUnsafe(nowMs);
  return (
    <View className="mt-5 gap-3">
      <SettingsSection title={gt`Linked from ${{ environment: props.environmentLabel }}`}>
        {links.error ? (
          <View className="items-start gap-2 p-4">
            <View className="gap-0.5">
              <Text className="text-base font-t3-bold text-foreground">
                {gt`Could not load linked environments`}
              </Text>
              <Text className="text-xs text-danger-foreground">{links.error}</Text>
            </View>
            <Button
              label={gt`Try again`}
              size="compact"
              disabled={links.isPending}
              onPress={links.refresh}
            />
          </View>
        ) : null}
        {(links.data?.links ?? []).map((link) => {
          const health = peerLinkHealth(link, now);
          const status =
            health.kind === "expired"
              ? gt`Expired. Link it again with a new pairing code.`
              : health.kind === "unreachable"
                ? (health.detail ?? gt`Not answering right now.`)
                : health.kind === "failing"
                  ? health.detail
                  : health.expiresInDays !== null
                    ? gt`${plural(
                        { count: health.expiresInDays },
                        {
                          one: part`Expires in ${{ count: health.expiresInDays }} day`,
                          other: part`Expires in ${{ count: health.expiresInDays }} days`,
                        },
                      )}`
                    : gt`Reachable`;
          return (
            <View key={link.environmentId} className="gap-0.5 p-4">
              <Text className="text-base font-t3-bold text-foreground">{link.label}</Text>
              <Text
                className={
                  health.kind === "reachable" && health.expiresInDays === null
                    ? "text-xs text-foreground-muted"
                    : "text-xs text-danger-foreground"
                }
                numberOfLines={2}
              >
                {status}
              </Text>
              {canUnlink ? (
                <View className="mt-2 items-start">
                  <ForgetLinkButton environmentId={props.environmentId} link={link} />
                </View>
              ) : null}
            </View>
          );
        })}
      </SettingsSection>
    </View>
  );
}

/** Asks, then ends the link here and, if it answers, the session on the other machine. */
function ForgetLinkButton(props: {
  readonly environmentId: EnvironmentId;
  readonly link: { readonly environmentId: EnvironmentId; readonly label: string };
}) {
  const gt = useGT();
  const unlink = useAtomCommand(peerLinkEnvironment.unlink);
  const [busy, setBusy] = useState(false);
  const { label } = props.link;
  const forget = async () => {
    setBusy(true);
    const result = await unlink({
      environmentId: props.environmentId,
      input: { environmentId: props.link.environmentId },
    });
    setBusy(false);
    if (result._tag === "Success") {
      if (result.value.removed && result.value.endedThere !== true) {
        Dialog.alert(
          gt`${{ label }} did not answer`,
          gt`Revoke "T3 Code · …" in ${{ label }}'s Sharing & access to end the session there too.`,
        );
      }
    } else if (!isAtomCommandInterrupted(result)) {
      Dialog.alert(
        gt`Could not forget the link`,
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
      );
    }
  };
  return (
    <Button
      label={busy ? gt`Forgetting…` : gt`Forget`}
      tone="danger"
      size="compact"
      disabled={busy}
      onPress={() =>
        Dialog.alert(
          gt`Forget ${{ label }}?`,
          gt`Agents here stop working there, and their session on ${{ label }} ends too if it answers.`,
          [
            { text: gt`Cancel`, style: "cancel" },
            { text: gt`Forget`, style: "destructive", onPress: () => void forget() },
          ],
        )
      }
    />
  );
}
