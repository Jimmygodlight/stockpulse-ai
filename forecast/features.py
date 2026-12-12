"""End-of-session features. Only label() may access later observations."""

import numpy as np
import pandas as pd

TARGETS = ("AAPL", "GOOGL", "MSFT", "NVDA", "SPY")
CONTEXT = ("QQQ", "XLK", "SMH", "IWM", "GLD", "TLT", "^VIX", "^TNX")
ORIGINAL = ["ret_1d", "ret_5d", "ret_20d", "volatility_20d", "sma_gap_20_50", "relative_volume"]
PRICES = ["open", "high", "low", "close"]


def market_features(prices):
    closes = prices.close.unstack("ticker")
    spy = closes.SPY.dropna()
    market = pd.DataFrame(index=spy.index)
    for n in (1, 5, 20):
        market[f"spy_{n}"] = spy.pct_change(n)
    market["spy_vol"] = market.spy_1.rolling(20).std()
    market["spy_trend"] = spy / spy.rolling(200).mean() - 1
    for ticker in CONTEXT:
        if ticker not in closes:
            continue
        # Use only past observations for short gaps on bond market holidays.
        s = closes[ticker].reindex(spy.index).ffill(limit=2)
        if ticker.startswith("^"):
            market[ticker] = s
            market[f"{ticker}_change"] = s.diff()
        else:
            market[f"{ticker}_1"] = s.pct_change(fill_method=None)
            market[f"{ticker}_5"] = s.pct_change(5, fill_method=None)
    return market


def stock_features(bars, market):
    bars = bars.reindex(market.index)
    c, v = bars.close, bars.volume
    r = c.pct_change(fill_method=None)
    sma = c.rolling(20).mean()
    vol = r.rolling(20).std()
    gap = bars.open / c.shift() - 1
    day_range = bars.high - bars.low
    delta = c.diff()
    features = pd.DataFrame(
        {
            "ret_1d": r,
            "ret_5d": c.pct_change(5, fill_method=None),
            "ret_20d": c.pct_change(20, fill_method=None),
            "volatility_20d": vol,
            "sma_gap_20_50": sma / c.rolling(50).mean() - 1,
            "relative_volume": v / v.rolling(20).mean() - 1,
            "gap": gap,
            "intraday": c / bars.open - 1,
            "range": day_range / c,
            "close_location": (c - bars.low) / day_range.where(day_range > 0, np.nan),
            "rsi14": delta.clip(lower=0).rolling(14).sum() / delta.abs().rolling(14).sum(),
            "band_position": (c - sma) / c.rolling(20).std(),
            "trend": c / c.rolling(200).mean() - 1,
            "drawdown": c / c.rolling(126).max() - 1,
            "vol_ratio": r.rolling(5).std() / vol,
            "shock": r / vol.shift(),
            "volume_z": (v - v.rolling(20).mean()) / v.rolling(20).std(),
            "beta": r.rolling(60).cov(market.spy_1) / market.spy_1.rolling(60).var(),
            "correlation": r.rolling(60).corr(market.spy_1),
            "weekday": c.index.weekday,
            "month_start": (c.index.day <= 3).astype(int),
        }
    )
    for n in (1, 5, 20):
        features[f"excess_{n}"] = features[f"ret_{n}d"] - market[f"spy_{n}"]
    features["residual"] = r - features.beta.shift() * market.spy_1
    features["close"] = c
    return features.join(market)


def build_features(raw):
    prices = raw[["date", "ticker", *PRICES, "volume"]].copy()
    prices["date"] = pd.to_datetime(prices.date, errors="raise")
    if prices.isna().any().any() or not np.isfinite(prices[PRICES + ["volume"]]).all().all():
        raise ValueError("Missing or non-finite values in price history")
    if (prices[PRICES] <= 0).any().any() or (prices.volume < 0).any():
        raise ValueError("Expected positive prices and nonnegative volume")
    prices = prices.set_index(["ticker", "date"], verify_integrity=True).sort_index()
    symbols = set(prices.index.get_level_values("ticker"))
    if missing := set(TARGETS) - symbols:
        raise ValueError(f"Missing target tickers: {sorted(missing)}")
    market = market_features(prices)
    frames = {}
    for name in sorted(symbols.difference(CONTEXT)):
        bars = prices.loc[name]
        if name in TARGETS and not bars.index.equals(market.index):
            raise ValueError(f"Check {name} and SPY for missing trading sessions")
        frames[name] = stock_features(bars, market)
    panel = pd.concat(frames, names=["ticker", "date"]).reset_index()
    return panel.replace([np.inf, -np.inf], np.nan)


def label(panel, horizon):
    if horizon < 1:
        raise ValueError("Horizon must be positive")
    lead = panel.groupby("ticker")[["date", "close"]].shift(-horizon)
    out = panel.assign(label_date=lead.date, up=(lead.close > panel.close).astype(int))
    complete = out.loc[lead.close.notna()].dropna()
    # Do not let missing context or undefined indicators silently cherry-pick
    # target dates after the 200-session warm-up.
    expected = (
        out.ticker.isin(TARGETS) & lead.close.notna() & (panel.groupby("ticker").cumcount() >= 199)
    )
    missing = out.loc[expected & ~out.index.isin(complete.index)]
    if not missing.empty:
        first = missing.iloc[0]
        raise ValueError(
            f"Missing features for {first.ticker} on {first.date.date()}. Check market history."
        )
    return complete.reset_index(drop=True)
