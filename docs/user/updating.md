# Updating T3 Code

T3 Code clients and servers can run on different machines and must share a compatible orchestration protocol.

Foredeck asks neither the upstream release feeds nor npm about updates, from any client. The desktop app ships with no update feed, so it never checks for, offers or downloads an update, and it has no update track. `t3 update` downloads nothing and says so. To update the app or a server, reinstall Foredeck from its own repository on that machine.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once T3 Code starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.
- Updating from V1? Read [Threads from older T3 Code versions](./thread-migration.md).

## Update a connected server manually

| Situation                           | Action                                                               |
| ----------------------------------- | -------------------------------------------------------------------- |
| Desktop server                      | Reinstall Foredeck from its own repository on that machine.          |
| Background service / installed `t3` | Reinstall from Foredeck's repository, then run `t3 service restart`. |

## Update providers

Open **Settings → Providers** and click **Update now** on individual providers or **Update all** across connected environments. Running chats keep using their current CLI until they end; new sessions and model catalogs refresh automatically. (Provider update checks in **Settings → Maintenance** must be enabled to fetch model catalog updates.)

## Mobile updates

- Update providers of connected environments from **Settings → Environments** on mobile. The mobile app does not check for T3 Code releases; reinstall Foredeck on the environment's machine to update it.
- The mobile app never updates itself over the air; it runs the build it was installed with. To update it, install a newer build of Foredeck's mobile app.

## Troubleshooting

- **Version mismatch**: Reinstall Foredeck on whichever side (app or server) the connection notice names.
- **Desktop won't start**: Reinstall Foredeck from its own repository, or use **Copy details** in the recovery window for a bug report.
