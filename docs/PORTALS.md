# Portal setup on TrueNAS

Use one knocknock container, one private persistent /data mount and one shared Docker bridge named proxy. No extra containers, SMTP provider, host port bindings or new Docker networks are needed. The admin and public services share a process and data directory. This separates routes and access policies, not host security boundaries.

## Upgrade an existing installation

1. Back up the entire private /data volume, including config.json and authorizations.json. Keep the old image tag. Pull the new image after GitHub Actions succeeds. TrueNAS users can keep their existing ixVolume mounted at /data (UID and GID 568). Do not replace a working ixVolume with the example bind mount. Run exactly one replica.
2. Use two different HTTPS hostnames with trusted certificates. Resolve the administrator name only on your LAN. Block external access to management at the firewall. Use the port your browser actually connects to, including :8442 if needed. Both hosts must reach Traefik directly so the forwarded IP is the client address. Keep the Docker API private and the Traefik dashboard off the Internet.
3. Keep the existing trusted proxy and shared network. Set ADMIN_ORIGIN to the exact admin HTTPS origin and ADMIN_CIDRS to your private management network or laptop IP. Comma-separated IPs and CIDRs are allowed. Missing admin configuration denies access. Only RFC1918 IPv4 and unique-local IPv6 client addresses are eligible. Do not allow a router or upstream proxy address that represents untrusted clients.
4. Apply the labels in compose.yaml to the existing app. Replace the example hostnames and both instances of the documentation subnet. The public router must match the whole portal hostname. Remove its old Path and Method conditions. Both routers require an explicit service because Traefik sees multiple ports. The websecure entrypoint must have TLS enabled. Do not attach knocknock authentication to either portal.
5. Keep the ForwardAuth middleware and application labels. Use a separate middleware per app with its own scope. Leave the verification endpoint off all public routers.

| Port | Access | Function |
| --- | --- | --- |
| 9000 | Public HTTPS hostname via Traefik | Enrollment, renewal, launcher and existing POST /api/v1/knock |
| 9001 | ForwardAuth over the Docker bridge only | GET /verify/APP |
| 9002 | HTTPS admin hostname via Traefik IPAllowList and app LAN checks | Setup and authenticated administration |

Both LAN checks must pass. Do not route through a CDN or upstream proxy that hides remote addresses. Never trust arbitrary forwarded headers. Check access from outside the LAN before going live.

## Setup

Open the admin hostname. In the knocknock container shell, read the single-use setup key.

    cat /data/setup.json

Paste just the key value into the wizard. Set a unique administrator name and a password of at least 14 characters. Enter the user portal origin, contact address (optional), display name, default remembered days and device limit. Complete setup, then add an application in Apps. The setup key file is removed on success. Keep your volume private. Sessions expire after 30 minutes or server restart.

In Settings you can change the setup values, update credentials, enroll optional authenticator MFA, and customize the theme, logo, background, text and accent color. Use a QR-capable TOTP authenticator. Keep an offline recovery copy of your authenticator enrollment and private data. There is no password reset email. Changes to DNS, TLS, admin LAN ranges and Traefik routes remain deployment settings. If PORTAL_ORIGIN is set, it locks the user origin to that value. Otherwise changing the URL in Settings updates the accepted origin and future invitations. Changing a hostname requires new browser enrollment.

### Mobile administration

At widths up to 800 pixels, open **Menu** beside the site name to switch sections, refresh, pause or resume access, or sign out. In **Settings**, tap the current subsection name to choose another. Select an item, tap outside or press Escape to close a menu. The pause warning stays visible while the menu is closed.

These examples use fictional data.

| Administrator sign-in | Open mobile menu |
| :---: | :---: |
| ![Password and passkey sign-in with a shared authenticator field](screenshots/admin-login.png) | ![Mobile navigation with refresh, pause and sign-out actions](screenshots/mobile-menu.png) |

### Administrator passkeys

