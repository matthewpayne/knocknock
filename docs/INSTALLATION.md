# Install knocknock on TrueNAS

Review [storage and configuration](CONFIGURATION.md) and the [portal guide](PORTALS.md) before starting. Use the [Compose example](../compose.yaml) and the [Windows client](../scripts/Renew.ps1) from this repository.

## Before deployment

- Assumes Docker-based TrueNAS, one Traefik instance named ix-traefik-traefik-1 on the existing external Docker network proxy, Docker label discovery, and the websecure entrypoint with TLS enabled by default. Keep providers.docker.exposedbydefault=false. Verify the actual network and container names with sudo docker ps.
- Use a trusted certificate for knock.example.com and jellyfin.example.com. Resolve those names internally to your Traefik LAN address for testing on 8442. A staging certificate will fail Windows validation. Never disable certificate checks for a real key.
- Traefik must see the real client address. Use direct clients to Traefik. Leave forwardedHeaders.insecure and proxyProtocol.insecure off. Avoid another proxy or CDN in front. Verify addresses in the list command below before enabling external traffic. Do not use a setup where all clients appear as the same router or proxy.
- This release has no GeoIP filter. If Canada-only access is required, restrict BOTH routes at UniFi or another trusted edge before publishing. Check IPv6 separately. Keep alternate routes through Cloudflare, NPM, host ports and the Traefik dashboard inaccessible from the Internet. Only the router with this middleware is protected.
- Use only stationary trusted household PCs. Shared NAT authorizes everyone using that address to reach the Jellyfin login. With IPv6 a PC and TV often have different IPs. For shared IPv4 use an IPv4-only hostname path for both services and check both devices use the same public IP. Do not allow an entire IPv6 prefix.

## 1. Deploy the container

1. Create a dedicated private data directory under /mnt/POOL/knockknock/data, replacing POOL with your pool. Grant UID and GID 568 read, write and traverse access. Do not share this directory.
2. In a separate local copy of compose.yaml verify the image tag and replace the storage path, public and admin hostnames and LAN ranges. Use your actual Traefik container name and shared Docker network. Set the same hostname in a private copy of Renew.ps1 before installation. Never enter a real key into the example configuration.
3. TrueNAS Apps → Discover Apps → Install via YAML. Name it knocknock, paste the customized YAML and save. Use one replica and one key administrator at a time. Ensure Traefik and this container share the proxy bridge. The app publishes no host ports.
4. Check the proxy resolves in the container shell. Expect an IP address.

    node -e "require('node:dns').resolve4('ix-traefik-traefik-1',console.log)"

## 2. Manage keys from the knocknock container shell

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

Expect 403. A 200 or 302 at this point means the protection is missing. Do not publish. A 404 or 5xx indicates a route, Docker DNS or service problem. Check the Traefik and knocknock logs. Check that you are testing the correct proxy.

## 4. Install Windows renewal

Use Windows PowerShell 5.1 as the family member who normally signs in. Review Renew.ps1 first. Follow your local script signing and execution policy. From the scripts folder run

    .\Renew.ps1 -Install

Choose 8442 for LAN testing or 443 for a working external HTTPS route. Paste the household key at the hidden prompt. The script saves an encrypted Windows DPAPI credential and a copy of the script under the current user's LocalAppData `knocknock` folder (existing clients retain their `KnockKnock` folder and task name). It registers a limited interactive task, renews immediately, then runs every six hours and at logon. It retries failures after 15 minutes up to three times. The account must be signed in. A locked PC is fine. The task cannot renew during shutdown or sleep. Missed runs are requested at the next opportunity. If the address changes, run the script manually or wait for the next renewal.

    .\Renew.ps1 -Check
    .\Renew.ps1

Repeat the curl test. Expect Jellyfin's response, typically 302. Verify the observed IP and UTC expiry using list in the container. Test another source IP remains denied, then revoke the test key and verify the first IP gets 403 again. Existing open streams may continue. Reissue a fresh key and rerun Install for normal use. Test from an actual remote connection before relying on it. The LAN grant will not cover an external address.

To uninstall on Windows run the following from the scripts folder and separately revoke the key in the container.

    .\Renew.ps1 -Remove

## Operations

