import { useAtomValue } from "@effect/atom-react";
import {
  canRemoveRoute,
  type ConnectionRoute,
  connectionRouteAddress,
  connectionRouteId,
  connectionRouteLabelText,
  connectionRoutes,
  isLearned,
} from "@t3tools/client-runtime/connection";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { isProviderCheckPending } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationReadScope, AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";
import { useRef, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { environmentCatalog, environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ActionRow, Note, TextBlock } from "./controls.tsx";

function failureText(
  result: AtomCommandResult<unknown, unknown>,
  resolve: MessageResolver,
): string | null {
  if (result._tag === "Success") return null;
  const failure = squashAtomCommandFailure(result);
  return failure instanceof Error
    ? (errorDisplayMessage(failure, resolve) ?? failure.message)
    : resolve(msg("The action could not be completed. Try again."));
}

/** The saved routes in the order the client tries them, reorderable and removable. */
export function RoutesSection(props: { readonly environmentId: EnvironmentId }) {
  const theme = useTheme();
  const m = useMessages();
  const entry = useAtomValue(environmentCatalog.catalogValueAtom).entries.get(props.environmentId);
  const prepared = useAtomValue(
    environmentSession.preparedConnectionValueAtom(props.environmentId),
  );
  const presentation = useAtomValue(environmentPresentations.presentationAtom(props.environmentId));
  const [armed, setArmed] = useState<string | null>(null);
  if (entry === undefined) return null;
  const routes = connectionRoutes(entry);
  const ids = routes.map((route) => connectionRouteId(route.target));
  const armedRoute = routes.find((route) => connectionRouteId(route.target) === armed);
  if (armed !== null && (armedRoute === undefined || !canRemoveRoute(routes, armedRoute))) {
    setArmed(null);
  }
  const connected = presentation?.connection.phase === "connected";
  const activeId =
    connected && Option.isSome(prepared) ? connectionRouteId(prepared.value.target) : null;
  const refused = new Set(presentation?.refusedRouteIds ?? []);

  const move = (from: number, to: number) => {
    if (to < 0 || to >= ids.length) return;
    const next = [...ids];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved!);
    void runAtomCommand(appAtomRegistry, environmentCatalog.reorderRoutes, {
      environmentId: props.environmentId,
      routeIds: next,
    });
  };
  const remove = (route: ConnectionRoute) =>
    void runAtomCommand(appAtomRegistry, environmentCatalog.removeRoute, {
      environmentId: props.environmentId,
      routeId: connectionRouteId(route.target),
    });

  const arrow = (name: string, enabled: boolean, onPress: () => void) => (
    <Pressable onPress={enabled ? onPress : () => undefined} layout={{ padding: 6 }}>
      <Icon name={name} size={15} color={enabled ? theme.muted : theme.tertiary} />
    </Pressable>
  );

  return (
    <GroupedSection
      title={m(msg("Routes"))}
      footer={m(
        msg(
          "Tried in this order. Add a route by pairing this environment again with a link from another network.",
        ),
      )}
    >
      {routes.map((route, index) => {
        const id = ids[index]!;
        const status =
          id === activeId
            ? m(msg("In use"))
            : refused.has(id)
              ? m(msg("Sign-in refused"))
              : undefined;
        const origin = isLearned(route) ? m(msg("found automatically")) : undefined;
        const subtitle = [connectionRouteAddress(route), origin, status]
          .filter(Boolean)
          .join(" · ");
        return (
          <GroupedRow
            key={id}
            title={connectionRouteLabelText(route, m)}
            {...(subtitle === "" ? {} : { subtitle })}
            accessory={
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                {arrow("chevron.up", index > 0, () => move(index, index - 1))}
                {arrow("chevron.down", index < routes.length - 1, () => move(index, index + 1))}
                {canRemoveRoute(routes, route) ? (
                  <Pressable
                    onPress={() => {
                      if (armed === id) {
                        setArmed(null);
                        remove(route);
                      } else setArmed(id);
                    }}
                    layout={{ padding: 6 }}
                  >
                    {armed === id ? (
                      <Text fontSize={15} color={theme.danger}>
                        {m(msg("Remove"))}
                      </Text>
                    ) : (
                      <Icon name="minus.circle" size={17} color={theme.danger} />
                    )}
                  </Pressable>
                ) : null}
              </View>
            }
          />
        );
      })}
    </GroupedSection>
  );
}

/** The version on the environment. Foredeck looks up no releases; it is updated by reinstalling. */
export function ServerVersionSection(props: {
  readonly environmentId: EnvironmentId;
  readonly outdated: boolean;
}) {
  const m = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const version = config?.environment.serverVersion ?? null;
  const managedPolicy = config?.managedPolicy;
  const supportUrl = managedPolicy?.supportUrl;
  return (
    <GroupedSection title="Foredeck">
      <TextBlock
        title={version === null ? m(msg("Update required")) : m(msg`Version ${{ version }}`)}
        lines={[
          managedPolicy === undefined
            ? undefined
            : m(msg`Managed by ${{ organization: managedPolicy.organization }}.`),
          props.outdated
            ? m(msg`This app needs a newer version of ${{ product: "Foredeck" }} on this machine.`)
            : undefined,
          m(
            msg(
              "Foredeck does not check for or download updates. Update it by reinstalling from its own repository.",
            ),
          ),
        ]}
      />
      {supportUrl === undefined ? null : (
        <ActionRow
          icon="questionmark.bubble"
          title={m(msg`Get help from ${{ organization: managedPolicy?.organization ?? "" }}`)}
          onPress={() => openUrl(supportUrl)}
        />
      )}
    </GroupedSection>
  );
}

