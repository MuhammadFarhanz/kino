# Security Policy

## Reporting a vulnerability

If you discover a security vulnerability in Kino, **please do not open a public GitHub issue**.

Instead, report it privately using GitHub's **Security Advisories** feature ("Report a vulnerability" in the repository's **Security** tab), or contact the maintainer directly.

Please include:
- A description of the issue and its potential impact
- Steps to reproduce (and affected OS / Kino version)
- Any suggested fix, if you have one

## Security notes for users

- Server tokens, optional TMDB keys, and qBittorrent / indexer credentials are stored locally on your device in the app's webview storage and are never sent to third-party analytics or telemetry servers.
- Only enable **Ignore self-signed SSL certificates** for trusted servers on your own private network.
