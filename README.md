# KnockKnock for TrueNAS and Traefik

Start with the [portal setup and upgrade guide](PORTALS.md) for the user launcher, LAN-only administration, and existing installations. One container serves all three ports. No SMTP is required.

A household PC sends an HTTPS POST with a unique bearer key. A successful renewal authorizes its source IP for 24 hours. Keep Jellyfin authentication enabled. This experimental project has no independent security audit.

## Docker image

Use `ghcr.io/matthewpayne/knocknock:latest` after the main branch build succeeds. For reproducible deployments, replace `latest` with the tested commit SHA. Version 1.0.0 only accepts individual addresses. The package owner must allow public pulls in GitHub Packages or configure authenticated pulls. GitHub Actions tests the service, smoke tests its AMD64 container and builds Linux AMD64 and ARM64 images. Every push to main publishes latest and a commit tag. A Git tag such as v1.0.0 publishes 1.0.0. Forks publish under their own repository name. Keep private files outside the repository.

## First run and upgrades

Use one replica. The process runs as 568:568 and needs a writable private /data mount. Startup creates config.json and authorizations.json automatically. The initial configuration grants nobody access. Create keys in the admin portal or from the container shell. The built-in Docker health check tests all three listeners and JSON storage. It does not test Traefik, DNS or TLS.

Legacy user arrays are copied to config.pre-v1.json before conversion. Existing grants are retained. Invalid JSON, unknown versions and a conflicting backup during migration cause startup to fail. Inspect the logs and back up /data before upgrades. To roll back to the old app, restore the pre-upgrade dataset first.

```json
{
  "version": 1,
  "settings": {
    "authorization_hours": 24,
    "max_failed_attempts": 6,
    "lockout_minutes": 15
  },
  "permanent_ips": [],
  "users": []
}
```

Keep real users intact when editing. Stop the app before manual edits. Environment settings override the file without overwriting it.

| Variable | Effect |
|---|---|
| AUTHORIZATION_HOURS | 1–720 hours for new renewals. Keep above the six-hour Windows interval. |
| MAX_FAILED_ATTEMPTS | 1–100 invalid keys per source address before blocking further knocks. |
| LOCKOUT_MINUTES | 1–1440 minute fixed window starting at the first failed attempt. Counters reset on restart. |
| PERMANENT_IPS | Comma-separated IPv4 or IPv6 addresses and CIDRs. Replaces permanent_ips, including when empty. Matches bypass the knock for **every protected app**. |
| TRUSTED_PROXY | Traefik container DNS name on the shared network. |
| DATA_DIR | JSON directory. Defaults to /data. Mount it persistently. |

## Permanent addresses and CIDR ranges

Edit only the `permanent_ips` field in the existing config.json. Keep your users and settings. This example allows one IPv4 subnet, a single IPv4 address and an IPv6 subnet.

```json
"permanent_ips": ["192.0.2.0/24", "198.51.100.42", "2001:db8:12::/64"]
```

Alternatively set `PERMANENT_IPS` under the container environment and recreate the container. The environment value replaces the JSON list. Remove the variable to use JSON again. An empty value disables all permanent grants.

IPv4 prefixes range from 0 to 32 and IPv6 from 0 to 128. Use the network address for clarity. A /0 grants all addresses of that family. Invalid entries fail validation. Permanent rules have no expiry and apply across all protected applications. Only include networks you trust. A router address shared by multiple clients can unintentionally authorize them all.

## Before deployment

- Assumes Docker-based TrueNAS, one Traefik instance named ix-traefik-traefik-1 on the existing external Docker network proxy, Docker label discovery, and the websecure entrypoint with TLS enabled by default. Keep providers.docker.exposedbydefault=false. Verify the actual network and container names with sudo docker ps.
- Use a trusted certificate for knock.example.com and jellyfin.example.com. Resolve those names internally to your Traefik LAN address for testing on 8442. A staging certificate will fail Windows validation. Never disable certificate checks for a real key.
- Traefik must see the real client address. Use direct clients to Traefik. Leave forwardedHeaders.insecure and proxyProtocol.insecure off. Avoid another proxy or CDN in front. Verify addresses in the list command below before enabling external traffic. Do not use a setup where all clients appear as the same router or proxy.
- This release has no GeoIP filter. If Canada-only access is required, restrict BOTH routes at UniFi or another trusted edge before publishing. Check IPv6 separately. Keep alternate routes through Cloudflare, NPM, host ports and the Traefik dashboard inaccessible from the Internet. Only the router with this middleware is protected.
- Use only stationary trusted household PCs. Shared NAT authorizes everyone using that address to reach the Jellyfin login. With IPv6 a PC and TV often have different IPs. For shared IPv4 use an IPv4-only hostname path for both services and check both devices use the same public IP. Do not allow an entire IPv6 prefix.

