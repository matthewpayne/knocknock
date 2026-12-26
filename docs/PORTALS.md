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

## Accounts

- Add the launcher application with the same scope as the Traefik ForwardAuth path, for example jellyfin. A tile is only a link. Protect the actual service with its own middleware and retain the application's normal authentication.
- In Users, assign scopes and select a return policy. Default is a six-digit PIN on an enrolled device. One tap allows any person using that browser to renew. New invitation each time requires a fresh invitation after the grant lapses. Set the PIN yourself or leave it blank for user choice. A user cannot guess PINs from the public landing page.
- Choose Invite. Copy the single-use link or open a mail draft. Send it privately to the intended recipient. A replacement invalidates the previous link. Links expire in 24 hours. Deliver any assigned PIN separately. No email codes, automatic sending or public registration. A support email enables an invitation request draft.
- The browser opens the private fragment link and submits the PIN. The device cookie is Secure, HttpOnly and host-only. Each user has one active IP at a time. A new knock replaces the previous grant. The launcher appears for the active device. For PIN and one-tap accounts, **Renew for this network** stays visible during active access. Expand **Manage access** below the device expiry. **Stop for this network** ends your temporary grant and keeps the browser enrolled. Invitation-only accounts need another invitation. **Forget this browser** also removes the device. Changing a PIN or policy removes existing devices. Remember time can be inherited or customized for each account. Increasing the default does not extend already issued cookies.
- API keys each have a separate renewable IP. Automation or another portal account can still authorize a shared IP after disconnect. Permanent rules apply globally. Public IP grants do not identify individual people on a shared network.
- Portal data including PIN hashes, device token hashes, MFA secrets, branding and recent activity is stored in portal.json. The first portal startup copies config.json to config.pre-portal.json. The old config and grant files continue to work. Do not edit live data. Authentication rejections are logged to container output. The Audit page contains the latest 200 recorded actions.

### Recover a remembered browser with a passkey

After accepting an invitation, choose **Create a passkey**, confirm your six-digit Knocknock PIN and approve the device prompt. Existing remembered browsers can do this too. Each browser slot can have one passkey. Use a stable HTTPS portal hostname and a browser with WebAuthn JSON support. If the option is missing, the invitation and PIN flow still works. **New invitation each time** accounts always need invitations.

If the cookie expires or you clear site data, choose **Sign in with a passkey** and unlock your authenticator. This replaces the old cookie, restarts the configured remember period and ends any grant owned by that slot. A synced passkey moves the slot to the browser you just used. Knock with your usual PIN or one tap to authorize the current network. Normal grant duration, application permissions, device limits and network rules still apply. If all slots are occupied by other live browsers, ask the administrator to revoke an unused device.

- **Manage passkey → Remove passkey** requires your PIN and keeps the current browser enrolled. **Forget this browser** also revokes its passkey. Clearing site data alone leaves the passkey available.
- Administrators can open **Users → Linked access → Passkeys** to see creation and last sign-in dates, including keys for expired cookies. **Revoke passkey and device** retires both and ends that device's grant. Revoking the device, disabling the user, changing the return policy or resetting the PIN also removes associated passkeys. Send a fresh invitation if recovery is needed.
- Removing a registration does not delete the copy in a password manager. Remove that entry separately. The server stores the credential ID, public key, counter and timestamps in the device record in `portal.json`. Private keys remain with the authenticator.

No migration or new settings are required. Back up the data volume before upgrading. For rollback, revoke passkeys first and redeploy the previous image. Older images cannot manage passkeys and may retain their records until a later upgrade. Use invitations to enroll again.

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

## Operator controls

In Users, Copy link retrieves a pending single-use invitation without changing its lifetime. Replace link invalidates the old one. Pre-upgrade links still work until redeemed or expired but cannot be copied. Keep /data/invitation.key private with your backups. It is used to reproduce new pending tokens. Replacing the key prevents copying outstanding links.

Preview home shows the selected user's enabled applications, branding and icons in grid or list view. Dates and IP are illustrative. It does not enroll a device or change access.

Pause all access persists until an administrator selects Resume access. ForwardAuth rejects subsequent requests including permanent IPs and existing browser or automation grants. Renewals and enrollment are blocked. Current grants keep expiring while paused. Administration remains available. Existing connections and routes that bypass knocknock are unaffected. Revoke any compromised keys and devices before resuming.

## Application icons

In Apps choose Add application or Edit. The sample shows your current uploaded image, selected Microsoft Fluent icon, or name initial. Use the search box under Choose a Microsoft Fluent icon and select a symbol. Save the application. Use initial removes a custom image or icon. Images stay in the private data volume. The Docker image bundles the Fluent System Icons package locally under the MIT license (see FLUENT-LICENSE.txt).

The checkerboard in the editor shows transparent pixels. Use Trim padding to crop unused transparent margins. Remove white border clears near-white pixels connected to the edges and trims the result. These optional edits produce a PNG up to 240 pixels on the longest side. Review the preview, especially if the artwork has white edges. Undo edits restores the selected source before saving. Unedited uploads keep their original bytes.

## Portal colours and icons

In **Settings → Appearance and enrollment**, choose Light, Dark or Follow browser. Follow browser responds to preference changes while the page is open. Existing installations start with their saved accent. Each palette has its own Ocean, Violet and Copper presets, colour pickers, contrast warning and reset. Check both previews, then select **Save portal settings**. A background image covers the page colour. Browser theme colour affects supported browser controls. The saved palette applies to the admin sign-in, administration pages and user portal. Check the contrast warnings before saving. Return to an open user portal tab to refresh its colours. Each mode has its own palette, so customise both when using Follow browser.

Your existing portal logo is separate from the browser icon. Under **Browser and home screen icon**, upload a PNG, JPEG or WebP up to 2 MB, or select **Use saved portal logo** to make a copy. A square 512 px image works best. **Restore default icon** changes only the browser and home-screen artwork. Existing home-screen shortcuts may need to be removed and added again.

On a phone, open the regular portal address and use the browser’s Add to Home Screen command. The manifest launches the portal root. Avoid bookmarking an invitation URL. Access still requires the server to be online.

## Public requests

When enabled, **Request access** appears on the regular portal for browsers without a remembered account. Stopping access keeps the enrollment and the form stays hidden. A hidden field filters simple form bots. One pending request per normalized email stays in the queue for 24 hours. Submitting again from the original IP returns its reference. A different IP receives a separate reference linked to the same queue item. Only the five latest additional references are retained. Review the original details and verify the requester separately before issuing an invitation. The shared answer, email and reference alone do not verify identity.

### Review and approve

Open **Requests → Review**. A single enabled email match is preselected. If several accounts match or the matching account is disabled, choose an account manually. An unknown address opens **Create new user**.

- **New user** uses the usual account fields. The request supplies the email. Enter a unique display name, select at least one application and choose a return policy. Approval creates an enabled account and generates its invitation together.
- **Existing user** shows enrolled devices, the device limit and any current authorization. A warning appears if approval would replace an unused invitation. At the device limit, remove an old device before enrolling another browser.

Check the suggested device name and verify the requester independently. Confirm verification, generate the invitation and send it privately. The recipient can edit the device name during enrollment. Approval alone grants no network access.
