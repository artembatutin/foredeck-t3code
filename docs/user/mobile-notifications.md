# Mobile notifications

The Foredeck mobile app shows agent activity while it is open and connected to your machines. It sends no alerts while it is closed.

## While the app is open

- Threads that are waiting for your approval or input show that state in the thread list and on the thread, as soon as the host reports it.
- The app reaches your machines by pairing alone, over your local network or Tailscale. See [Remote access](./remote-access.md#pair-over-a-lan-or-private-network).

## While the app is closed

- No push alerts, Live Activities or Android Live Updates arrive. The phone registers no push token or device id with any relay or push service, so nothing can reach it while the app is closed.
- There is no Agent Activity widget, since only the relay could update it. The **Subscription usage** widget keeps showing the quotas the app last read from your connected machines.

Open the app to catch up on threads that finished or need you while it was closed.
