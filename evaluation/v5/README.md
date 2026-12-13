# StockPulse V5 · Model comparison

[Download the offline dashboard](https://raw.githubusercontent.com/Jimmygodlight/stockpulse-ai/main/evaluation/v5/dashboard.html) · [All 16 trials](validation.csv) · [Run metrics](report.json) · [Model manifest](model.json)

Save the HTML file and open it locally. Expand the sections to inspect transaction costs, the watchlist, trial scores and training dates.

![Historical comparison of V5, V4 and SPY](dashboard.png)

## Decision

Keep V4 as the reference. V5 beat SPY in validation (29.64% vs 27.66%) but lagged by 4.83 percentage points in the later replay. The 95% block bootstrap interval for excess return spans −30.11 to +16.47 percentage points. Neither model establishes an edge. These dates were already examined in V4. A future paper run with frozen rules is needed for independent evidence.

| Goal | Jan 2, 2025 – Dec 10, 2026 | Outcome |
|---|---:|---|
| Win at least 58% | 52.87% of 1,341 closed trades | Miss |
| Win 70% on high scores | 53.16% of 553 trades | Miss |
| Outperform SPY after costs | 17.14% vs 21.97% | Miss |
| Keep maximum drawdown below 20% | 17.71% | Pass |

The high-score threshold is the 90th percentile of closed validation trades. The share above it rose to 41% in the replay. This shift makes the label less selective. Scores are relative ranks and convey no calibrated probability. Many positions overlap. Current index members and sectors introduce survivorship bias. This snapshot ends a session earlier than the V4 VM report, so the dashboard reruns both strategies on the same dates.

## Load the original model or run V5.1

The current CLI trains [V5.1](../v5.1/README.md). For the original 16-trial training code, see [the V5 release](https://github.com/Jimmygodlight/stockpulse-ai/tree/2f770830750368af5ce1f58a909bfb8bea4235c0).

From the repository with V4's us.csv and filings.csv and the activated Python environment, run

```bash
python -m pip install -r requirements-v5.txt
python -m v5 --jobs 6
```

Use two workers on smaller machines. If LightGBM reports a missing libgomp.so.1 on Debian, install libgomp1 with apt. Each run creates a new directory and ZIP in results/v5. Download the printed ZIP using SSH **Download file** before deleting the VM. It contains the model, manifest, dashboard, trades, curves, watchlist and diagnostics. Keep your source CSVs separately for reproducibility. Training ends after one run. VM shutdown and GitHub publication are separate.

To rank the most recent session with the published model, supply both CSVs ending on or after December 10, 2026 and run

```bash
python -m v5 --load evaluation/v5
```

Replace evaluation/v5 with an extracted run directory to use your own model. Load only trusted artifacts. The manifest records package versions and input hashes. The loader checks model hashes and feature names. The watchlist precedes cooldown, sector and portfolio constraints. No broker connection or live orders.

## Experiment design

- Annual walk-forward fits use up to 1,260 preceding sessions sampled every tenth session. Only completed 40-session outcomes enter training. The target subtracts the same-day eligible universe mean from clipped net returns. It measures relative performance against peers.
- XGBoost, LightGBM, CatBoost and an equal forecast blend compete at depths 3 and 5, with either zero or 50% weight on V4 growth momentum. Validation spans 2022–24. Reject halted runs, fewer than 250 trades, nonpositive returns or drawdowns of 20% or worse. Maximize net total return + 0.25 × Sharpe + 0.5 × worst calendar-year return.
- Depth-five CatBoost with a 50% blend won. The policy picks up to three distinct sectors per day with a ten-session ticker cooldown. Orders enter next open with five basis points per side. The simulator also tests higher fees. The exported model is a separate final refit for ranking after the replay.
- The workflow follows [QuantConnect's walk-forward approach](https://www.quantconnect.com/docs/v2/writing-algorithms/optimization/walk-forward-optimization) and uses local run manifests and artifacts for experiment tracking. [YC Requests for Startups](https://www.ycombinator.com/rfs) is a source of product ideas. The performance goals above are project targets.
