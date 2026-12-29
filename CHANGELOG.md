# Changelog

## Unreleased

- Install blank ESP32-C3 SuperMinis and update existing companions over USB from Admin. GitHub Actions packages both firmware images and their checksums with each published container.

- Rename devices and API keys independently without rotating credentials. Edit multiple settings and Wi-Fi priorities in one encrypted update with ESP32 firmware 0.7.0.

- Distinguish requested and reported schedules. ESP32 firmware 0.6.1 confirms schedule changes promptly and preserves check-ins with older servers.

- Queue an encrypted backup Wi-Fi profile from Devices without disconnecting the ESP32. Firmware 0.6.0 reports saved profile counts and command results.

- Collapse IoT details under owner-first headings. Queue DNS changes from Devices with automatic rollback on failed check-in (ESP32 firmware 0.5.0).

- Schedule ESP32-C3 deep sleep from Knocknock Admin. Adjust check-in alerts and pending commands to the expected wake time. Default Automatic DNS to Cloudflare HTTPS fallback for new and legacy profiles without saved DNS preferences.

- Show companion status, uptime and firmware under Devices. Queue Identify and Restart for the next authorized check-in.
- Record major API renewal events by default. Add debug logging for every renewal and show the previous successful contact and elapsed time.
- Add automatic, custom and DNS-over-HTTPS resolver choices, optional secure fallback and support for separately provisioned hardware-backed credential encryption.

- Combine passkeys, password and authenticator settings under Credentials. Allow administrators to choose whether a verified passkey also requires an authenticator code. Existing MFA enrollments keep requiring it.

- Move default Knock portal responses and custom pages to Settings → Security. Keep individual rule overrides in Access and rename the request form section Registration Secret.
- Show administrator passkey registration and last use alongside MFA status. Explain forwarded address counts and hairpin NAT.
- Refresh the portal walkthrough and screenshots.

## Merged into main through PR #17

- **Portal responses (#17)** — Choose Standard, Stealth or named custom denial pages, override them per rule and optionally audit blocked visits. Group related settings under Appearance, Credentials and Security.
- **Mobile administration (#16)** — Use menus for navigation and actions. Choose a saved passkey from administrator name autofill on supported browsers.
- **Administration (#15)** — Sign in with administrator passkeys, review the access decision diagram, revoke individual grants and configure searchable SQLite audit history and retention.
- **Browser recovery (#14)** — Restore a remembered browser with a passkey before renewing access.
- **DNS and diagnostics (#12–13)** — Authorize changing addresses by domain, link automation keys to users and inspect access across applications.
- **Stopping access (#10–11)** — End a network grant while keeping the browser enrolled, or forget the browser entirely.

## Earlier changes

- Show build information and check for published updates in the admin portal.
- Add Fluent icon selection and transparent image previews.
- Organize server code, portal assets, scripts, tests and documentation into folders.
- Separate the Docker test target from the production image. Preserve the container CLI and data mount.
