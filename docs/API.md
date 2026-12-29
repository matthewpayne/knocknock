# knocknock API

## Create a key

Open **API keys → New key** in the private administrator portal. Choose a name and
application permissions. Copy the bearer key before closing the result. The page
also shows the full public API destination, including any custom port. If a key
was lost, revoke it and issue a replacement. Only the digest is stored.

For a [Knocknock companion](../firmware/esp32/README.md), **Add IoT device**
can issue a dedicated key and transfer it to a flashed board. Existing key
permissions, revocation and access rules apply to these renewals.

## Renew an address

Send `POST /api/v1/knock` over HTTPS through the public Traefik router to port 9000. Use the header `Authorization: Bearer <key>` with a 64-character hexadecimal key. No request body is required. The server uses the caller's address and the applications assigned to the key.

A successful request returns HTTP 200 with a JSON response like this example.

```json
{"expires":"2030-01-01T12:00:00.000Z","applications":["jellyfin"]}
```

For 401, check the key and its linked account permissions. For 403, check the emergency pause, network rules and proxy trust. For 429, wait for the failure window to expire. For 503, check storage and Docker DNS. Keep keys out of URLs and logs.

[Custom and Stealth responses](PORTALS.md#choose-how-the-knock-portal-responds-to-denied-visitors) apply to the public portal. They leave renewal and ForwardAuth status codes unchanged.

## Companion check-ins

Firmware 0.3.1 adds an optional `X-Knock-Device` request header. The semicolon-separated
fields are protocol (`c3-v1`), firmware version, uptime in seconds, signal in dBm,
Wi-Fi profile number, DNS mode, fallback provider, storage mode and a random boot ID.
Firmware 0.4.0 appends the configured sleep hours (0, 1, 4, 6, 12 or 24).
Zero means always connected. For these clients, forward the response header
`X-Knock-Wake-Seconds` (also JSON `wakeSeconds`). An `interval-<hours>`
command sets the schedule. The wake delay accounts for that change immediately.
Firmware 0.5.0 appends a DNS status after sleep hours. `ready` indicates support,
`trial` marks a test request, and `saved` or `rollback` reports the outcome.
The server can send `dns:<mode>:<primary>:<secondary>:<fallback>` to supporting
clients. For example, `dns:auto:::cloudflare` selects DHCP with secure fallback.
Only Custom accepts IPv4 server fields. Secure providers require fallback
`off`. Test requests receive no commands. Keep the request header and the `X-Knock-Command` response header intact at the proxy.
A valid bearer key and all normal access checks are still required. Invalid or
missing telemetry gives an ordinary renewal without any command. Reported data
is informational and grants no permissions.

Firmware 0.6.0 adds two trailing telemetry fields for the saved profile count
(1–4) and Wi-Fi result (`ready`, `added`, `duplicate`, `invalid`, `full` or
`failed`). Version 0.6.1 moves these two fields to `X-Knock-Wifi-Status`
(e.g. `2;ready`) to keep schedule reporting compatible with older servers.
Forward this request header unchanged. Both formats are accepted.
The `wifi-add` command carries an encrypted profile in the
`X-Knock-Wifi` response header. Forward this header unchanged and exclude it
from proxy logs. The encrypted profile is omitted from the JSON response.
The board reports the result on a follow-up check-in before resuming its schedule.

Firmware 0.7.0 uses `X-Knock-Settings` in both directions. Forward it unchanged
and exclude it from logs. A normal request includes a result and encrypted
preview separated by a semicolon. The `settings` command carries the encrypted
edit in the response header. A request marked `trial` checks authentication
and access policy without moving the active grant or consuming a queued
command. Success requires HTTP 200 and the response marker `verified`.
The next normal request reports `saved`, `rollback` or `invalid`.

A successful check-in may return `identify` or `restart` in the response header
and JSON `command` field. The server binds commands to a single key revision
and marks them sent before replying. See [IoT devices](PORTALS.md#iot-devices).

## Verify an application

Traefik sends `GET /verify/jellyfin` to the private listener on port 9001. Substitute the configured application ID for other services. HTTP 204 allows the request through to the application. HTTP 403 denies it. Keep this listener private and require the application's own login.

## Health

Inside the container run `node /app/app.js health` to check all three listeners. Follow the [installation guide](INSTALLATION.md) to test routing and TLS.
