# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `0.1.x` | Yes       |

## Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities.

Instead, report security issues via:
- GitHub Private Vulnerability Reporting (Security tab -> Advisories -> Report a vulnerability), or
- Email to `igorinosa@gmail.com` with steps to reproduce, impact assessment, and any proof-of-concept payload.

You can expect an initial response within 72 hours.

## Built-In Security Boundaries

- **API Keys**: `GEMINI_API_KEY` is read exclusively by the Express server (`src/server.ts`) and never exposed to the browser bundle.
- **Server-Side Gate Enforcement**: `POST /api/registry` re-runs the full compiler pipeline and re-validates any client-submitted `aiProposals` via `validateAiProposal()` (blocking `unsafe`, `eval(`, `Command::new`, unbalanced delimiters, and unverified proposals).
- **SSRF & Path Traversal Guards**: `/api/packagist` validates `vendor/package` syntax, sanitizes PSR-4 directory segments, and restricts raw file downloads to `https://` URLs on `raw.githubusercontent.com` or `github.com`.
- **Untrusted PHP `eval()`**: Runtime PHP `eval()` calls are isolated as explicit `crate::Error::IsolatedEval` boundaries and never executed in the compiler or Rust evaluator.
