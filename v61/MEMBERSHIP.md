# Historical S&P 500 membership

The [bundled table](membership.csv) covers **January 1, 2010 through December 11, 2026**. It contains 843 membership intervals for 832 equity symbols, including earlier exits and reentries. The table reconstructs the index from historical sources. It cannot capture the exact information investors had at every close.

## Using dated membership

Add `--historical` to the research command to apply these intervals before cross-sectional ranks, rolling model fits and new picks for **all three portfolios**. Use [the recovery guide](RESTORE.md) to add prices and filings for more former constituents. Held positions still follow the simulator's exit rule after a company leaves the index.

```bash
python -m v61 --snapshot results/v5-inputs/20261213T205745Z --historical
```

For a later cutoff, pass `--historical path/to/membership.csv` with an updated history. Preserve the original rows and include corrections with verified effective dates. Each row uses an inclusive start and an exclusive end in New York calendar dates. A blank end marks continuing membership. Keep distinct nonoverlapping periods when an issuer rejoins. The loader converts periods in class symbols to hyphens and rejects overlapping records. Keep SPY out of the file.

For example, these rows show how ILMN left and rejoined. December 12 marks the first day outside the bundled snapshot.

```csv
ticker,start,end
ILMN,2015-11-19,2024-06-24
ILMN,2026-09-21,2026-12-12
```

## Reading the coverage audit

The audit checks whether each index symbol appears anywhere in the price file. A company can pass that check while lacking an opening quote, enough trading history or usable filings on a particular day. The report counts missing symbols across every covered session, even if the company entered and left between the annual counts.

| SPY session | Index symbols | Original 502-stock file | With 45 recovered stocks |
| --- | ---: | ---: | ---: |
| 2022-01-03 | 505 | 424 | 465 |
| 2023-01-03 | 503 | 438 | 476 |
| 2024-01-02 | 503 | 450 | 481 |
| 2025-01-02 | 503 | 464 | 486 |
| 2026-01-02 | 503 | 481 | 493 |
| 2026-12-11 | 503 | 502 | 502 |

Across those five years the original file lacked **90 distinct symbols**. Adding all 45 [recovered names](former.csv) leaves **45 missing**, including acquired, delisted and failed companies. Surviving firms with retrievable quotes remain overrepresented. Company actions, symbol reuse, sector changes and later source corrections can still bias the results. Sectors come from the supplied price metadata. Coverage counts vary with share classes and temporarily overlapping memberships.

## Sources and transformations

1. Start from Farrell J. Aultman's [historical intervals](https://github.com/fja05680/sp500/blob/a2430f2af0c79ddf0748e91de11bdeb1616ab5a7/sp500_ticker_start_end.csv) through August 18, 2026. His [source notes](https://github.com/fja05680/sp500/blob/a2430f2af0c79ddf0748e91de11bdeb1616ab5a7/README.md) describe the underlying data from Andreas Clenow and subsequent updates. Clip rows at January 1, 2010.
2. Extend with effective changes from [Historical components of the S&P 500](https://en.wikipedia.org/w/index.php?oldid=1390040279) and check the final symbols against the [List of S&P 500 companies](https://en.wikipedia.org/w/index.php?oldid=1390039731). Both pages are by Wikipedia contributors under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). We extracted dates and symbols, normalized identifiers, and checked changes against S&P Dow Jones Indices announcements. The Wikipedia-derived adaptation is available under that same license. This is an unofficial research dataset.
3. Apply effective trading dates, including temporary overlap between additions and removals. The linked notices below document specific corrections. The GPS exit uses February 3, 2022 from the historical changes table. Its linked reference there points to a different transaction, so that date remains less certain.
4. Convert periods to hyphens. Map historical names to the symbols used by the adjusted price series and merge contiguous intervals only. The aliases below describe the mappings in this snapshot. They do not guarantee corporate or economic continuity. When using a different data vendor, reconcile issuer identifiers and the share class before joining.

| Earlier ticker(s) | Price label | Earlier ticker(s) | Price label |
| --- | --- | --- | --- |
| HRS | LHX | TMK | GL |
| BHGE | BKR | HCP, PEAK | DOC |
| SYMC, NLOK | GEN | CBS, VIAC, PARA, PSKY | SKYD |
| BBT | TFC | JEC | J |
| UTX | RTX | ARNC | HWM |
| CTL | LUMN | MYL | VTRS |
| LB | BBWI | COG | CTRA |
| WLTW | WTW | BLL | BALL |
| FB | META | ANTM | ELV |
| PKI | RVTY | FI | FISV |
| RE | EG | ABC | COR |
| CDAY | DAY | FLT | CPAY |
| WRK | SW | MMC | MRSH |
| BK | BNY | SATS | ECHO |
| EQR | VMRK | | |

We separated the older uses of Q, SNDK, CEG, DELL, DOW, DD and DXC with an `-OLD` suffix. TT carries the historical Ingersoll Rand membership from November 17, 2010. The current IR label starts on March 3, 2020. TFCF and TFCFA distinguish the predecessor from FOX and FOXA. Each of the 45 recovered symbols has one interval in this file and a distinct SEC CIK outside the December 2026 member set.

### Selected effective date checks

| S&P Dow Jones Indices announcement | Membership treatment |
| --- | --- |
| [Fox](https://press.spglobal.com/2019-03-14-Fox-Set-to-Join-S-P-500-Adobe-to-Join-S-P-100) | FOX and FOXA entered March 19, 2019. Predecessor classes left March 20. |
| [Vontier](https://www.spglobal.com/spdji/en/documents/indexnews/announcements/20201005-1233159/1233159_ftvspin5nbl.pdf) | VNT entered October 9, 2020. NBL left October 12. |
| [Organon](https://www.spglobal.com/spdji/en/documents/indexnews/announcements/20210527-1385972/1385972_5-mrk.pdf) | OGN entered June 3, 2021. HFC left June 4. |
| [MasterBrand](https://www.spglobal.com/spdji/en/documents/indexnews/announcements/20221212-1460145/1460145_5fbhs.pdf) | MBC entered December 15, 2022 and left December 19. |
| [GE HealthCare](https://www.spglobal.com/spdji/en/documents/indexnews/announcements/20221228-1460542/1460542_ge5spingehc.pdf) | GEHC entered January 4, 2023. VNO left January 5. |
| [Veralto](https://www.spglobal.com/spdji/en/documents/indexnews/announcements/20230928-1466640/1466640_554-k-dhr-armk.pdf) | VLTO entered October 2, 2023. DXC left October 3. |
| [Solventum and GE Vernova](https://www.spglobal.com/spdji/en/documents/indexnews/announcements/20240327-1471355/1471355_5gemmm.pdf) | SOLV entered April 1, 2024 and GEV on April 2. VFC and XRAY left April 3. |
| [Okta](https://www.spglobal.com/spdji/en/documents/indexnews/announcements/20261030-1485650/1485650_kvue-ramp546.pdf) | The October 30 announcement added OKTA and removed KVUE effective November 4, 2026. |

## Upstream MIT notice

The [original license](https://github.com/fja05680/sp500/blob/a2430f2af0c79ddf0748e91de11bdeb1616ab5a7/LICENSE) for the historical interval source follows verbatim.

```text
MIT License

Copyright (c) 2019-2020 Farrell J. Aultman <fja0568@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

```
