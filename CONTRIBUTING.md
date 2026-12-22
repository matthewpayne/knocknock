# Contributing to Knocknock

Start with the [architecture map](docs/ARCHITECTURE.md) to find the code that owns a decision. The [development guide](docs/DEVELOPMENT.md) covers local tests and the [coding standards](docs/CODING-STANDARDS.md) explain what to document.

## Report a problem

For a suspected security issue, follow [SECURITY.md](SECURITY.md) privately. For other bugs, include the image version or commit, platform, expected result, observed result and the smallest reproducible example. Say which listener or application scope is involved. Use example hostnames and documentation addresses such as `192.0.2.10`.

Check screenshots, logs and browser addresses for private data before sharing them. Invitation fragments, setup keys, recovery codes, cookies, bearer keys and the contents of the data volume must stay private.

## Submit a change

1. Start a focused branch from the current main branch. For a new feature, describe the user problem, the default behaviour and what an existing installation will experience.
2. Reproduce a bug with a test before changing the implementation. For access changes, test both an allowed and a denied request. Include IPv6 and an expired grant where relevant.
3. Run the [local checks](docs/DEVELOPMENT.md#run-the-tests). For browser changes, describe the manual checks and include sanitized screenshots if helpful.
4. Update the relevant operator guide when a setting, command or workflow changes. Document any migration and rollback steps. Keep unrelated formatting and version changes separate.
5. Review `git status --short` and `git diff --cached` before submitting. This repository uses explicit allowlists. A new local file can pass your tests while remaining absent from the pull request or container.
6. Open a pull request explaining the change, why it is needed, which tests ran and what remains unverified. Mention changes to proxy trust, authorization precedence or persistent data explicitly.

The project uses the [MIT license](LICENSE). Retain attribution for third-party assets and include only material you have permission to distribute.
