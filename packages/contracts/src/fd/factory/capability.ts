import * as Schema from "effect/Schema";

// A major version change is incompatible; additive behavior arrives as a new optional field.
const FACTORY_VERSION = 1;

/** The Factory a server advertises. Fields a newer server adds are ignored by this build. */
export const FactoryCapability = Schema.Struct({
  version: Schema.Int,
  /**
   * The plan gate's owner actions (`factory.plan.*`) and the pending plan on delivery snapshots.
   * Absent from servers from before planning, which serve neither.
   */
  planning: Schema.optionalKey(Schema.Boolean),
  /**
   * Discovering and validating verify and setup commands (`factory.commands.*`). Absent from servers
   * from before them, where the settings form offers only its editor.
   */
  commandSetup: Schema.optionalKey(Schema.Boolean),
  /**
   * Storing a project's pipeline (`pipeline` in its settings) and running deliveries under it.
   * Absent from servers from before it, which drop the key, so a client offers no pipeline editor.
   */
  pipeline: Schema.optionalKey(Schema.Boolean),
  /**
   * The answer of a project's last automatic start (`factory.next.status`). Absent from servers from
   * before it, where a client shows no reason for waiting.
   */
  nextStatus: Schema.optionalKey(Schema.Boolean),
  /**
   * The deliveries that ended since a time (`factory.deliveries.finished`). Absent from servers
   * from before it, where a client lists nothing finished.
   */
  finished: Schema.optionalKey(Schema.Boolean),
});
export type FactoryCapability = typeof FactoryCapability.Type;

export interface FactorySupport {
  readonly version: typeof FACTORY_VERSION;
  /** Whether the server serves the plan gate; a client offers no plan action when it does not. */
  readonly planning: boolean;
  /** Whether the server discovers and validates commands; a client offers neither when not. */
  readonly commandSetup: boolean;
  /** Whether the server stores and runs a project's pipeline; a client hides its editor when not. */
  readonly pipeline: boolean;
  /** Whether the server answers what its last automatic start found; a client shows none when not. */
  readonly nextStatus: boolean;
  /** Whether the server lists the deliveries that ended since a time; a client lists none when not. */
  readonly finished: boolean;
}

/**
 * The Factory an environment advertises, or undefined when it advertises none or another major
 * version: a client hides Factory on such a server rather than call methods it may not serve.
 */
export function factorySupport(capabilities: {
  readonly factory?: FactoryCapability | undefined;
}): FactorySupport | undefined {
  const { factory } = capabilities;
  return factory?.version === FACTORY_VERSION
    ? {
        version: FACTORY_VERSION,
        planning: factory.planning === true,
        commandSetup: factory.commandSetup === true,
        pipeline: factory.pipeline === true,
        nextStatus: factory.nextStatus === true,
        finished: factory.finished === true,
      }
    : undefined;
}

/**
 * The capability this release's server advertises. It lives here, not in the server feature, so
 * the environment descriptor imports a constant rather than the whole Factory runtime.
 */
export const FACTORY_CAPABILITY: FactoryCapability = {
  version: FACTORY_VERSION,
  planning: true,
  commandSetup: true,
  pipeline: true,
  nextStatus: true,
  finished: true,
};
