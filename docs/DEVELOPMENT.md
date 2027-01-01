# Developing Knocknock

Use a current Node.js 22 patch release with built-in `node:sqlite`, npm and Git in a separate writable checkout. Docker with Compose is useful for image testing. Use a full Git history for version calculations. Do not point a development instance at a live data volume.

## Run the tests

From the repository root, install the locked dependencies and run all four suites.

```sh
npm ci --ignore-scripts
npm test
```

The suites run in separate Node processes. Test data directories are created relative to the working directory. The portal tests start a loopback HTTP server and invoke the recovery command against disposable data. No production credentials, MaxMind account or registry login are required.

| Run one suite | Covers |
| --- | --- |
| `node tests/app.test.js` | Configuration migration, forwarded addresses, subnet boundaries, key grants and lockout |
| `node tests/portal.test.js` | Portal actions, assets, invitations, network policies, GeoIP fixtures, passkeys, MFA, recovery, denial responses and audit retention |
| `node tests/updates.test.js` | Release arithmetic, simulated registry responses, concurrent lookups and caching |
| `node tests/firmware.test.mjs` | USB inspection, erase verification, image validation and settings-preserving updates |

For a UI change, also run `node --check public/js/ui.js` and `node --check public/js/icons.js`. Syntax checks do not exercise browser interactions.

## Run both portals locally

Use Node.js 22, Git for Windows or OpenSSL 1.1.1+, and a desktop browser.
Run `npm ci --ignore-scripts` once, then `npm run dev`. No Traefik, Docker,
production configuration or existing account is required. The terminal
prints both URLs, the certificate fingerprint and a one-time setup key.
Open Admin first, create a local administrator with that key and leave
the public URL prefilled. Use a test password. In Users, create an
invitation to exercise the visitor flow. Never share the setup key.

