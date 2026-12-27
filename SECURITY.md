# StockPulse security and privacy

Read the [privacy policy](https://stockpulse-v8.elated-basil-3696.chatgpt.site/privacy.html) for storage, optional data sharing, retention and deletion controls. The [dashboard security review](security/dashboard-review.md) covers 14 checks, evidence and remaining risks. See the [recovery procedure](security/v8.1.1.md#release-and-recovery) for rollback steps.

## Using the dashboard

StockPulse simulates trades. It never needs brokerage credentials or access to real funds. You can use the dashboard without a key. Watchlists, alerts, screens and practice activity stay in browser storage. Anyone with access to that browser profile can read or change them. Use [Back up or restore](v8/README.md#back-up-or-restore) before clearing site data. The file is unencrypted and contains simulated trade history only. Do not share it. Only restore files you trust.

When supported, Cache Storage keeps a copy of each public daily feed under `stockpulse-public-v1`. The app revalidates these files on load. A saved copy alone cannot trigger an alert. The cache excludes personal quotes, provider keys, provider response headers and private practice history. Clearing all site data also erases saved trades, so export a backup first.

| Quote mode | Who receives a personal Twelve Data key? |
| --- | --- |
| Closing prices and delayed widgets | No key required. TradingView embeds are off by default. After you enable a view, TradingView receives its symbols, display settings, host and connection details. Charts, leaders, watchlists and practice holdings have separate choices in each tab. |
| Personal minute updates | The tab sends the key directly to Twelve Data in a request header. The app may request AAPL to check coverage. |
| Optional streaming on the [hosted dashboard](https://stockpulse-v8.elated-basil-3696.chatgpt.site/#intraday) | The StockPulse server also receives the key and up to six symbols to connect to Twelve Data. Leave the box unchecked to use only the direct connection. |

Use a separate, limited market-data key. Only enter it on a trusted HTTPS site. The app keeps the key in tab memory and clears it on disconnect or reload. The streaming relay uses headers for both connections, does not save or log keys in application code and disables response caching. Hosting and provider infrastructure can process request data. Keep network traces and diagnostic logs private.

**If you used streaming before v8.1.0**, rotate that key with Twelve Data as a precaution. The previous version included it in the WebSocket URL, which could appear in diagnostic logs. This is a precaution, with no confirmed disclosure.

## Reporting a concern

Use **Security → Report a vulnerability** on GitHub if available, or contact the repository owner privately. Include the release, affected feature and a redacted description of the impact. Never post keys, private logs or account data in an issue. Revoke any exposed key at its provider first.

## Deployment and maintenance

- The hosted [worker](v8/hosting/handler.mjs) serves a fixed list of files with browser security headers and isolates third-party widget scripts. The static GitHub Pages mirror has an HTML content policy, direct minute updates and no relay. Its HTTP headers are controlled by the hosting provider.
- The [relay](v8/hosting/relay.mjs) restricts origin, method, input size, subscription size, upstream destination and stream lifetime. Origin checks alone do not authenticate clients. Each warm worker allows 24 concurrent requests, a burst of 48 attempts and refill of one attempt per second. Before scaling, configure site-wide rate and concurrency limits at the hosting layer and ensure that request headers are excluded from diagnostics.
- The [security workflow](.github/workflows/security.yml) runs on pull requests, pushes to `main` and weekly. It validates workflow syntax, checks reachable Git history and both builds with redacted output, audits four Python locks and runs offline V8 tests. Review changes to workflow permissions, pinned actions, locks and scanner exclusions. Repeat the artifact scan with the actual release snapshots before deploying.
- Keep data-provider credentials out of the repository, static assets and build logs. Use the [V8 deployment steps](v8/README.md#release-checks) to test a candidate. Retain the previous build for rollback. Avoid re-enabling URL-based streaming when rolling back.

## Legacy research dependencies

As of December 25, 2026 the optional [V5 environment](requirements-v5.txt) resolved to LightGBM 4.7.0 ([CVE-2026-92786](https://www.cve.org/CVERecord?id=CVE-2026-92786)) and Pillow 13.0.0 ([CVE-2026-137940](https://www.cve.org/CVERecord?id=CVE-2026-137940)). The audit listed no fixed releases for either. Neither is required by the V8 site or daily forecast job. Keep V5 isolated, without production credentials, and use only trusted inputs. Recheck advisories before installing it.

Automated checks cover known advisories and detectable patterns. Review private GitHub security alerts separately and arrange independent assessment before handling sensitive financial data.
