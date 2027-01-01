# <img src="public/images/knock-192.png" width="36" height="36" alt="" align="absmiddle"> Knocknock

**Port knocking for today.** Knocknock puts a feature-rich IP allowlist in front of your homelab using Traefik’s ForwardAuth middleware.

Give trusted people temporary access to your self-hosted apps. A family member can authorize their home connection from a phone, then open Jellyfin on a TV that shares the same public IP. The TV needs no extra software. Jellyfin still handles sign-in.

Choose which apps each person can reach and how long access lasts. Revoke a single grant or pause access across all protected apps.

- **[Mobile invitations and knocks](docs/PORTALS.md#accounts)** — Send a single-use link. Guests open it on their phone, then knock again with a PIN or one tap from the remembered browser.
- **[Dynamic DNS](docs/CONFIGURATION.md#allow--domain-names)** — Allow a hostname you control. Knocknock refreshes its IPv4 and IPv6 addresses automatically as your home IP changes.
- **[Scripted access](docs/API.md#renew-an-address)** — Use the [PowerShell script](scripts/Renew.ps1) or call the API to authorize the caller’s IP for selected apps and renew access on a schedule.
- **[Country blocks](#network-controls-and-access-requests)** — Monitor which connections would match a country rule before enforcing it on the portal, a single app or all public routes.

[Get started](#quick-start) · [See the portals](#screenshots) · [Read the operator guide](docs/PORTALS.md)

[![Test and publish Docker image on main](https://github.com/matthewpayne/knocknock/actions/workflows/publish.yml/badge.svg?branch=main)](https://github.com/matthewpayne/knocknock/actions/workflows/publish.yml?query=branch%3Amain)
[![npm audit on main](https://github.com/matthewpayne/knocknock/actions/workflows/dependencies.yml/badge.svg?branch=main)](https://github.com/matthewpayne/knocknock/actions/workflows/dependencies.yml?query=branch%3Amain)
[![CodeQL](https://github.com/matthewpayne/knocknock/actions/workflows/dynamic/github-code-scanning/codeql/badge.svg)](https://github.com/matthewpayne/knocknock/actions/workflows/dynamic/github-code-scanning/codeql)
[![Dependabot Updates](https://github.com/matthewpayne/knocknock/actions/workflows/dynamic/dependabot/dependabot-updates/badge.svg)](https://github.com/matthewpayne/knocknock/actions/workflows/dynamic/dependabot/dependabot-updates)
[![Security policy](https://img.shields.io/badge/Security-policy-2563eb?logo=github)](SECURITY.md)
[![Get the container on GHCR](https://img.shields.io/badge/GHCR-knocknock-24292f?logo=docker&logoColor=white)](https://github.com/matthewpayne/knocknock/pkgs/container/knocknock)
![Linux platforms](https://img.shields.io/badge/Linux-amd64%20%7C%20arm64-176b54?logo=linux&logoColor=white)
[![MIT license](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)

## How access works

1. An administrator assigns applications and sends a single-use invitation privately.
2. The recipient opens the invitation on a trusted browser and enrolls the device. The default grant lasts 24 hours.
3. Traefik asks Knocknock about each new protected HTTP request. An authorized IP can reach the app’s login page. Other addresses receive HTTP 403.
4. Renew from a remembered browser or automate renewal with the [Windows script](scripts/Renew.ps1) or [API](docs/API.md).

**An IP represents a connection.** Anyone sharing an authorized public address can reach the same sign-in page. Mobile networks, VPNs, shared carrier addresses and IPv6 can change who shares an IP. Keep application logins enabled. This project has no independent security audit.

A [user passkey](docs/PORTALS.md#recover-a-remembered-browser-with-a-passkey) can restore a remembered browser after its cookie expires. The user still needs to knock. A separate [administrator passkey](docs/PORTALS.md#administrator-passkeys) lets you sign in on the LAN without typing a username or password. With authenticator MFA enabled, password sign-in always requires a code. Choose whether verified passkeys also need one under **Settings → Credentials → Authenticator**.

## Screenshots

On a remembered device, Alex enters a PIN to authorize the current network. The launcher then shows the assigned apps and when access expires. These examples use the default light theme and fictional data.

| Authorize the network | Open an application |
| :---: | :---: |
| ![Knocknock asking Alex for a six-digit PIN](docs/screenshots/knock.png) | ![Access granted with Media, Library and Photos available](docs/screenshots/portal.png) |

<details>
<summary>Administrator view — manage the application launcher</summary>

![Apps page showing the three example applications and their edit controls](docs/screenshots/apps.png)

</details>

[Mobile menu and sign-in](docs/PORTALS.md#mobile-administration) · [Proxy health](docs/PORTALS.md#proxy-and-management-health) · [Active grants](docs/PORTALS.md#review-and-revoke-access) · [Audit history](docs/PORTALS.md#reading-the-audit-history)

## Quick start

Use one container, one private persistent volume and an existing Traefik Docker network. No SMTP server or published host ports are required.

1. Start with [compose.yaml](compose.yaml). Set the image tag, data path, proxy name, network and public and LAN-only HTTPS hostnames. Set `ADMIN_CIDRS` and the [Traefik admin allowlist](docs/INSTALLATION.md#restrict-the-admin-router-to-the-lan) to your trusted LAN range. See the [public router labels](docs/INSTALLATION.md#traefik-hardening-checklist) for HTTPS and rate limiting. Ensure UID 568 can write to the data directory.
2. Follow the [installation guide](docs/INSTALLATION.md) to configure TLS, trusted forwarding and the private Docker network. Keep port 9001 private to Traefik and restrict port 9002 to management clients. Route the user portal to 9000.
3. Open the LAN admin hostname. Run `cat /data/setup.json` in the container shell and use the single-use key to [complete setup](docs/PORTALS.md). Enable admin MFA.
4. Add an application with ID `jellyfin`. Attach `knock-jellyfin@docker` to its Traefik router, preserving existing middleware. Use a separate ForwardAuth path and matching ID for each additional app. A launcher tile alone provides no protection.
5. From an unauthorized network, confirm the protected route returns 403 and the admin site is unreachable. Enroll a test user, verify the observed address and confirm the application still requires login. Close alternate routes and exposed ports.

**Already installed?** Back up the full private data volume and record your image tag before following the [upgrade guide](docs/PORTALS.md). Keep the existing volume.

## Change or reset administrator credentials

**If you can sign in**, open **Settings → Credentials**. Enter the username you want to keep, your current password and a new password of 14–128 characters. Enter a fresh authenticator code if MFA is enabled. Select **Save credentials**. This signs out other admin sessions. Changing the password removes all administrator passkeys. Leave the new password blank to change only the username and keep your passkeys.

**If you forgot your username**, check the `admin.name` field in `/data/portal.json`. The password is a salted scrypt hash. You cannot read back the original password. The file also contains the MFA secret when enabled. Keep the file and all backups private.

### Locked out or lost your authenticator?

There is no email reset. Both methods require trusted access to the server. Keep the admin hostname LAN-only and back up the private data volume first.

#### Option 1 — Console recovery key (recommended)

Use this while Knocknock is running. It preserves the admin username, application settings, branding, users, devices and grants. Only the server console can issue a key.

1. Open the running Knocknock container shell in TrueNAS Apps. Run the following command as the normal container user, using the existing data volume.

   ```sh
   node /app/app.js reset-admin
   ```

   From the Docker Compose host, the equivalent command is `docker compose exec knock node /app/app.js reset-admin`.

   **Upgrading to the new recovery format?** Run `reset-admin` again if you have an unused recovery key from the previous format. Existing API keys, passwords and MFA enrollment remain valid.

   **Lost your authenticator too?** Use `node /app/app.js reset-admin --reset-mfa` instead. From the Compose host, use `docker compose exec knock node /app/app.js reset-admin --reset-mfa`. This removes admin MFA only when the key is redeemed. The normal command keeps MFA enabled.

2. Copy the 64-character key from the private console. It expires after **10 minutes**. Generating another key replaces it. Keep the key out of URLs, logs, screenshots and support messages. Issuing a key alone does not change the password or sign anyone out.
3. Open the LAN admin sign-in page in a private browser window. Expand **Recover administrator access**, paste the key, enter the new password twice (14–128 characters) and select **Reset password**.
4. Sign in again with the existing username and new password. Use your authenticator if it was retained. If you cleared MFA, enroll it again immediately in **Settings → Credentials → Authenticator**.

A successful reset removes all administrator passkeys, invalidates all admin sessions, consumes the key and records the reset in **Audit**. The service stores a digest and expiry in `/data/admin-recovery.json`, never the plaintext key. If the key expires, run the command again. If you see no recovery form, verify your running image includes this feature.

#### Option 2 — Offline setup recovery

Use this fallback for an older installation or if console recovery is unavailable. It clears the administrator account and MFA enrollment and reopens setup. It preserves users, apps, device records and existing grants, but you must re-enter portal settings.

1. Keep the admin hostname restricted to your trusted management network. Stop Knocknock in TrueNAS Apps or run `docker compose stop knock` from the directory containing the supplied Compose file. Stop every instance sharing the volume.
2. Back up or snapshot the **entire volume mounted at `/data`**. In TrueNAS, check the app’s storage configuration for the actual dataset or ixVolume. The Compose example uses `/mnt/POOL/knockknock/data` as a placeholder. Record your portal URL, device defaults and branding. Setup writes those settings again.
3. With the app stopped, use a trusted local JSON editor on the mounted volume to set only the top-level `admin` value in `portal.json` to JSON `null`. Replace the whole admin object, leaving the key and surrounding fields intact. Preserve file ownership and permissions. **Do not delete `portal.json` or replace the volume.** If `setup.json` already exists, move it outside the volume into the private backup so a fresh key is generated.
4. Start the same app with its original volume. In the container shell run `cat /data/setup.json`. For Compose, run `docker compose exec knock cat /data/setup.json`. Copy only the `key` value and keep it private.
5. Open the LAN admin hostname, complete setup with the fresh key and a new password, then re-enroll MFA under **Settings → Credentials → Authenticator**. Check the portal URL, device limits, theme and logo. Setup removes the key file on success.
6. Verify sign-in in a private browser window before closing your current session. Check your users and apps. If the portal fails to start or the data looks wrong, stop the app and restore the complete backup before retrying.

## Proxy and management health

Open **Overview → Proxy and management health** to see the admin IP Knocknock used, the matching management range, the immediate proxy peer, forwarded address count and HTTPS indication. One forwarded address is expected with a direct Traefik connection. The count alone cannot detect hairpin NAT. Compare the displayed IP with your device's local address.

The panel reports authenticator MFA separately from the number of registered administrator passkeys and the most recent sign-in using a currently registered passkey. It is available only after admin sign-in. [Management range warnings](docs/CONFIGURATION.md#management-range-warnings) also appear in startup logs. These checks cannot establish whether the admin hostname is reachable from the internet.

## Network controls and access requests

- **Access** groups permanent allows, domain names, network denies and country rules. Edit a deny rule to change addresses, scope, duration or priority. The switch shows the current mode. **Enforced** blocks matching traffic and **Monitoring** only reports matches in diagnostics. Entries can cover all public routes, just the portal and renewal API, or one application. Use one address or network per line. Lines starting with `#` are comments. Imports default to monitoring.
- **Access → Allow · Domain names** tracks A and AAAA answers with encrypted DNS by default. Use **Settings → DNS** for resolvers, refresh timing and limits. [Configure domains and linked API keys](docs/CONFIGURATION.md#allow--domain-names).
- **Precedence** starts with emergency pause. An enforced deny marked **Override permanent allows** wins over permanent IPs and trusted domains. Otherwise those allows win for their assigned apps, followed by ordinary denies, then standard domains and temporary grants. A monitor rule never changes access. Blocks leave existing grants stored, so an unexpired grant can work again after a block ends. Existing streams may continue.
- **Settings → Network diagnostics** defaults to **Any**. Check an IP against all configured applications and assigned scopes, or select a single application. Network-wide blocks appear before grant details. The app list identifies linked users, API keys, domains and permanent allows. Shared addresses cannot establish who made a request. The private admin portal remains independent of these network rules.
- **Settings → Country database** accepts the original [MaxMind GeoLite2 Country CSV ZIP](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data/) with IPv4, IPv6 and English locations. Upload the ZIP directly or save an account ID and license key, enable daily updates and click **Update now**. In **Access → Country rules**, search by country name or two-letter code and check the desired countries. Start in monitor mode and test unknown locations before enforcing. Protect credentials in `/data/geo-settings.json`. Check update errors and keep data current under MaxMind’s terms. A failed import leaves the previous database installed. Country estimates can be wrong.
- **Settings → Security → Registration Secret** is off by default. Review submissions under **Requests**. Set a prompt and a shared answer to limit spam. Unknown emails enter the same queue. Visitors receive a reference, never an automatic grant. Requests expire after 24 hours. Verify identity independently, create a user if necessary, select the correct account and send the resulting single-use invitation privately. Approval replaces any outstanding invitation for that account. The reference and answer do not prove identity.

- **Access → Active allows and limits** lets you revoke one temporary grant. Permanent entries are read-only here. Another grant can still cover the same IP.
- **Settings → Security → Knock portal responses** sets the default for blocked portal visits. Choose Standard (403), Stealth (404) or a [custom page](docs/PORTALS.md#choose-how-the-knock-portal-responds-to-denied-visitors) (403 or 404). Individual deny rules can override it under **Access**. Protected apps still return 403 when ForwardAuth denies access.
- **Audit** shows who renewed access, from which address and by which method when recorded. **Settings → Security → Audit & retention** keeps up to 10,000 events for 90 days by default.

## Guides

- [Install with Traefik](docs/INSTALLATION.md) and [set up the portals](docs/PORTALS.md)
- [Automate renewals and verify access](docs/API.md)
- [Storage, permanent allows and environment overrides](docs/CONFIGURATION.md)
- [Security precautions](SECURITY.md) and [change history](CHANGELOG.md)
- [MIT license](LICENSE) for project code. Third-party components and MaxMind data retain their own terms.


## Build and security badges

The first badge tracks the main branch’s combined tests, container smoke test and image publication. Follow it for build logs. The npm audit badge tracks the latest dependency check on `main`. It fails on any known npm advisory or check error. Open the run for severity counts and details. The CodeQL and Dependabot badges show whether their workflows ran successfully. A successful run can still produce security alerts or update requests. The security policy badge links to reporting instructions.

Dependabot checks npm, Docker and GitHub Actions weekly. The separate npm audit runs daily, on pull requests to `main`, on pushes to `main` and on demand. It checks the lockfile and leaves image publishing independent. Application code and container OS packages are outside this check.

Features described here follow this checkout. Check the installed build before using new controls.

## Docker image

Use `ghcr.io/matthewpayne/knocknock:latest` after the main branch build succeeds. For reproducible deployments, replace `latest` with the tested commit SHA. Version 1.0.0 only accepts individual addresses. The package owner must allow public pulls in GitHub Packages or configure authenticated pulls. GitHub Actions tests the service, smoke tests its AMD64 container and builds Linux AMD64 and ARM64 images. Forks publish under their own repository name. Keep private files outside the repository.

## Automatic versions and updates

The authenticated admin Overview shows the installed version, Git revision, architecture and build timestamp. Opening Overview asks the server to compare the running build with the published public GHCR image index for `latest`. The server makes anonymous HTTPS requests to ghcr.io using the image repository name. No portal credentials or user data are sent. Results are cached for six hours in memory (five minutes after a failure). Check for updates refreshes after a 30-second minimum interval. This does not change the installation. Back up /data, pull the indicated version or full commit tag and redeploy in TrueNAS. The TrueNAS iX App version is separate.

Use a regular commit and push to main. Include package.json, package-lock.json and the workflow together. The release base is the version in package.json. Actions adds one patch per first-parent commit since the version line last changed. A base of 2.1.0 yields 2.1.0, 2.1.1, 2.1.2 and so on. Multiple commits pushed together can skip numbers. Rebuilding a commit keeps the version. For a new major or minor series run `npm version 2.2.0 --no-git-tag-version` with the intended new version and commit both package files. Keep the version line formatting stable and avoid rewriting main history.

The head build publishes the full commit SHA, exact version, moving minor, major and latest tags. For example, 2.1.0, 2.1, 2 and latest. Manual Git tags are optional and must match the calculated version prefixed by v. Local unversioned builds show the package base and skip remote checks. To see the calculated version of the most recent commit, run `node scripts/release.js` from a full checkout.

## Development

Run `npm ci --ignore-scripts` and `npm run dev` for isolated local HTTPS portals. Use `npm run dev:demo` for fictional accounts and sample access rules. See [local setup and VS Code tasks](docs/DEVELOPMENT.md#run-both-portals-locally).

Start with [Contributing](CONTRIBUTING.md) and the [architecture map](docs/ARCHITECTURE.md). The [development guide](docs/DEVELOPMENT.md) covers isolated testing, and the [coding standards](docs/CODING-STANDARDS.md) explain how to document changes.

Use Node 22 in a writable checkout. Run `npm ci --ignore-scripts` and `npm test` from the repository root. To test the container, run `docker build --target test -t knock-tests .` followed by `docker run --rm knock-tests`. A normal `docker build -t knocknock .` produces the production image.

Server modules live in `src/` and browser assets in `public/`. The portal serves explicitly mapped URLs. Add new files to the appropriate ignore-file allowlists. Keep local configuration, credentials and data outside this checkout.

The bundled Fluent icons use the [Microsoft Fluent UI license](licenses/FLUENT-LICENSE.txt).

## ESP32 companion

Keep a household connected even when its public IP changes. The
[ESP32-C3 SuperMini companion](firmware/esp32/README.md) renews access every five
minutes by default with a dedicated API key. Open **Devices → Install or Update Firmware via USB**
in desktop Edge or Chrome over HTTPS to flash a blank 4 MB SuperMini via USB.
Choose **Configure device** to send up to four Wi-Fi profiles. An encrypted QR
transfer is also available for phone setup after flashing.

For a configured companion, the same manager offers an in-place update when
it recognizes the installed application and partition layout. Published
Knocknock images bring their own firmware package. Updating the container
makes the new package available. You decide when to connect and update each
board. See [USB installation and updates](firmware/esp32/README.md#browser-installation-and-updates).

In [Devices → IoT devices](docs/PORTALS.md#iot-devices), expand **Owner · Device**
to check Wi-Fi signal, firmware, encryption and last contact. Queue a restart,
blink the LED or choose a 1, 4, 6, 12 or 24-hour sleep interval. Firmware
0.5.0 can test a DNS change remotely and keep the previous settings if the
check-in fails. Search **Audit** by API key name for device activity.
