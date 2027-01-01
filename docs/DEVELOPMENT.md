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