- POST /api/v1/knock remains available alongside the browser portal. A successful response includes expiry and application scopes. 401 means invalid key, 429 means the configured failure limit was reached, 403 can indicate paused access or a source trust problem, 503 suggests storage or Docker DNS failure. Add edge rate limits for public use.
- Port 9001 is for Traefik verification only. Never publish it. ForwardAuth requests only the application decision. If knocknock is down, requests must fail closed. Test this before publishing.
- To add another app, duplicate the three middleware labels with a unique name and /verify/APP path. Add the middleware to that app's router and issue keys with both scopes, e.g. issue family jellyfin abs. Restarting the service preserves active grants.
- No public DNS, port forwarding or UniFi settings are changed by this package. Verify your public port assignment separately.
- For local tests use Node 22, run `npm ci --ignore-scripts` and then `npm test` in a writable checkout.

## Restrict the admin router to the LAN

The supplied [Compose file](../compose.yaml) already includes both labels under `services.knock.labels`. For a LAN of `192.168.1.0/24`, use these values and set `ADMIN_CIDRS` under `services.knock.environment` to the same range. Replace the example subnet with your own trusted range in both places.

```yaml
traefik.http.middlewares.knock-lan.ipallowlist.sourcerange: "192.168.1.0/24"
traefik.http.routers.knock-admin.middlewares: "knock-lan@docker"
```

The first label defines the allowlist. The second attaches it to the `knock-admin` router only. Keep the public `knock` router separate. If your admin router already uses middleware, prepend `knock-lan@docker,` to its existing comma-separated list. Keep a single `middlewares` key per router.

By default, [Traefik IPAllowList](https://doc.traefik.io/traefik/reference/routing-configuration/http/middlewares/ipallowlist/) checks the remote address seen by Traefik. An upstream proxy or hairpin NAT can change that address. Check the source in Traefik access logs before changing the range. Allowing a shared proxy address can admit every client behind it.

Keep console access available while testing. Confirm that the admin login loads from the LAN and that an external connection, such as a phone on mobile data with Wi-Fi and VPN off, cannot reach the login page. A `403 Forbidden` means a request was denied. The hostname may still be reachable from the Internet.

## Traefik hardening checklist

1. Keep port 9001 on the private proxy network. Limit the admin hostname to management addresses at the firewall and Traefik. Verify that neither the admin hostname nor direct application ports are available from the public Internet over IPv4 or IPv6.
2. Confirm that KnockKnock sees the actual client address. Keep insecure forwarded header and proxy protocol trust disabled. Only trust explicitly configured upstream proxies. Confirm an unauthorized connection receives 403 before inviting users.
3. Use valid HTTPS certificates and redirect ordinary HTTP to HTTPS at the edge. After verifying certificate renewal and every service on the hostname, consider HSTS. Start with a short lifetime. Leave subdomain coverage and preloading off unless you have audited their wider impact.
4. Limit requests at the public portal router. Test with users sharing an address and tune the burst for normal page loads. Keep streaming routes and the private ForwardAuth endpoint separate.

Optional Docker label example for the public portal, assuming clients connect directly to Traefik. Merge with existing router middleware names instead of overwriting them. These labels are illustrative and are not enabled by the supplied Compose file.

```yaml
traefik.http.middlewares.kk-https.headers.stsSeconds: "300"
traefik.http.middlewares.kk-limit.ratelimit.average: "20"
traefik.http.middlewares.kk-limit.ratelimit.period: "1s"
traefik.http.middlewares.kk-limit.ratelimit.burst: "40"
traefik.http.routers.knock.middlewares: "kk-https@docker,kk-limit@docker"
```

Check the HTTPS response for Strict-Transport-Security before raising the lifetime. Retain the admin LAN filter when adding any headers to the admin router. See Traefik’s [Headers](https://doc.traefik.io/traefik/middlewares/http/headers/) and [RateLimit](https://doc.traefik.io/traefik/middlewares/http/ratelimit/) documentation.

The portal serves a permissive robots.txt so compliant search crawlers can read its noindex headers and HTML metadata. This is a search visibility preference. Keep access controls in place. See [Google’s guidance on noindex](https://developers.google.com/search/docs/crawling-indexing/block-indexing).
