# T3 Connect

Foredeck has no T3 Connect. The server holds no relay link, CLI account sign-in, managed tunnel,
reachability probe or agent activity publishing. Devices reach a host by [direct pairing](./04_environment-auth.md)
over a LAN or Tailscale ([remote architecture](./05_remote.md)). `infra/relay` stays in the tree to
keep upstream updates cheap, but Foredeck never deploys it.

Constraints a maintainer could get wrong:

- **Contracts keep the relay and connect routes.** `infra/relay` and the shared client code still
  use them, so removing them would fork far more than the server. The server answers every
  `connect` route with 403 from [`fd/no-connect`](../../apps/server/src/fd/no-connect/index.ts),
  and the WebSocket relay-client and guest-share methods report the feature as unavailable.
- **Earlier links are inert.** Secrets an earlier link wrote stay in the secret store and are never
  read, so such a host starts cleanly and makes no relay request.
- **Guest links are gone, their data is not.** The server serves no guest routes, but stored guest
  share events still decode.
- **Webhooks are direct only.** Scheduled-task and workflow webhooks have no relay URL and no
  offline holding; senders must reach the host's own address.
- **Builds carry no relay or Clerk values.** [`public-config.ts`](../../scripts/lib/public-config.ts)
  drops them even when `.env` sets them.
