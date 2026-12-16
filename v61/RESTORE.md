# Recovering prices and filings for former S&P 500 members

The [recovery list](former.csv) adds 45 former members to the December 11, 2026 price snapshot. The enlarged panel provides a sensitivity check on stock selection. **Survivorship bias remains.** All 45 still had identifiable tickers, adjusted prices through the cutoff and usable company facts. This misses many acquired, bankrupt and delisted issuers. Those omissions can materially affect returns.

## Run from a saved snapshot

From the project root, activate the forecast environment. Supply your own snapshot directory. The command also reads the original `bars/constituents.csv` and `facts/` from the same data collection.

```bash
python -m v61.restore --snapshot results/v5-inputs/20261213T205745Z --output results/restored
python -m v61 --snapshot results/restored --historical --earnings results/restored/earnings.csv
```

- Set `--members` and `--facts` if the original files are elsewhere. Keep the original snapshot and both caches to repeat the experiment.
- Missing former-member quotes and SEC Company Facts download to `results/v61-former/`. Change that location with `--cache`. Enter an identifying name and contact email only at the hidden SEC prompt. The report omits this information. [SEC fair access guidelines](https://www.sec.gov/about/developer-resources) apply.
- Add `--offline` to the first command to require every file in the local caches. An interrupted download can reuse completed cache entries. Use a fresh output path. Revisions, provider limits or disappearing tickers may prevent exact reproduction.
- The utility keeps the original CSV rows and appends former prices and filings to new files. It computes `earnings.csv` from both sets of SEC documents and records source hashes, restored tickers and counts in `restored.json`. Keep this manifest with the data. V6.1 requires [historical membership](MEMBERSHIP.md) when reading restored data.
- Adjusted bars must follow the SPY calendar from the first available price through the last session. Incomplete series or missing issuer records stop the build. A holding may outlast index membership. The simulation still needs prices through its exit.
- Each signal requires membership on that date and sufficient price and filing history. Adding a ticker does not guarantee it ever qualifies. The `added` column for new rows uses the first available interval overlapping the snapshot. The bundled timeline begins in 2010 and covers sessions through December 11, 2026. Later sessions require an updated membership file.

## Sources and caveats

The recovery list uses [SEC ticker and CIK mappings](https://www.sec.gov/files/company_tickers.json) and the [archived S&P 500 company lists](https://github.com/datasets/s-and-p-500-companies). The table gives the specific sector snapshots behind the list. Where the archive included a CIK, the CIK matched the SEC identifier. The 2021 archive provided names and sectors, so those identifiers came from the SEC mapping. The fixed sector labels can differ from the sectors assigned at the original signal dates. Provider corrections and ticker reuse can also affect historical comparisons.

| Archive lookup date | Symbols |
| --- | --- |
| [2021-12-20](https://github.com/datasets/s-and-p-500-companies/blob/bcced33a916862e79b6cc78069f9c987c3a7d246/data/constituents.csv) | AAP, IPGP, LNC, LUMN, NWL, PENN, PVH, UAA, VNO |
| [2023-09-20](https://github.com/datasets/s-and-p-500-companies/blob/e0e7ae833a1ff5b1111bce6e2b303cf0734f315c/data/constituents.csv) | ALK, DXC, SEDG |
| [2023-12-20](https://github.com/datasets/s-and-p-500-companies/blob/36abae771b2bd89d3e274ed32aa14d87a7694dcc/data/constituents.csv) | WHR, ZION |
| [2024-03-20](https://github.com/datasets/s-and-p-500-companies/blob/1b03709b5ab7f5ad1afd431152e4af72594bb8d8/data/constituents.csv) | RHI, VFC, XRAY |
| [2024-09-20](https://github.com/datasets/s-and-p-500-companies/blob/3755d22ab53f28bac4eab388165d87a8e409877d/data/constituents.csv) | AAL, BBWI, BIO, ETSY |
| [2024-12-20](https://github.com/datasets/s-and-p-500-companies/blob/0a6b42d3a55315dd075c6fa080c85b4ebb8f01c2/data/constituents.csv) | AMTM |
| [2025-03-20](https://github.com/datasets/s-and-p-500-companies/blob/d9cdc0646f0684b238d51b18ac240163aaf15110/data/constituents.csv) | BWA, CE, FMC, TFX |
| [2025-12-20](https://github.com/datasets/s-and-p-500-companies/blob/b61fb6f07286691ee86971cab9956182094aca1f/data/constituents.csv) | CZR, EMN, ENPH, KMX, LKQ, MHK, MKTX |
| [2026-03-20](https://github.com/datasets/s-and-p-500-companies/blob/409cfe9d4266177519aa1fc52b9311fa1df9fdf3/data/constituents.csv) | CAG, CPB, EPAM, LW, MOH, MTCH, PAYC, POOL |
| [2026-09-20](https://github.com/datasets/s-and-p-500-companies/blob/6806128f22e3d0157cfc4045d531c1b7a1feb23b/data/constituents.csv) | BLDR, CTVA, TAP, TTD |