## 1. Deploy the container

1. Create a dedicated private data directory under /mnt/POOL/knockknock/data, replacing POOL with your pool. Grant UID and GID 568 read, write and traverse access. Do not share this directory.
2. In a separate local copy of compose.yaml verify the image tag and replace the storage path, public and admin hostnames and LAN ranges. Use your actual Traefik container name and shared Docker network. Set the same hostname in a private copy of Renew.ps1 before installation. Never enter a real key into the example configuration.
3. TrueNAS Apps → Discover Apps → Install via YAML. Name it knockknock, paste the customized YAML and save. Use one replica and one key administrator at a time. Ensure Traefik and this container share the proxy bridge. The app publishes no host ports.
4. Check the proxy resolves in the container shell. Expect an IP address.

    node -e "require('node:dns').resolve4('ix-traefik-traefik-1',console.log)"

## 2. Manage keys from the KnockKnock container shell

    node /app/app.js issue parents jellyfin
    node /app/app.js list
    node /app/app.js revoke parents

Run only issue initially. Copy the key shown once into a password manager. Do not share it in chat, put it in a URL or enable Authorization header logging. Give each PC its own key. A stolen key allows renewal from another address until revoked. Revoke removes that key immediately for future checks. Issue a new key to replace it. A new IP replaces only that key's previous IP. Other keys can grant the same address independently.

The data directory contains config.json (key hashes and app scopes) and authorizations.json (IP grants). Files are atomically replaced. Grants are checked against expiry on every request and expired entries pruned at the next successful knock. Back up both files privately. Restoring older config can restore revoked keys. Key changes are read on every check. Do not hand-edit live grants.

## 3. Protect Jellyfin and test denial first

In TrueNAS Apps → Jellyfin → Edit → Labels Configuration, add the following label. If a middleware list already exists append knock-jellyfin@docker separated by a comma. Keep the existing HTTP Host rule, websecure entrypoint and internal service port 8096. Remove any competing TCP passthrough for this hostname.

    traefik.http.routers.jellyfin.middlewares = knock-jellyfin@docker

On a LAN PC with working DNS and trusted TLS, before issuing a renewal run

    curl.exe -i https://jellyfin.example.com:8442/

Expect 403. A 200 or 302 at this point means the protection is missing. Do not publish. A 404 or 5xx indicates a route, Docker DNS or service problem. Check the Traefik and KnockKnock logs. Check that you are testing the correct proxy.

## 4. Install Windows renewal

Use Windows PowerShell 5.1 as the family member who normally signs in. Review Renew.ps1 first. Follow your local script signing and execution policy. From the extracted folder run

    .\Renew.ps1 -Install

Choose 8442 for LAN testing or 443 for a working external HTTPS route. Paste the household key at the hidden prompt. The script saves an encrypted Windows DPAPI credential and a copy of the script under the current user's LocalAppData KnockKnock folder. It registers a limited interactive task, renews immediately, then runs every six hours and at logon. It retries failures after 15 minutes up to three times. The account must be signed in. A locked PC is fine. The task cannot renew during shutdown or sleep. Missed runs are requested at the next opportunity. If the address changes, run the script manually or wait for the next renewal.

    .\Renew.ps1 -Check
    .\Renew.ps1

Repeat the curl test. Expect Jellyfin's response, typically 302. Verify the observed IP and UTC expiry using list in the container. Test another source IP remains denied, then revoke the test key and verify the first IP gets 403 again. Existing open streams may continue. Reissue a fresh key and rerun Install for normal use. Test from an actual remote connection before relying on it. The LAN grant will not cover an external address.

To uninstall on Windows run the following from the extracted folder and separately revoke the key in the container.

    .\Renew.ps1 -Remove

## Operations

- POST /api/v1/knock remains available alongside the browser portal. A successful response includes expiry and application scopes. 401 means invalid key, 429 means the configured failure limit was reached, 403 suggests a source trust problem, 503 suggests storage or Docker DNS failure. Add edge rate limits for public use.
- Port 9001 is for Traefik verification only. Never publish it. ForwardAuth requests only the application decision. If KnockKnock is down, requests must fail closed. Test this before publishing.
- To add another app, duplicate the three middleware labels with a unique name and /verify/APP path. Add the middleware to that app's router and issue keys with both scopes, e.g. issue family jellyfin abs. Restarting the service preserves active grants.
- No public DNS, port forwarding or UniFi settings are changed by this package. Verify your public port assignment separately.
- For local tests use Node 22, run `npm ci --ignore-scripts` and then `npm test` in a writable checkout.
