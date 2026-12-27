# StockPulse dashboard security and privacy review

Reviewed December 27, 2026. The [dashboard](https://stockpulse-v8.elated-basil-3696.chatgpt.site/) and [mirror](https://jimmygodlight.github.io/stockpulse-ai/) show public market data. The only application endpoint is the hosted site's optional quote relay. A practice account is a simulation in a browser profile. **Anyone who controls that profile can read or change its history.** Never accept a screenshot, backup or local balance as proof of a trade, payment or entitlement.

The review uses the applicable access control, validation, browser, data protection and API topics from [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/) and the [OWASP Top 10](https://owasp.org/www-project-top-ten/). It covers the current V8 code and release process. It is not a certification or a penetration test.

## Fourteen checks

| # | Concern | What StockPulse does | Evidence |
| --- | --- | --- | --- |
| 1 | Admin URL | The hosted app serves an explicit file list and quote route. There is no admin interface. Unknown paths return an empty 404 on the worker. | [Routing tests](../tests/test_v8_hosting.mjs) |
| 2 | Changing an ID | Stock links select public tickers from validated data. No URL selects another person's account. Invalid fragments return to the overview. | [Dashboard tests](../tests/test_v8_dashboard.mjs) |
| 3 | Keys in the browser | The shipped code requires no site API key. An optional user-supplied key is visible to that browser. The app clears the input on submission, dismissal, replacement and page exit. It uses headers and excludes keys from saved data and exports. | [Quote tests](../tests/test_v8_personal_quotes.mjs), [relay tests](../tests/test_v8_relay.mjs) |
| 4 | Price changes | Practice tickets recheck price and source or enforce the short-lived streaming quote lock. A manual price remains a labeled simulation. Visitors cannot write to the published forecast journal through the dashboard. | [Practice feed](../tests/test_v8_practice_feed.mjs), [publication](../tests/test_v8_publication.py) |
| 5 | Invalid quantities | The simulator validates positive whole shares, positive prices, available cash, owned shares, fees, dates and safe integer totals. It rebuilds balances from receipts. | [Ledger tests](../tests/test_v8_practice.mjs) |
| 6 | False payments | No billing, payment callbacks, cash deposits, withdrawals or broker orders exist. Virtual cash has no redemption value. | [Worker tests](../tests/test_v8_hosting.mjs) |
| 7 | Repeated redemption | No redemption service exists. A closed, replaced or already confirmed ticket cannot submit again. Confirmation also checks for changes to the saved book. | [Trade tests](../tests/test_v8_practice.mjs), [restore tests](../tests/test_v8_practice_backup.mjs) |
| 8 | Privileges at signup | There is no registration, role field or user administration API. Repository and hosting access are managed separately. | [Worker tests](../tests/test_v8_hosting.mjs) |
| 9 | Login codes | No StockPulse login, reset codes or session cookies are issued. Provider keys grant access at the provider and must be protected separately. | [Worker tests](../tests/test_v8_hosting.mjs) |
| 10 | AI instructions | No interactive AI endpoint exists. The optional operator tool sends ticker symbols and computed facts. It accepts only available fact IDs, rejects ambiguous or oversized responses and constructs wording locally. It cannot trade. | [Offline note tests](../tests/test_v8_notes.py) |
| 11 | Script in a name | No usernames. Issuer labels and annotations are bounded, validated and escaped on display. The application content policy restricts scripts and frames. | [Feed checks](../tests/test_v8_feed_validation.mjs), [rendering tests](../tests/test_v8_dashboard.mjs) |
| 12 | Misleading uploads | No photo or file upload service exists. The local JSON importer checks actual bytes, shape, dates, quantities and replay consistency before confirmation. Maximum 2 MiB and 10,000 trades. CSV downloads use defined names and types. | [Backup tests](../tests/test_v8_practice_backup.mjs), [CSV tests](../tests/test_v8_screens.mjs) |
| 13 | Private files in Git | Ignore rules and a separate index check cover environment files, private keys and personal exports. CI scans reachable history and both builds with redaction. Templates still need review. | [Index checks](../tests/test_v8_private_files.py), [workflow](../.github/workflows/security.yml) |
| 14 | Database queries | The app has no database connection or general query endpoint. The relay accepts only a small list of symbols and uses one fixed destination. | [Hosting](../tests/test_v8_hosting.mjs), [request validation](../tests/test_v8_relay.mjs) |

If accounts, real orders or payments are added, require server-side identity and ownership checks, authoritative prices and balances, authenticated payment notices and atomic duplicate prevention before enabling them. Local validation cannot provide those guarantees.

## Privacy and additional controls

- TradingView is off until the visitor enables a category. Individual charts, US leaders, watchlists and practice holdings have separate controls. Revoking access removes active frames for that category. Reloading clears permission. See the [privacy policy](../v8/public/privacy.html) and [widget tests](../tests/test_v8_intraday.mjs).
- The relay rejects ambiguous request bodies, mismatched byte counts and incompatible browser request metadata. It rejects redirected upgrades and conflicting subscription records. Unconfirmed heartbeats cannot keep a pending subscription alive. Requests expire and upstream error details stay out of browser responses.
- The [deployment guide](../v8/README.md#release-checks) covers the two release formats. The hosted site sends security headers. GitHub Pages controls its own HTTP headers and shares browser storage access with other projects on the same origin.

## Local verification and recovery

- 272 JavaScript and 335 Python tests passed, including 104 V8 Python tests also run separately with forecast dependencies. Simulated DOM checks covered the hosted, static and offline cases. No real user keys, paid model calls or live orders were used.
- The pre-release scan found no Gitleaks matches in the 119 commits scanned, the static assets or the generated worker. Filename checks found no matching private files in the history reviewed. Scanners cannot prove absence of secrets.
- A staged update, rollback and reapplication reproduced both release formats and preserved the data snapshots. The previous deployment was Sites version 27 and Pages commit `01f5cf7`. In an incident, prefer a corrected build retaining the consent controls. The old interface could automatically load third-party widgets. Follow the [recovery procedure](v8.1.1.md#release-and-recovery) without changing the public journal or local storage keys.

## Remaining risks and owner actions

| Priority | Action |
| --- | --- |
| High if applicable | Revoke an exposed provider key immediately. Rotate any key used for streaming before v8.1.0 as a precaution. Use only trusted browser profiles and extensions. Existing optional V5 research dependencies have [separate advisories](../SECURITY.md#legacy-research-dependencies). |
| Medium | GitHub reported `main` as protected. The integration could not read private Dependabot, code scanning or secret scanning alerts, or the repository's default Actions permissions. Review them in GitHub and confirm required checks and branch rules. |
| Medium | Confirm host log redaction, retention and deployment permissions. The relay's limits apply per worker. Configure aggregate quotas before expanding traffic. An origin check does not authenticate a client. Provider internals and live subscriptions were outside this test. |
| Local privacy | Practice backups are unencrypted and editable. Protect the files and use a separate profile on a shared computer. Disable optional feeds to stop new requests. Clearing local data cannot remove records already held by another service. |
