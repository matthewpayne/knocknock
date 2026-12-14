# Security

KnockKnock grants access by IP address. Other people sharing an authorized address may reach the same sign-in page. Keep authentication enabled on each protected application.

- Restrict the admin portal on port 9002 to trusted LAN clients. Keep port 9001 private to Traefik.
- Verify the client IP received through Traefik. Close alternate routes to protected services and test denial from an unauthorized network.
- Protect the data volume and backups. Revoke exposed keys and invitations promptly. Never include credentials, invite URLs or personal configuration in a public issue.
- Report suspected vulnerabilities privately to the maintainer. Include the build version and sanitized reproduction steps.

See the [deployment checks](docs/INSTALLATION.md) before enabling external access.
