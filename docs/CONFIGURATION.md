# knocknock configuration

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
| DATA_DIR | Private data directory. Mount /data persistently for JSON files, keys, audit.sqlite and other [service data](ARCHITECTURE.md#storage-and-process-state). |

## Permanent addresses and CIDR ranges

Edit only the `permanent_ips` field in the existing config.json. Keep your users and settings. This example allows one IPv4 subnet, a single IPv4 address and an IPv6 subnet.

```json
"permanent_ips": ["192.0.2.0/24", "198.51.100.42", "2001:db8:12::/64"]
```

Alternatively set `PERMANENT_IPS` under the container environment and recreate the container. The environment value replaces the JSON list. Remove the variable to use JSON again. An empty value disables all permanent grants.

IPv4 prefixes range from 0 to 32 and IPv6 from 0 to 128. Use the network address for clarity. A /0 grants all addresses of that family. Invalid entries fail validation. Permanent rules have no expiry and apply across all protected applications. Only include networks you trust. A router address shared by multiple clients can unintentionally authorize them all.

## Management range warnings

Set `ADMIN_CIDRS` to the smallest set of trusted administrator addresses or subnets. Every entry is reviewed at startup and in the signed-in Overview, including ranges that did not match the current request.

| Example | What the warning means |
| --- | --- |
| `192.168.1.0/24` | Within private address space. Check that the whole subnet is appropriate for administration. |
| `172.0.0.0/8` | Extends outside private space. Only `172.16.0.0/12` in this range is private. |
| `172.16.0.0/12` | Entirely private but broad. Prefer the specific management subnet or host. |
| `fd00::/48` | Private IPv6 range wider than a typical /64 management segment. |

The breadth warning uses prefixes shorter than /24 for IPv4 and /64 for IPv6. It is advisory. Access still requires both a private client IP and a match in the configured list. Empty or malformed configuration can prevent access. Keep a separate console recovery path and check the container logs if sign-in is unavailable.

The trusted peer is the immediate proxy whose address matched the configured proxy DNS lookup. The administrator IP comes from the final forwarded address. Extra entries can indicate another proxy. One entry alone does not prove a direct path. Compare the displayed client address with the workstation you used. HTTPS reflects the forwarded protocol and does not validate certificates or backend transport. Verify firewall and router restrictions separately.

## Allow · Domain names

In **Access → Allow · Domain names**, add a hostname you control and select its applications. Each accepted A or AAAA record grants access to the matching source IP. All clients sharing that IP may reach the app. Avoid shared hosting, proxies, CDN names and hostnames controlled by someone else. Keep each application's own sign-in enabled.

- **Standard** applies all enforced IP and country rules.
- **Trusted** gives the assigned apps the same precedence as a permanent IP. Denials with override enabled still apply.
- **Monitor only** records answers and history without granting access.

Emergency pause wins in every mode. DNS entries apply to application checks. They do not bypass portal authentication or publish a new Traefik route. Use Network diagnostics to see which entries match an IP. A separate permanent allow or active grant may still give access after a DNS entry expires.

New entries expire after 90 days. Choose another local date and time or select **Never expires** for a stable hostname. Expiration is absolute and resolution does not extend it. A stale DDNS record that continues to resolve counts as a successful answer. Set a short expiration if ownership could change.

Expand an entry for record details, **Resolve now**, and address history. **Refresh all** checks enabled, unexpired entries with eligible applications. The existing data volume holds settings and cached records in portal.json, automation permissions in config.json and changes in dns-history.json. Keep these files private and back them up together.

### Settings → DNS

Encrypted DNS uses Cloudflare over HTTPS and retries Google on provider errors. An empty successful response or a missing name removes the previous answers for that record family immediately. There is no automatic plaintext fallback. Container and custom DNS use standard DNS and are useful for internal names. Selecting the public option sends queried names to public providers. Use custom DNS server IPs only from trusted sources.

| Setting | Default |
|---|---|
| Record families | A and AAAA |
| Automatic refresh | Shortest TTL bounded by 5 and 60 minutes |
| Manual interval | Enter 1–1440 minutes per domain, or 0 for automatic |
| Transient failure retry | 5 minutes |
| Maximum failure grace | 24 hours |
| Maximum usable addresses | 32 per name across both families |
| History | 90 days, up to 1,000 changes |

The scheduler checks due lookups every ten seconds. A timeout can retain the previous answers for the affected family until the grace deadline. Repeated errors never extend that deadline. Set grace to zero to fail closed immediately. Exceeding the address limit suspends the entire answer. Private RFC1918 and IPv6 ULA addresses require explicit opt-in. Loopback, link-local and other special-purpose ranges stay excluded. Saving resolver settings clears cached grants and starts fresh lookups.

### Linked API keys and domains

Use **Users → Edit** to review devices, grant addresses, keys and domains. Use **API keys → Edit** to associate an existing key. Independent credentials have their own application list. A linked credential inherits all current and future assignments or only the selected subset still assigned to that user. Disabling or deleting the user suspends linked access. Re-enabling the same user can restore unexpired grants. A new account with the same name does not inherit old credentials.

Editing a key ends its current grant. Renew using the same secret. Revoke the credential entirely if the holder should no longer use it. Existing keys remain independent until edited.
