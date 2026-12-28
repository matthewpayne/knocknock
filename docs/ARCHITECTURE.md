# How Knocknock handles a request

Knocknock answers one question for Traefik. May this source address reach this application now? An allowed request still goes through the application's own authentication. People behind one public IP may share reachability.

## Entry points

One Node process listens on three ports. Traefik selects the listener by router and service. Use a single replica with a private writable volume.

| Port | Caller and purpose | Main code |
| --- | --- | --- |
| 9000 | Public portal, browser enrollment and bearer-key renewal | [portal.js](../src/portal.js) and [app.js](../src/app.js) |
| 9001 | Private Traefik ForwardAuth checks at `GET /verify/<scope>` | [app.js](../src/app.js) |
| 9002 | LAN-only administration, configuration and diagnostics | [portal.js](../src/portal.js) |

The TCP peer must match an address resolved for the configured Traefik host. The direct-proxy deployment uses the last forwarded address. Changing the proxy chain can change which IP gets authorized. Verify it before exposing a router. Management also requires a matching HTTPS origin, a private client address and the configured admin range. The public network deny list does not control management access.

## Follow a protected request

```mermaid
flowchart TD
    T[Traefik sends IP and application scope] --> V{Valid request and trusted address?}
    V -->|No| X[403 Denied]
    V -->|Yes| P{Emergency pause?}
    P -->|Yes| X
    P -->|No| D{Enforced override matches?}
    D -->|Yes| X
    D -->|No| A{Permanent allow?}
    A -->|Yes| Y[204 Authorized]
    A -->|No| B{Ordinary enforced deny?}
    B -->|Yes| X
    B -->|No| G{Current grant for IP and scope?}
    G -->|Yes| Y
    G -->|No| X
    Y --> R[Traefik forwards the original request]
```

The diagram describes policy outcomes. Unexpected storage or configuration errors can return 503. Monitoring rules contribute explanations without denying a request. [network.js](../src/network.js) combines scoped address and country restrictions. A network pass alone does not authorize an app.

**Example.** A permanent allow covers `192.0.2.10`. An ordinary deny for `192.0.2.0/24` does not exclude that address. Mark the deny as an enforced override and the same address is denied. An ordinary deny is sufficient against a temporary grant. Use **Settings → Network diagnostics** to compare scopes without issuing access.

## How grants are created

- **Browser.** A request for access enters a review queue. Approval generates an invitation. Enrollment binds a device cookie to a portal user. A new grant replaces that user's previous IP. The grant cannot outlive the device or its configured lifetime. Hiding a launcher tile does not revoke the user's scope.
- **Automation.** A successful [renewal POST](API.md) replaces the IP associated with one key digest. Other keys and portal users keep their own grants. Verification also checks the current key configuration, so a revoked key stops authorizing requests.
- **Administration.** Setup creates the first account. Sign-in establishes an in-memory session. A successful [console recovery](../README.md#change-or-reset-administrator-credentials) changes the verifier, clears sessions and records an audit entry. Admin credentials do not confer a grant to an application.

## Sign-in and portal responses

A [public passkey](PORTALS.md#recover-a-remembered-browser-with-a-passkey) replaces the cookie for an existing browser slot. The next knock applies the user's normal return policy. An [administrator passkey](PORTALS.md#administrator-passkeys) replaces the password step on the management hostname. LAN restrictions and any configured authenticator requirement still apply.

[denials.js](../src/denials.js) handles the public portal response after a denial. A rule can override the portal default. The [renewal and ForwardAuth endpoints](API.md) keep their own HTTP responses.

## Storage and process state

| Private data under `/data` | Owner and lifecycle |
| --- | --- |
| `config.json`, `authorizations.json` | App configuration, key digests, queued device commands and temporary API grants. The engine retains grants in memory. An expired grant cannot authorize access. The next successful renewal prunes expired observations for other keys after 30 days or when their key is gone. Last-seen metadata is independent of audit retention. |
| `portal.json`, `invitation.key` | Portal accounts, device records, passkey registrations, grants, requests, denial templates, DNS settings and cached answers, policies and the separate key used to reconstruct pending invitations. |
| `audit.sqlite` | [audit.js](../src/audit.js) uses Node's built-in SQLite module for events and retention settings. It imports the old portal array before clearing that array. ForwardAuth never queries this database. |
| `setup.json`, `admin-recovery.json` | Sensitive bootstrap key or temporary recovery metadata. Keep backups private. |
| `dns-history.json` | Address changes for configured domains. |
| `blocks.json` | Address rules and response overrides compiled into process-local matchers by the network module. |
| `geo-settings.json`, `GeoLite2-Country-CSV.zip` | Download configuration and local lookup data. [geo.js](../src/geo.js) validates replacements in a worker and switches readers after installation. |
| `icons.json` | PNG variants for browser and home-screen icons. |

Sessions, failure counters and registry lookup caches are process-local. JSON writes replace individual files. There is no transaction across files or coordination between replicas. Back up the whole volume and avoid editing live state.

## Browser and build boundaries

[ui.js](../public/js/ui.js) renders the public or admin response model and sends same-origin actions. [icons.js](../public/js/icons.js) handles the image picker. The server explicitly maps browser assets. Adding a file under `public/` alone does not expose it.

[release.js](../scripts/release.js) calculates the image version from Git history. The [publish workflow](../.github/workflows/publish.yml) records image metadata. [updates.js](../src/updates.js) compares the installed build with registry annotations. An update check never deploys an image.