Enter your administrator name and password and press **Sign in**, or press **Sign in with a passkey** without filling in those two fields. With authenticator MFA enabled, always enter a code for password sign-in. For passkeys, the extra code depends on the administrator’s policy.

On supported browsers, tap **Administrator name** to see saved passkeys alongside passwords in the browser's autofill suggestions. Select a passkey and approve the device prompt. If prompted, enter the authenticator code and choose **Finish passkey sign-in**. You can switch back to a password. The browser and password manager decide which suggestions appear. If none appear, the direct passkey button still works.

On the private HTTPS management site, open **Settings → Credentials → Passkeys**. Give each passkey a unique name, enter your current password and any required authenticator code, then choose **Create administrator passkey**. Approve the device prompt. For subsequent sign-ins, enter a fresh code if required by the passkey policy and choose **Sign in with a passkey**. Password sign-in remains available. The LAN checks and 30-minute session lifetime apply to both methods.

#### Choose when a passkey needs an extra code

Open **Settings → Credentials → Authenticator**. During authenticator setup or after enrollment, choose a **Passkey sign-in** option.

- **Device verification only** uses the passkey’s built-in verification, such as a fingerprint or device PIN. This is the default shown during new authenticator setup.
- **Device verification plus authenticator code** also requires a fresh six-digit code. Existing authenticator enrollments keep this setting after upgrading.

To change the policy after enrollment, enter your current password and a fresh authenticator code, then select **Save passkey policy**. This signs out other administrator sessions and invalidates outstanding recovery keys. The policy applies to all administrator passkeys. Adding or removing passkeys and changing credentials still require the password and an authenticator code while MFA is enabled.

Administrator passkeys belong to the management hostname and are separate from public browser recovery. Use a browser with WebAuthn JSON support. To retire a passkey, expand its name under **Settings → Credentials → Passkeys** and confirm with your password and any required authenticator code. Adding or removing a passkey signs out other administrators' sessions and invalidates outstanding console recovery keys. Changing the password or completing console recovery removes all administrator passkeys. Remove old entries from the authenticator separately.

Existing installations need no migration. The optional administrator records in `portal.json` contain public credentials, labels, counters and timestamps. Before rolling back, remove administrator passkeys while the controls are available. An older image may retain registrations it cannot manage.

## Accounts

- Add the launcher application with the same scope as the Traefik ForwardAuth path, for example jellyfin. A tile is only a link. Protect the actual service with its own middleware and retain the application's normal authentication.
- In Users, assign scopes and select a return policy. Default is a six-digit PIN on an enrolled device. One tap allows any person using that browser to renew. New invitation each time requires a fresh invitation after the grant lapses. Set the PIN yourself or leave it blank for user choice. A user cannot guess PINs from the public landing page.
- Choose Invite. Copy the single-use link or open a mail draft. Send it privately to the intended recipient. A replacement invalidates the previous link. Links expire in 24 hours. Deliver any assigned PIN separately. No email codes, automatic sending or public registration. A support email enables an invitation request draft.
- The browser opens the private fragment link and submits the PIN. The device cookie is Secure, HttpOnly and host-only. Each user has one active IP at a time. A new knock replaces the previous grant. The launcher appears for the active device. For PIN and one-tap accounts, **Renew for this network** stays visible during active access. Expand **Manage access** below the device expiry. **Stop for this network** ends your temporary grant and keeps the browser enrolled. Invitation-only accounts need another invitation. **Forget this browser** also removes the device. Changing a PIN or policy removes existing devices. Remember time can be inherited or customized for each account. Increasing the default does not extend already issued cookies.
- API keys each have a separate renewable IP. Automation or another portal account can still authorize a shared IP after disconnect. Permanent rules apply globally. Public IP grants do not identify individual people on a shared network.
- Portal data including PIN hashes, device token hashes, MFA secrets and branding is stored in portal.json. The first portal startup copies config.json to config.pre-portal.json. The old config and grant files continue to work. Do not edit live data. Authentication rejections are logged to container output. Activity is stored separately in audit.sqlite.

