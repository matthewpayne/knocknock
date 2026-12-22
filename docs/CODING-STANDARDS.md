# Knocknock coding standards

Preserve behaviour when editing comments. Keep formatting, refactoring and functional changes separate so reviewers can see what changed.

## Document the decision where it is made

| Location | What belongs there |
| --- | --- |
| Source file header | SPDX license identifier and a short description of ownership, boundaries or external effects. Keep Git history and version numbers out of headers. |
| Exported functions | JSDoc with purpose, parameters, return value, side effects and meaningful failure conditions. Document a renamed export under its public name too. |
| Private helpers | A short description when the purpose, constraints or side effects are unclear. Skip obvious one-line helpers. |
| Shared records | Named JSDoc types in the owning module. Include units, optional fields and the meaning of sentinel values. |
| Large files | Balanced `// #region` and `// #endregion` comments around coherent groups. Use simple headings in CSS and deployment files. |
| Tests | Explain the scenario and expected behaviour. Let the assertions describe individual values. |

Use plain English. A useful comment explains what a maintainer must preserve. For example, record why a CIDR match cannot immediately end evaluation if an override rule may still apply. Avoid restating a condition line by line.

Use `SECURITY:` for trust boundaries, `IMPORTANT:` for behaviour that must survive edits and `NOTE:` for non-obvious context. Use `TODO` only for agreed future work and `FIXME` for a confirmed defect. Link a real issue when available.

## JavaScript

- Use the existing Node CommonJS and browser classic script conventions. Keep browser and server responsibilities separate.
- Use two spaces, single quotes, semicolons and trailing commas in multiline expressions where supported. Aim for lines around 100 characters. Preserve existing formatting outside the change.
- Use camelCase for functions and variables, PascalCase for named types and descriptive units for numeric values. Reserve uppercase names for shared fixed constants and environment keys.
- Prefer early checks at input boundaries. Document when a function mutates a snapshot, writes storage or returns sensitive data.
- Treat JSDoc as editor guidance. Keep runtime validation and tests for every input that crosses a trust boundary.

Example for a diagnostic caller using the existing result type:

```js
/**
 * Return only currently allowed applications in display order.
 * @param {import('./network').DiagnosticReport} report - All-scope check.
 * @returns {string[]} Application IDs.
 */
function allowedScopes(report) {
  return report.results.filter((entry) => entry.allowed).map((entry) => entry.slug);
}
```

## Other files

- **PowerShell** uses four spaces and full command names. Maintain comment-based help, parameters and safe examples. Check `Get-Help .\scripts\Renew.ps1 -Full` without installing the task.
- **CSS and HTML** use two spaces. Keep theme variables scoped, maintain readable contrast and label controls. Escape dynamic text and validate URLs separately.
- **YAML and Docker** use brief comments for required substitutions, trust assumptions, build stages and publication effects. Keep examples generic.
- **Documentation** uses relative links, fenced examples and the actual UI labels. Use UTF-8. Do not edit generated lockfiles or upstream license notices for style.

## Review access changes

Check both successful and rejected requests. Cover stale or revoked grants, permanent allows, enforced overrides, monitoring and emergency pause when relevant. Keep diagnostic decisions aligned with ForwardAuth. A launcher tile is presentation only.

Never place private hostnames, real user data, bearer credentials, invitation links, MFA seeds or recovery keys in comments, fixtures, screenshots or public issues. Follow [SECURITY.md](../SECURITY.md) for private reports.
