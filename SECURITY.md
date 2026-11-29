# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.1.x   | Yes       |

## Reporting a vulnerability

Please open a **private** security advisory on GitHub, or email the maintainer listed on the repository profile.

Do **not** open a public issue for credential leaks or RCE reports.

Include:

- Affected version / commit
- Reproduction steps
- Impact assessment

We aim to acknowledge reports within 7 days.

## Hardening expectations

FreeFlow is local-first:

- Binds to `127.0.0.1` by default
- Requires a gateway bearer / `x-api-key` for `/v1/*`
- Encrypts provider secrets at rest (AES-256-GCM; Windows DPAPI for master key when available)
- Disables telemetry
- Redacts secrets from logs

If you find plaintext keys in logs, screenshots in docs, or accidental commits, treat that as a security incident and report it.