function canUpdateProvider(provider: ServerProvider) {
  const compatibility = provider.compatibilityAdvisory?.latestVersionStatus;
  return (
    provider.installed &&
    provider.availability !== "unavailable" &&
    provider.versionAdvisory?.status === "behind_latest" &&
    provider.versionAdvisory.canUpdate &&
    provider.versionAdvisory.latestVersion !== null &&
    compatibility !== "broken" &&
    compatibility !== "unsupported" &&
    provider.updateState?.status !== "running" &&
    provider.updateState?.status !== "queued"
  );
}

const PROVIDER_UPDATE_LABELS = {
  idle: undefined,
  queued: msg("Update queued"),
  running: msg("Update running"),
  succeeded: msg("Update succeeded"),
  failed: msg("Update failed"),
  unchanged: msg("Update unchanged"),
} as const;

/** Each enabled provider's version, with refresh and in-place updates. */
export function ProvidersSection(props: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const canRead = useEnvironmentScope(props.environmentId, AuthOrchestrationReadScope);
  const canManage = useEnvironmentScope(props.environmentId, AuthProvidersManageScope);
  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const [updatingProviders, setUpdatingProviders] = useState<
    ReadonlySet<ServerProvider["instanceId"]>
  >(() => new Set());
  const updatingProvidersRef = useRef(new Set<ServerProvider["instanceId"]>());
  const [error, setError] = useState<string | null>(null);
  if (config === null) return null;
  const providerBusy = config.providers.some(
    (provider) =>
      provider.updateState?.status === "running" || provider.updateState?.status === "queued",
  );
  const runRefresh = async () => {
    if (refreshingRef.current || providerBusy || updatingProvidersRef.current.size > 0) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setError(null);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.refreshProviders, {
      environmentId: props.environmentId,
      input: { refreshModels: true, reloadSecrets: true },
    });
    refreshingRef.current = false;
    setRefreshing(false);
    setError(failureText(result, mNow));
  };
  // Provider updates run concurrently on the server; only environment-wide refresh waits for them.
  const runProviderUpdate = (provider: ServerProvider) => {
    const instanceId = provider.instanceId;
    if (refreshingRef.current || updatingProvidersRef.current.has(instanceId) || !canManage) return;
    updatingProvidersRef.current.add(instanceId);
    setUpdatingProviders((previous) => new Set(previous).add(instanceId));
    setError(null);
    void runAtomCommand(appAtomRegistry, serverEnvironment.updateProvider, {
      environmentId: props.environmentId,
      input: { provider: provider.driver, instanceId },
    }).then((result) => {
      updatingProvidersRef.current.delete(instanceId);
      setUpdatingProviders((previous) => {
        const next = new Set(previous);
        next.delete(instanceId);
        return next;
      });
      setError(failureText(result, mNow));
    });
  };

  return (
    <GroupedSection title={m(msg("Providers"))}>
      <ActionRow
        icon="arrow.clockwise"
        title={m(msg("Refresh providers"))}
        busyTitle={m(msg("Refreshing…"))}
        busy={refreshing}
        disabled={!canRead || refreshing || providerBusy || updatingProviders.size > 0}
        onPress={() => void runRefresh()}
      />
      {config.providers
        .filter((provider) => provider.enabled)
        .map((provider) => {
          const name = provider.displayName ?? provider.driver;
          const installed = provider.installed
            ? (provider.version ?? m(msg("Version unknown")))
            : provider.driver !== "acpRegistry" && isProviderCheckPending(provider)
              ? m(msg("Checking…"))
              : m(msg("Not installed"));
          const latest = provider.versionAdvisory?.latestVersion;
          const update = provider.updateState;
          const providerUpdating = updatingProviders.has(provider.instanceId);
          return (
            <View key={provider.instanceId}>
              <TextBlock
                title={name}
                lines={[
                  latest == null
                    ? installed
                    : m(msg`${{ version: installed }} · Latest ${{ latest }}`),
                  update === undefined || update.status === "idle"
                    ? undefined
                    : (update.message ?? m(PROVIDER_UPDATE_LABELS[update.status])),
                  provider.compatibilityAdvisory?.message,
                  provider.unavailableReason ?? provider.message,
                  provider.versionAdvisory?.status === "behind_latest" &&
                  !provider.versionAdvisory.canUpdate
                    ? m(msg("Update this provider on the environment's machine."))
                    : undefined,
                ]}
              />
              {canUpdateProvider(provider) ? (
                <ActionRow
                  icon="arrow.up.circle"
                  title={m(msg`Update ${{ provider: name }}`)}
                  busy={providerUpdating}
                  disabled={!canManage || refreshing || providerUpdating}
                  onPress={() => runProviderUpdate(provider)}
                />
              ) : null}
            </View>
          );
        })}
      {error === null ? null : <Note tone="danger">{error}</Note>}
    </GroupedSection>
  );
}
