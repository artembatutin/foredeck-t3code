import type { ProviderInstanceEnvironment } from "@t3tools/contracts/providerInstance";

/** An instance uses its configured API key or native sign-in, never the host's ambient key. */
export const prepareDevinEnvironment = (
  environment: NodeJS.ProcessEnv,
  configured: ProviderInstanceEnvironment,
): NodeJS.ProcessEnv =>
  configured.some((variable) => variable.name === "WINDSURF_API_KEY")
    ? environment
    : { ...environment, WINDSURF_API_KEY: undefined };
