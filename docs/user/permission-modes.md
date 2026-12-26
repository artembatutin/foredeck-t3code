# Permission modes

Permission modes control when an agent must ask for your approval before running commands or editing files. Set the mode per thread from the composer (`mod+shift+a` or the model picker's **Permissions** menu).

Configure the default for new threads in **Settings → Threads → New threads → Permissions** (default: **Full access**; projects can override). Administrators can cap available modes with a [managed policy](./managed-policy.md#permission-modes).

| Mode                  | Behavior                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------- |
| **Supervised**        | Requests approval for commands and file changes.                                          |
| **Auto-accept edits** | Approves file edits automatically; commands and other actions may still ask.              |
| **Auto**              | Uses the provider's automatic review to approve routine actions and ask about risky ones. |
| **Full access**       | Runs commands and edits without approval prompts.                                         |

Permission modes never stop an agent from asking clarifying questions. Subagent approval requests appear in the parent conversation with the subagent's name so you can approve without switching threads. Each request says why this mode did not already cover it, or that the provider gave no reason.

## What approving lasts for

You can choose only what the provider offers. **Approve** covers that one action. A session choice
covers the thread's provider session and ends with it, such as when the provider or server restarts.
An **always** choice is the provider's own, and how long it lasts is up to that provider. T3 Code
keeps no approval of its own for a project or a delivery, so a new permission always asks you, and
there is nothing to revoke later.

## When a host's policy refuses a mode

An administrator's policy on the provider's host can refuse a mode. Codex reports its policy, so a
mode it refuses is explained before anything is sent, with the modes it does allow and what each
means. Nothing changes until you choose one. Other providers do not report a policy, so a refusal
there shows only when the turn fails. Answering a question that would start a new turn waits the same
way: the question stays open, and you can still dismiss it. An answer the running turn is waiting for
goes through as usual. Factory refuses the same way, before launching a thread or sending a turn on
one: change the project's default permission mode for a launch or the thread's own for a turn, then
**Resume**, or review a reviewed delivery again. A turn that starts by itself, such as a wake from a
watched pull request, starts nothing while its mode is refused and runs the next time it is due after
you change the thread's mode. On a Factory delivery's thread it shows in **Pending actions**.

## Remembering T3 Code tool approvals

When Codex asks to run a built-in T3 Code tool, such as starting a delegate, choose **Always allow in this project** to remember your approval for that tool and Codex instance. New threads in the same project use the saved approval.

Open **Settings → Tools → Foredeck tools** to revoke an approval. On mobile, open **Settings → Threads → Foredeck tools**. **Reset all** clears the approvals shown by your current filters.

## Git push hooks below Full access

When an agent below **Full access** opens a PR using T3 Code's built-in pull request tool and the push would execute local Git hooks (`pre-push`, `reference-transaction`, or `hook.<name>.command`), T3 Code prompts you every time—naming the branch and hook files/commands—before pushing.

- Declining cancels the push. There is no "always allow" option, and Plan mode prompts too.
- Providers that can't show this prompt push without running hooks and inform the agent.
- Direct shell commands (`git push`, `gh pr create`) follow the provider's normal command approval rules instead.

## Provider differences

Providers enforce permissions differently, and some read-only actions proceed even in **Supervised**:

- **Auto-accept edits**: Varies most by provider; the composer's mode menu says what it covers for the selected one. On Codex it also lets commands run inside the sandbox and asks for what leaves it. Cursor sends no approval requests, so what its sandbox blocks does not run. On Claude it covers workspace edits and the simple file commands that go with them. On OpenCode and Pi it covers file edits and asks before commands.
- **Auto mode**: Supported by Codex, Claude, Grok Build, Antigravity (account-dependent; falls back to Supervised if unavailable), Muse Code, fx, and GitHub Copilot. Providers without an equivalent (including OpenCode) fall back to asking.
- **Claude**: In **Auto**, asks about actions its review leaves open (unavailable if disabled in Claude settings or by the model). In **Full access**, Claude's own settings can still require approval, and dangerous removals are blocked, as are PowerShell commands Claude can't check because they contain `using module`, `using assembly`, `#requires`, or `Import-DscResource`, which can load code. While an approval is pending, typing a reply declines it with feedback directly to that agent or subagent.
- **Codex**: In **Full access**, skips dangerous-command prompts, though managed network restrictions can still prompt unless commands were allowed for the session.
  Codex offers only the modes your organization's `requirements.toml` or device management allows. If it rules out `danger-full-access`, **Full access** is unavailable and a thread already set to it runs in **Supervised**; if it also rules out `read-only`, pick a mode Codex offers. This covers sandbox requirements only, not approval-policy requirements, and when Codex can't report its requirements every mode stays offered.
- **Grok Build**: Restricted modes enable the SDK sandbox where supported. See the [Windows permission limits](./providers-grok.md#capabilities-and-limits).
- **fx**: No **Auto-accept edits**; **Full access** requires fx 0.0.14+ (otherwise falls back to Supervised).
- **Muse Code**: No **Auto-accept edits** (falls back to Supervised).
- **Kiro**: Only **Supervised** and **Full access** (other modes fall back to Supervised). In Supervised, Kiro also asks you to review turn file changes; see [Kiro](./providers-kiro.md#permission-modes).
- **Antigravity**: May still send native approval prompts in **Full access**.
- **Devin**: Devin CLI commands run through Foredeck's terminals and follow the selected mode. Devin Cloud offers only **Full access** because its hosted workspace does not use the local permission system; selecting Cloud uses that mode even when the thread previously used another. See [Devin CLI and Cloud](./providers-devin.md).
- **GitHub Copilot**: In every mode, reads workspace files and runs commands it considers read-only without asking; see [GitHub Copilot](./providers-copilot.md#permission-modes).
- **ACP Registry agents**: T3 Code answers their approval requests according to the selected mode; see [ACP Registry permissions](./providers-acp.md#permissions-and-terminals).

See the [provider guides](./install.md#providers) for provider-specific setup and limits.