| Command | Admin | Visitor |
| --- | --- | --- |
| `npm run dev` | [Personal Admin](https://knock-admin.localhost:8443) | [Personal portal](https://knock.localhost:8443) |
| `npm run dev:demo` | [Demo Admin](https://knock-admin-demo.localhost:8444) | [Demo portal](https://knock-demo.localhost:8444) |

The demo has its own setup key. On first use it creates fictional users, an
application, a remembered device, a grant and a sample subnet. The example
application URL is intentionally unreachable. Both profiles persist between
runs. Node watches loaded server modules and restarts when they change,
ending active in-memory sessions. Refresh after editing CSS or browser JS.
Restart after editing the HTML shell. Stop the server with Ctrl+C.

### HTTPS and private data

Each profile generates a self-signed certificate in its own `certificates`
folder. The launcher never installs a certificate authority or changes browser
trust settings. Browsers can show a certificate warning. For trusted HTTPS
and passkey testing, supply a locally trusted certificate and matching private
key named `cert.pem` and `key.pem` covering both hostnames of the profile.
Keep certificate keys private. Use a browser that resolves subdomains of
`.localhost` to loopback.

On Windows the profile folders are `%LOCALAPPDATA%\Knocknock\dev` and
`%LOCALAPPDATA%\Knocknock\demo`. Elsewhere look under
`$XDG_STATE_HOME/Knocknock` or `~/.local/state/Knocknock`. Each profile's
`data` folder contains the standard config.json, portal.json, setup.json
(until setup), authorizations.json and audit database. Edit settings through
Admin. Never copy deployment data or credentials here.

- Stop the selected server before importing or resetting.
- `npm run dev:import -- "path/to/config.json"` replaces only numeric access
  limits and permanent IP rules from a version 1 file after typing `IMPORT`.
  It excludes API keys, accounts, sessions and branding. Use synthetic data.
- `npm run dev:reset` archives the personal data folder and initializes an
  empty profile after typing `RESET`. Use `npm run dev:reset -- --demo` to
  recreate demo data instead. Archives contain private settings.
- `npm run test:dev` tests both host boundaries with disposable local data.

Only loopback accepts requests. The launcher simulates the proxy using
192.168.250.10 for Admin and 192.0.2.20 for visitors. Forwarded headers from
the browser cannot choose either IP. Test the real authorization engine via
`POST /api/v1/knock` and `GET /verify/<slug>` on the local visitor hostname.
This does not exercise Traefik or start scheduled DNS and GeoIP refreshes.
Explicit external lookups and USB writes can still affect real services or
hardware. Local development scripts are excluded from the production image.

### VS Code

Open the repository root. In **Run and Debug**, select **Knocknock: Local
portals** or **Knocknock: Demo portals** and press F5. The debugger opens Admin
and prints the setup key in the Debug Console. Stop debugging before running
the equivalent watch task. **Terminal → Run Task** includes dependency setup,
both servers, tests, import, reset, firmware packaging and the USB installer.
The USB task uses the packaged firmware in this project’s firmware/dist/ folder. No credentials belong in VS Code settings.

## Build the companion package

Use the pinned pioarduino project and Python 3.12 in a virtual environment.
From the repository root run the following commands.

```sh
python -m pip install pioarduino==6.2.0
pio run --project-dir firmware/esp32 --environment esp32-c3-supermini
npm run firmware:package
node tests/firmware.test.mjs
```

The packager checks the chip, version, application size, NVS padding, boot
records and partition layout. It writes `factory.bin`, `update.bin` and
`manifest.json` under `firmware/dist/`. Generated files stay out of Git.
A clean checkout runs simulated tests and leaves the installer unavailable
until packaged. Rebuild after source changes and before local Docker builds.
The portal serves these files only to an authenticated administrator.

GitHub Actions builds the package for pull requests targeting main, pushes
to main, version tags and manual runs. Download the
`knocknock-esp32-c3-supermini` workflow artifact to inspect it. The publish
job downloads this exact artifact before building both Docker architectures.
The firmware version comes from `VERSION` in the C++ source and is independent
of the server version. Bump it when releasing firmware changes.

## Test USB installation locally

After packaging the firmware, run `npm run usb:local` and open
[the USB installer](http://127.0.0.1:8787) in desktop Edge or Chrome.
Set `KNOCK_USB_PORT` to choose another loopback port. This standalone
page uses the Admin installer without starting the portals or loading a
data volume. Use **Advanced → Inspect chip via USB** for a read-only
check. Confirmed writes affect the physical board. Stop with Ctrl+C.

## Build and test the image

```sh
docker compose config -q
docker build --target test -t knock-tests .
docker run --rm knock-tests
docker build -t knocknock-local .
```

The test stage runs the suites inside the image. The final stage runs under UID and GID 568. The example Compose file references a published image. To test local code, use a private copy of the example with `image: knocknock-local`, distinct test hostnames, unique router names and an isolated writable data mount. Never reuse production service aliases on the same proxy network.

## Exercise the portal

For end-to-end tests, follow the [installation guide](INSTALLATION.md) with a test Traefik instance, valid HTTPS origins and a test application. Direct browser access to a Node listener skips the proxy context the server requires. The loopback test harness simulates the trusted listener and headers.

1. Verify an unauthorized client cannot reach the protected application or the management site.
2. Enroll a test user and confirm **Settings → Network diagnostics** agrees with the actual protected route. Verify the application still asks for its own login.
3. Revoke the test grant and check the next request from an address with no other grant or permanent allow.
4. For UI work, check the public and management pages at narrow and desktop widths. Test both colour modes, keyboard navigation, error messages and state after reload.
5. For persistence changes, restart the test instance and check grants, settings and the upgrade path using synthetic data.

## Adding a file

The root [Git allowlist](../.gitignore) starts by ignoring everything. Add an exception for each intended source file and any new parent directories. Use `git check-ignore -v <path>` and `git status --short` to confirm the result. For image files, check the [Docker context](../.dockerignore) and [Dockerfile](../Dockerfile) too. For a new browser asset, review the route map, content type and security headers in `src/portal.js`.

## Release checks

Run `node scripts/release.js` on a full checkout to calculate the version for the current commit. It reads the committed package version and counts first-parent commits since the version line changed. Uncommitted edits do not affect it.

The [workflow](../.github/workflows/publish.yml) validates Compose, runs image tests, checks a disposable container and publishes Linux amd64 and arm64 images. A push to main can publish a new version even for documentation changes. Use a review branch for work in progress. See the [release notes in the README](../README.md#automatic-versions-and-updates) for tag behaviour.
