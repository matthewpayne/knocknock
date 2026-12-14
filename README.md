# KnockKnock for TrueNAS and Traefik

[![Build and publish](https://github.com/matthewpayne/knocknock/actions/workflows/publish.yml/badge.svg)](https://github.com/matthewpayne/knocknock/actions/workflows/publish.yml)
[![Docker image](https://img.shields.io/badge/GHCR-knocknock-blue)](https://github.com/matthewpayne/knocknock/pkgs/container/knocknock)
![Linux architectures](https://img.shields.io/badge/Linux-amd64%20%7C%20arm64-555)

Start with the [portal setup and upgrade guide](docs/PORTALS.md) for the user launcher, LAN-only administration, and existing installations. One container serves all three ports. No SMTP is required.

A household PC sends an HTTPS POST with a unique bearer key. A successful renewal authorizes its source IP for 24 hours. Keep Jellyfin authentication enabled. This experimental project has no independent security audit.

## Guides

- [Install on TrueNAS and connect Traefik](docs/INSTALLATION.md) using the [Compose example](compose.yaml)
- [Configure storage, permanent IPs and CIDRs](docs/CONFIGURATION.md)
- [Renew access from Windows](scripts/Renew.ps1) or [use the API](docs/API.md)
- [Security precautions](SECURITY.md) and [change history](CHANGELOG.md)

## Docker image

Use `ghcr.io/matthewpayne/knocknock:latest` after the main branch build succeeds. For reproducible deployments, replace `latest` with the tested commit SHA. Version 1.0.0 only accepts individual addresses. The package owner must allow public pulls in GitHub Packages or configure authenticated pulls. GitHub Actions tests the service, smoke tests its AMD64 container and builds Linux AMD64 and ARM64 images. Forks publish under their own repository name. Keep private files outside the repository.

## Automatic versions and updates

The authenticated admin Overview shows the installed version, Git revision, architecture and build timestamp. Opening Overview asks the server to compare the running build with the published public GHCR image index for `latest`. The server makes anonymous HTTPS requests to ghcr.io using the image repository name. No portal credentials or user data are sent. Results are cached for six hours in memory (five minutes after a failure). Check for updates refreshes after a 30-second minimum interval. This does not change the installation. Back up /data, pull the indicated version or full commit tag and redeploy in TrueNAS. The TrueNAS iX App version is separate.

Use a regular commit and push to main. Include package.json, package-lock.json and the workflow together. The release base is the version in package.json. Actions adds one patch per first-parent commit since the version line last changed. A base of 2.1.0 yields 2.1.0, 2.1.1, 2.1.2 and so on. Multiple commits pushed together can skip numbers. Rebuilding a commit keeps the version. For a new major or minor series run `npm version 2.2.0 --no-git-tag-version` with the intended new version and commit both package files. Keep the version line formatting stable and avoid rewriting main history.

The head build publishes the full commit SHA, exact version, moving minor, major and latest tags. For example, 2.1.0, 2.1, 2 and latest. Manual Git tags are optional and must match the calculated version prefixed by v. Local unversioned builds show the package base and skip remote checks. To see the calculated version of the most recent commit, run `node scripts/release.js` from a full checkout.

## Development

Use Node 22 in a writable checkout. Run `npm ci --ignore-scripts` and `npm test` from the repository root. To test the container, run `docker build --target test -t knock-tests .` followed by `docker run --rm knock-tests`. A normal `docker build -t knocknock .` produces the production image.

Server modules live in `src/` and browser assets in `public/`. The portal serves explicitly mapped URLs. Add new files to the appropriate ignore-file allowlists. Keep local configuration, credentials and data outside this checkout.

The bundled Fluent icons use the [Microsoft Fluent UI license](licenses/FLUENT-LICENSE.txt).