### Recover a remembered browser with a passkey

After accepting an invitation, choose **Create a passkey**, confirm your six-digit Knocknock PIN and approve the device prompt. Existing remembered browsers can do this too. Each browser slot can have one passkey. Use a stable HTTPS portal hostname and a browser with WebAuthn JSON support. If the option is missing, the invitation and PIN flow still works. **New invitation each time** accounts always need invitations.

If the cookie expires or you clear site data, choose **Sign in with a passkey** and unlock your authenticator. This replaces the old cookie, restarts the configured remember period and ends any grant owned by that slot. A synced passkey moves the slot to the browser you just used. Knock with your usual PIN or one tap to authorize the current network. Normal grant duration, application permissions, device limits and network rules still apply. If all slots are occupied by other live browsers, ask the administrator to revoke an unused device.

- **Manage passkey → Remove passkey** requires your PIN and keeps the current browser enrolled. **Forget this browser** also revokes its passkey. Clearing site data alone leaves the passkey available.
- Administrators can open **Users → Linked access → Passkeys** to see creation and last sign-in dates, including keys for expired cookies. **Revoke passkey and device** retires both and ends that device's grant. Revoking the device, disabling the user, changing the return policy or resetting the PIN also removes associated passkeys. Send a fresh invitation if recovery is needed.
- Removing a registration does not delete the copy in a password manager. Remove that entry separately. The server stores the credential ID, public key, counter and timestamps in the device record in `portal.json`. Private keys remain with the authenticator.

No migration or new settings are required. Back up the data volume before upgrading. For rollback, revoke passkeys first and redeploy the previous image. Older images cannot manage passkeys and may retain their records until a later upgrade. Use invitations to enroll again.

## What survives a redeploy?

With the same private data volume and hostnames, registered passkeys and unexpired remembered-browser cookies continue to work. Temporary grants keep their original expiry. Restarting the server clears administrator sessions, so sign in again on the management site.

## Proxy and management health

Open **Overview → Proxy and management health** from a workstation with a known LAN address. **Forwarded addresses** counts entries in the forwarded header. One entry is common with a single Traefik proxy. If the client IP shows your router (for example, 192.168.1.1), compare it with your workstation IP and the address Traefik receives. Hairpin NAT can replace the source address before Traefik sees it. The count alone cannot confirm that.

Check authenticator MFA and registered administrator passkeys separately. The last-use time covers passkeys that are still registered.

<details>
<summary>View a health check from a LAN workstation</summary>

![Proxy details, authenticator status and administrator passkey count](screenshots/health.png)

</details>

## Check direct routing

In TrueNAS Shell use these read-only commands.

    sudo docker network inspect proxy --format '{{range .Containers}}{{println .Name .IPv4Address}}{{end}}'
    sudo docker network inspect ix-jellyfin_default --format '{{range .Containers}}{{println .Name .IPv4Address}}{{end}}'

Compare the Docker addresses with Traefik's HTTP Services list. The two portal service URLs should have the same proxy IP and ports 9000 and 9002. The Jellyfin service should show its own container IP on 8096. ForwardAuth uses knock-auth:9001, where knock-auth is the proxy network alias. No host port mapping is required for any of these three knocknock ports.

## Acceptance checks

- From LAN, open the admin URL. From outside the LAN it must fail to resolve or be blocked. The public origin must never show setup or administrator controls.
- Open the user portal in a private window. Check the invitation-required screen. Enroll, confirm launcher links, then verify a reused invitation fails.
- Check a protected route from a non-allowlisted IP before enrollment (403), after enrollment (application response) and after disconnect (403). Ensure no other keys authorize that address. Verify PowerShell renewal and confirm a browser renewal does not displace that key.
- Keep an independent recovery path to TrueNAS. If an upgrade fails, revert to the previous image, original labels and pre-upgrade volume snapshot. This project has not undergone a production security audit.

