# Foredeck lead workflow

How the t3code project runs as a lead: Work holds the tickets, Factory delivers them, and agent
reviewers check each pull request. Factory's settings are described in
[Factory](../user/factory.md); this page keeps the project-specific text those settings take.

## Which tickets go to Factory

Queue an item for Factory, with the `autopilot` label, only when all of these hold:

- **One area.** It changes one of server, web or mobile. A contract or shared model the others
  need goes in its own item first.
- **At most five behaviors.** Larger items are split with **Break down** before any is queued.
- **Clear criteria.** A reviewer could check each behavior from the item alone, without asking
  what you meant.

Keep the rest with people: design-heavy work (new layouts, flows or visual direction),
cross-area changes that do not split cleanly, and items whose scope is still unclear. Settle the
scope first; an item that meets the rule afterwards can be queued.

## Weekly routine

Once a week, in this order:

1. **Clear what came back.** [Act on the result](../user/work.md#when-work-on-an-item-ends) of
   each delivery that ended or blocked, so no item waits on you before the new ones.
2. **Break down epics.** For each epic or item too large for the rule above, choose **Break
   down** in its **Start**, edit the proposed items until each has clear criteria, and create
   them. Created items do not inherit the `autopilot` label.
3. **Queue only what passes.** Choose **Queue** on each item that meets
   [Which tickets go to Factory](#which-tickets-go-to-factory). Leave the rest unqueued, with a
   note on what is unclear or who owns it.

## Daily routine

Once a day, in this order:

1. **Clear Needs you.** Open Work and work down the project's **Needs you** group
   ([Work](../user/work.md)): answer the threads waiting on you, and
   [act on the result](../user/work.md#when-work-on-an-item-ends) of each run or delivery that
   finished, failed or stopped. For a blocked or stopped delivery, read its reason in the item's
   Factory section and resume, fix what it names first, or cancel
   ([When a delivery needs you](../user/factory.md#when-a-delivery-needs-you)).
2. **Review Factory pull requests.** Open **Factory** in the sidebar and take each delivery whose
   pull request waits for your merge. Check the pull request description's criteria against the
   item, read the diff and the reviewers' findings, then merge it. If it falls short, sharpen the
   item's criteria, close the pull request and queue the item again
   ([When the pull request merges or closes](../user/factory.md#when-the-pull-request-merges-or-closes)).

The aim is a **Needs you** group that stays near empty, so new deliveries never queue behind you.

## Monthly check

Once a month, look back over the items Factory delivered since the last check. The **Factory**
view lists only the last 24 hours, so read each item's Factory section in Work instead
([Follow a delivery](../user/factory.md#follow-a-delivery)):

- **Cost per delivery.** Open **Details**: its timeline gives the tokens each step used and the
  repair rounds the delivery spent. Note the total tokens and rounds per delivery.
- **How often deliveries block.** Count the deliveries that blocked at least once, and where:
  the timeline names the stage, and Factory left a comment on the item each time. Divide by the
  deliveries in the month.

Then adjust the project's settings under **Factory**: **Limits**, **Role models** and
**High-risk effort** ([Before you start](../user/factory.md#before-you-start)):

- **Raise** the round limits when deliveries block only because they ran out of rounds and the
  last round was close to passing.
- **Lower** them when deliveries that use their last rounds still block, or a few deliveries
  account for most of the tokens; fix the items or the rule above instead of paying for more
  rounds.
- **Lower deliveries at once** while two or more block for the same reason at the same stage;
  raise it again once a month passes without that.
- **Lower** **High-risk effort** or the reviewer's model when cost rises but the block rate does
  not fall.

## Pipeline reviewers

Factory runs up to five reviewers of your own after verify, each a read-only agent judging the
verified commit under the built-in review rules plus its instructions
([Pipeline](../user/factory.md)). Paste each block below into a reviewer's **Instructions**.

To add them: open the project's settings, then **Factory**. Under **Pipeline**, choose **Add
reviewer**, set **Name** to `Security` and paste the first block into **Instructions**; choose
**Add reviewer** again, set **Name** to `Architecture` and paste the second block. Leave **Model**
on the default unless you want another one, then **Save**. Each reviewer runs on every delivery,
and a blocking finding from either sends the author a repair round.

### Security

```text
Review this commit against SECURITY.md only; read it and the internal doc it names for the area first.
Block when the change lets any principal cross one of its boundaries:
- a route, socket or pairing credential granting access without a valid credential, or redeemable twice;
- an RPC, HTTP route or MCP tool running without its declared scope, a grant widened, an mcp-client session off /mcp, or a read-only MCP grant calling a write tool;
- an agent, MCP client or peer link acting above its runtime mode, linkOrigin, T3-Mode-Limit or managed policy;
- a guest token reading another thread, doing more than propose messages, or outliving its share;
- a revoked session, device key, pairing link or peer link that still works;
- a token or secret reaching logs, traces, telemetry, the relay, socket URLs, the access read model or error messages, or sent to an unverified address or over plain HTTP after HTTPS pairing;
- previews, endpoint discovery or webhooks reaching arbitrary hosts, or another process or the relay impersonating an environment;
- untrusted content (previews, HTML renders, file previews, agent output, Markdown) running script in the app origin or reaching preload, IPC or Node;
- filesystem writes escaping workspace path rules, or a webhook starting another task, skipping a required signature, or its content treated as trusted.
Name the actor, what it already holds, and the line that lets it cross; rate severity by that precondition.
Ignore everything SECURITY.md lists as intended: what a full-scope session, terminal:operate or orchestration:operate can already do, filesystem:read covering the whole OS account, plain HTTP on a LAN, access-control-allow-origin *, remote images in Markdown, the owner's own configuration, an attacker already running as the same OS user, and dev-only auth.
Also ignore style, naming, tests, performance and architecture; other reviews own them.
```

### Architecture

```text
Review this commit against AGENTS.md (Taste, Where code lives, Hit every surface) and docs/operations/foredeck-development.md (Enforced fd boundary).
Block on:
- fork code in apps/, packages/, infra/ or native/ outside the owning workspace's src/fd/<feature>/ (or packages/fd-<capability>), unless scripts/fd/integration-files.json lists that exact path with a reason that explains the edit;
- an import of another fd feature's private files instead of its index entry point, a global fd barrel, upstream code moved into fd, or an fd package importing an app;
- a wire change made outside packages/contracts, or one that breaks old clients or servers that lack the new field or capability;
- server features not built as Effect services (Effect.fn("Service.operation")) with thin HTTP, RPC or MCP handlers; I/O or decisions leaking into the pure orchestrator;
- client mutations not using createEnvironmentRpcCommand, a protected method missing from CLIENT_GUARDED_RPC_SCOPES, UI not gated by permissionAtom, or raw RPC clients outside rpc/;
- a user-triggered capability implemented only inline in a handler or component, not as a service method MCP tools and scheduled tasks can reach;
- a way in with no way out or no way to see it (snooze without unsnooze, close without reopen);
- any, a restyled apps/web/src/components/ui export, a React effect that syncs derived state without its oxlint reason, or a continuously repainting animation;
- a parallel implementation of a subsystem upstream already owns, or upstream renames, moves or formatting churn the task does not need.
Ignore security (the Security reviewer owns it), formatting and lint the checks already enforce, naming taste, English-only strings, missing screenshots, and untouched pre-existing code.
```
