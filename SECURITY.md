# StockPulse security and privacy

## Using the dashboard

StockPulse simulates trades. It never needs brokerage credentials or access to real funds. You can use the dashboard without a key. Watchlists, alerts, screens and practice activity stay in browser storage. Anyone with access to that browser profile can read or change them. Save a backup before clearing site data.

| Quote mode | Who receives a personal Twelve Data key? |
| --- | --- |
| Closing prices and delayed widgets | No key required. TradingView hosts its own content in a sandboxed frame. |
| Personal minute updates | The tab sends the key directly to Twelve Data in a request header. The app may request AAPL to check coverage. |
| Optional streaming on the [hosted dashboard](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#intraday) | The StockPulse server also receives the key and up to six symbols to connect to Twelve Data. Leave the box unchecked to use only the direct connection. |

Use a separate, limited market-data key. Only enter it on a trusted HTTPS site. The app keeps the key in tab memory and clears it on disconnect or reload. The streaming relay uses headers for both connections, does not save or log keys in application code and disables response caching. Hosting and provider infrastructure can process request data. Keep network traces and diagnostic logs private.

**If you used streaming before v8.1.0**, rotate that key with Twelve Data as a precaution. The previous version included it in the WebSocket URL, which could appear in diagnostic logs. This is a precaution, with no confirmed disclosure.

## Reporting a concern

Use **Security → Report a vulnerability** on GitHub if available, or contact the repository owner privately. Include the release, affected feature and a redacted description of the impact. Never post keys, private logs or account data in an issue. Revoke any exposed key at its provider first.

## Deployment and maintenance

- The hosted [worker](v8/hosting/handler.mjs) serves a fixed list of files with browser security headers and isolates third-party widget scripts. The static GitHub Pages mirror has an HTML content policy, direct minute updates and no relay. Its HTTP headers are controlled by the hosting provider.
- The [relay](v8/hosting/relay.mjs) restricts origin, method, input size, subscription size, upstream destination and stream lifetime. Origin checks alone do not authenticate clients. Before scaling, configure rate and concurrency limits at the hosting layer and ensure that request headers are excluded from diagnostics.
- The [security workflow](.github/workflows/security.yml) runs on pull requests, pushes to `main` and weekly. It checks reachable Git history with redacted output, audits hash-locked forecast and scanner packages and runs offline V8 tests. Review changes to workflow permissions, pinned actions, locks and scanner exclusions. Scan the built artifact separately before deploying.
- Keep data-provider credentials out of the repository, static assets and build logs. Use the [V8 deployment steps](v8/README.md#release-checks) to test a candidate. Retain the previous build for rollback. Avoid re-enabling URL-based streaming when rolling back.

## Legacy research dependencies

As of December 25, 2026 the optional [V5 environment](requirements-v5.txt) resolved to LightGBM 4.7.0 ([CVE-2026-92786](https://www.cve.org/CVERecord?id=CVE-2026-92786)) and Pillow 13.0.0 ([CVE-2026-137940](https://www.cve.org/CVERecord?id=CVE-2026-137940)). The audit listed no fixed releases for either. Neither is required by the V8 site or daily forecast job. Keep V5 isolated, without production credentials, and use only trusted inputs. Recheck advisories before installing it.

Automated checks cover known advisories and detectable patterns. Review private GitHub security alerts separately and arrange independent assessment before handling sensitive financial data.