## IoT devices

Use **Devices → Add IoT device** or **API keys → Add IoT device** to
[configure the ESP32 companion](../firmware/esp32/README.md). Use a separate key
for each board. A linked key follows the associated user’s permissions.

Choose **Install or Update Firmware via USB**. Use **Advanced → Inspect chip via USB**
for read-only diagnostics. The manager recommends an install or a settings-preserving
update where supported. Erasing requires a separate acknowledgement and
confirmation. Use desktop Web Serial, a data cable and a compatible 4 MB
ESP32-C3 SuperMini. Confirm the USB hardware before writing. The device name
on the card does not select a physical port. See the [browser guide](../firmware/esp32/README.md#browser-installation-and-updates).

**Devices → IoT devices** shows the last successful check-in from firmware 0.3.1
or later. Cards start collapsed. Select the owner and device name (for example,
**Alex · Kitchen**) to see details and controls. **Independent** identifies an
unlinked device. Select **Refresh** for current data. Uptime, Wi-Fi signal, profile,
firmware, DNS and storage are self-reported. Knocknock records the source IP and
time. A check-in becomes overdue 10 minutes after its expected time. That can mean blocked access,
a network outage or a powered-off board. Grant expiry is independent of this status.

### Edit a device

Open **Devices → IoT devices → Edit device**. Give the device a display name
and edit its API key name independently. **Use device name for key** copies
the name, replacing spaces and unsupported characters with hyphens. Key names
must be unique and can contain up to 48 letters, numbers, underscores or
hyphens. You can also rename a key under **API keys → Edit**. Renaming
preserves the bearer token and current grant.

After firmware 0.7.0 checks in, enter the current device setup password and
select **Unlock settings**. The browser decrypts the device's last settings
report locally. Change any combination of the following before selecting
**Save changes** once.

- Move networks up or down in priority order. Keep one to four distinct
  networks. Blank passwords stay attached to their original names. New or
  renamed networks need a password. Keep a known working network on the list.
- Set the schedule, DNS provider, fallback, local username and setup password.
  Changing the setup password also changes the setup Wi-Fi password.
- Keep or replace the root CA and bearer key. A different destination requires
  a different key. After switching keys, look for confirmation under the new
  key. Its permissions apply. The old key remains valid until revoked.

Names and permissions apply immediately. Changed permissions end the current
grant. The board receives one encrypted update at the next authorized check-in,
restarts and tests the connection. It tries Wi-Fi in order. One working
connection is enough, so other profiles may remain untested. A failed test
restores the previous board settings. It cannot undo an administrator's
permission changes. Select **Refresh** for the result. If a local change made
the edit stale, unlock the latest report and try again.

### Schedule and commands

On firmware 0.4 through 0.6, choose **Always connected** (five minutes) or deep
sleep every 1, 4, 6, 12 or 24 hours. Select **Queue schedule** to change it at
the next successful check-in. Use **Refresh** to compare **Last reported** with **Requested**.
Firmware 0.6.1 checks in again after three seconds to confirm the saved
schedule. Earlier versions can take another full interval to confirm.
The server schedules wake-up at least 20 minutes before grant expiry. An IP
change while asleep must wait for the next check-in or a manual reset.

**Identify** blinks the LED for 30 seconds. **Restart** reboots after the next
successful check-in. Only one command can be queued at a time. It expires one hour
after queuing or the next expected check-in, whichever is later. Choose **Cancel command** to withdraw it. Sent means the server issued the
response once. Confirm a restart by checking uptime at the next check-in. A
lost response is never retried automatically. Changing key permissions or revoking
the grant invalidates the pending command. Firmware installation remains local.

### Add a Wi-Fi network remotely

On firmware 0.6.x, expand **Devices → IoT devices → Owner · Device**
and select **Add Wi-Fi network**. Enter the 2.4 GHz network name, Wi-Fi password
and the device setup password chosen during provisioning. Select **Queue network**.
Your browser encrypts the profile before submitting it. Use HTTPS and a strong,
unique device setup password. The encrypted command can remain in configuration
and backups after delivery.

Keep the device on a working network until the card confirms **Saved as a backup**.
The device adds the profile at the end of its list without switching networks.
This confirms storage only. Check the active profile after moving the board to
verify connectivity. Duplicate names are rejected. The button disappears once
all four slots are occupied. Use local provisioning to replace existing profiles.
If the device is already offline, it cannot receive the command.

### Change DNS remotely

On firmware 0.5 and 0.6, expand the device and choose **Change DNS**. Choose Automatic, Cloudflare, Google or Custom. For Custom, enter a primary
IPv4 resolver and optionally a secondary one. Automatic and Custom also let
you choose a secure fallback. Select **Queue DNS test**.

The next successful check-in delivers the change. The device starts with a
fresh DNS cache and tests the candidate without secure fallback. Only an
authenticated HTTPS 200 allows it to save the new settings. If the test
fails, it reconnects with its previous settings. An IP-only API URL cannot
test a hostname resolver. The device reports the outcome on its next contact.
Refresh the card to check the result. A sent command alone does not confirm
a change. If the device cannot reconnect, check USB logs or use local setup.

### Find device logs

Open **Audit** and search for the API key name. Look for DNS results,
address changes and resumed check-ins. For every future successful check-in,
select **Settings → Security → Audit & retention → Successful API renewals →
Debug · every renewal**. This affects all keys and fills the log faster.
Return to **Major events only** when finished. For failures before a request
reaches Knocknock, use [USB diagnostics](../firmware/esp32/README.md#normal-operation-and-status).

## Reading the audit history

**Audit** shows 50 events per page by default. **Overview → Recent activity** shows the newest six. New events can include the device label, sign-in method, administrator, previous address and expiry. A passkey recovery restores a browser, so look for the subsequent knock to see when it authorized a network. Earlier events retain only the fields originally recorded.

In **Settings → Security → Audit & retention**, choose a maximum of 100–50,000 events, 1–3,650 days and 10–200 rows per page. The defaults retain the newest 10,000 events for up to 90 days. The first limit reached applies. Lowering either limit can delete events immediately. Failed sign-ins and major API events are enabled by default. Failed events include the action and IP without submitted usernames or credentials. The history excludes individual ForwardAuth checks, rate-limited retries and requests rejected at the proxy boundary.

Under **Successful API renewals**, choose **Major events only** (default),
**Debug · every renewal**, or **Off**. Previously disabled renewal logging stays
off. Major events include first authorization, IP changes, renewed access after
expiry, device restarts, firmware or schedule changes and a companion returning at
least 10 minutes late. The check-in gap measures time since the last successful renewal.
The log cannot establish exactly how long a device was offline. Failure logging
is independent. The change affects future events only.

Search by account, device, passkey or IP. Select an event type, authentication outcome or inclusive dates in your browser's timezone and choose **Apply filters**. **Export CSV** and **Export JSON** download all matching records across pages. CSV timestamps use UTC and JSON timestamps use epoch milliseconds. Keep exports private. Clearing history requires typing CLEAR and confirming with your administrator password and any enabled authenticator code. The clear action remains visible.

Before upgrading, stop the container and back up the entire data volume. Startup imports the old event array into `/data/audit.sqlite` once and applies retention. Keep this file with the volume. For rollback, an older image starts a separate history in the empty legacy array. It cannot read SQLite history. Preserve the database for the next upgrade or restore the full pre-upgrade snapshot to return to the earlier state.

**Client IP** is the final address forwarded by the trusted Traefik peer. **Grant IP** is the address affected by the action. For example, an administrator revoking a remote grant has a different client IP from the grant IP. Device and passkey labels are names supplied during enrollment. They do not identify a physical device with certainty.

If several LAN clients show the router address, compare **Overview → Proxy and management health** with the workstation IP and check Traefik's client address. Hairpin NAT with source translation can hide individual clients. Split DNS can route internal hostnames directly to the LAN address of Traefik while preserving the HTTPS hostname. Check that the same HTTPS port is reachable internally. Verify the portal and protected apps see the intended address after any routing change. Clients sharing an address can share a network grant. Avoid trusting extra forwarded headers to compensate.

<details>
<summary>View example audit events</summary>

![Audit history with event details and client addresses](screenshots/audit.png)

</details>

## Operator controls

### Choose how the Knock portal responds to denied visitors

Open **Settings → Security → Knock portal responses** in the private admin portal. Expand the current default to change it or create a page. Existing installations start with **Standard**. Changing a response does not block or allow any address by itself.

<details>
<summary>Find the default response and saved pages in Security</summary>

![Registration Secret, Knock portal responses and Audit & retention](screenshots/security.png)

</details>

| Choice | Result for a blocked visit to the portal home page |
| --- | --- |
| Standard | HTTP 403 with a generic Forbidden message |
| Stealth | HTTP 404 with plain text and no site branding |
| Custom | A named page with your portal title, logo and colours, served with HTTP 403 or 404 |

Choose **New custom page**, enter an internal name, select a status, then write a heading and message. **Preview with sample data** uses a documentation address and sample reason. Save up to 30 pages. Choose one as the default or assign it to individual IP, CIDR, imported list or country rules. Editing a template changes every rule using it. Reassign those rules and the default before deleting a template.

Use plain text. For example, a heading of `%site% · Access restricted` and a message of `%reason% Contact %support% if you need help.` use the following values.

| Variable | Visible to the visitor |
| --- | --- |
| `%site%` | Portal brand name |
| `%status%` | Selected HTTP status |
| `%reason%` | Public reason entered on the rule, or a generic network or location explanation |
| `%ip%` | Address reported by the trusted proxy |
| `%country%` | Two-letter country code or Unknown |
| `%support%` | Portal support email, blank if unset |

The internal rule name and address list stay private. Only put information you intend to disclose in the public reason and template. A custom 404 still identifies your site. Use Stealth for an unbranded response.

Only rules that actually block this request participate. An explicit response takes precedence over inherited defaults. Among explicit matches, Stealth wins, followed by Standard, then the first custom IP rule in list order, then a custom country rule. Monitor-only, expired and exempt rules cannot change the response.

The portal default also controls whether invalid public routes and untrusted portal requests receive a plain 404 in Stealth mode. Untrusted requests never receive a branded page. The admin listener, protected app ForwardAuth responses and bearer-key renewal API keep their existing behaviour. Requests still reach Knocknock. Use [Traefik rate limiting](INSTALLATION.md) to reduce traffic before it reaches the container.

**Audit blocked portal requests** records the client IP, matching rule, response type and status. Repeated entries for the same IP, rule and status are limited to one per minute, with a maximum of 120 entries per minute across the service. This setting only affects audit records.

These optional settings use the existing portal and block files. Back up the data volume before upgrading. An older image ignores the response choices and may drop them when saving rules. Rolling back keeps the existing network restrictions but restores the earlier denial responses.

### Review and revoke access

Expand **Access → How access works** for the protected application decision order. Use **Settings → Network diagnostics** for the outcome of a specific IP and application.

**Access → Active allows and limits** lists effective permanent IPs and networks and unexpired grants by source, address, application and expiry. A grant can be blocked by a deny rule or emergency pause. Choose **Refresh** to reload current grants. Permanent entries and addresses covered by permanent networks are read-only here, including environment overrides.

<details>
<summary>Compare permanent and temporary entries</summary>

![Active allows and limits with permanent, browser, API key and DNS entries](screenshots/grants.png)

</details>

**Revoke** affects only the selected source. A browser can knock again, an API key can renew, and a domain can restore an address at the next DNS refresh. Other addresses for that domain stay intact. For a lasting change, revoke the device or key, or edit the domain rule. Other sources may still grant access to the same IP. Existing connections can continue.

In Users, Copy link retrieves a pending single-use invitation without changing its lifetime. Replace link invalidates the old one. Pre-upgrade links still work until redeemed or expired but cannot be copied. Keep /data/invitation.key private with your backups. It is used to reproduce new pending tokens. Replacing the key prevents copying outstanding links.

Preview home shows the selected user's enabled applications, branding and icons in grid or list view. Dates and IP are illustrative. It does not enroll a device or change access.

Pause all access persists until an administrator selects Resume access. ForwardAuth rejects subsequent requests including permanent IPs and existing browser or automation grants. Renewals and enrollment are blocked. Current grants keep expiring while paused. Administration remains available. Existing connections and routes that bypass knocknock are unaffected. Revoke any compromised keys and devices before resuming.

## Application icons

In Apps choose Add application or Edit. The sample shows your current uploaded image, selected Microsoft Fluent icon, or name initial. Use the search box under Choose a Microsoft Fluent icon and select a symbol. Save the application. Use initial removes a custom image or icon. Images stay in the private data volume. The Docker image bundles the Fluent System Icons package locally under the MIT license (see FLUENT-LICENSE.txt).

The checkerboard in the editor shows transparent pixels. Use Trim padding to crop unused transparent margins. Remove white border clears near-white pixels connected to the edges and trims the result. These optional edits produce a PNG up to 240 pixels on the longest side. Review the preview, especially if the artwork has white edges. Undo edits restores the selected source before saving. Unedited uploads keep their original bytes.

## Portal colours and icons

In **Settings → Appearance**, choose Light, Dark or Follow browser. Follow browser responds to preference changes while the page is open. Existing installations start with their saved accent. Each palette has its own Ocean, Violet and Copper presets, colour pickers, contrast warning and reset. Check both previews, then select **Save portal settings**. A background image covers the page colour. Browser theme colour affects supported browser controls. The saved palette applies to the admin sign-in, administration pages and user portal. Check the contrast warnings before saving. Return to an open user portal tab to refresh its colours. Each mode has its own palette, so customise both when using Follow browser.

Your existing portal logo is separate from the browser icon. Under **Settings → Appearance → Browser and home screen icon**, upload a PNG, JPEG or WebP up to 2 MB, or select **Use saved portal logo** to make a copy. A square 512 px image works best. **Restore default icon** changes only the browser and home-screen artwork. Existing home-screen shortcuts may need to be removed and added again.

On a phone, open the regular portal address and use the browser’s Add to Home Screen command. The manifest launches the portal root. Avoid bookmarking an invitation URL. Access still requires the server to be online.

## Public requests

Open **Settings → Security → Registration Secret** to enable the request form and set the prompt and shared answer.

When enabled, **Request access** appears on the regular portal for browsers without a remembered account. Stopping access keeps the enrollment and the form stays hidden. A hidden field filters simple form bots. One pending request per normalized email stays in the queue for 24 hours. Submitting again from the original IP returns its reference. A different IP receives a separate reference linked to the same queue item. Only the five latest additional references are retained. Review the original details and verify the requester separately before issuing an invitation. The shared answer, email and reference alone do not verify identity.

### Review and approve

Open **Requests → Review**. A single enabled email match is preselected. If several accounts match or the matching account is disabled, choose an account manually. An unknown address opens **Create new user**.

- **New user** uses the usual account fields. The request supplies the email. Enter a unique display name, select at least one application and choose a return policy. Approval creates an enabled account and generates its invitation together.
- **Existing user** shows enrolled devices, the device limit and any current authorization. A warning appears if approval would replace an unused invitation. At the device limit, remove an old device before enrolling another browser.

Check the suggested device name and verify the requester independently. Confirm verification, generate the invitation and send it privately. The recipient can edit the device name during enrollment. Approval alone grants no network access.
