import unittest

import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits

from forecast.features import TARGETS, build_features, label
from forecast.metrics import metrics, paired_interval
from forecast.models import STACK, calibrate, evaluate_period, split
from forecast.opening import FEATURES, opening_features, score_open


def history():
    rng = np.random.default_rng(72)
    days = pd.bdate_range("2020-01-02", periods=640)
    bars = []
    for ticker in [*TARGETS, "QQQ", "AMD"]:
        close = 100 * np.exp(rng.normal(0, 0.02, len(days)).cumsum())
        opening = close * np.exp(rng.normal(0, 0.01, len(days)))
        bars.append(
            pd.DataFrame(
                {
                    "ticker": ticker,
                    "date": days,
                    "open": opening,
                    "close": close,
                    "high": np.maximum(opening, close) + 1,
                    "low": np.minimum(opening, close) - 1,
                    "volume": rng.integers(10000, 15000, len(days)),
                }
            )
        )
    return pd.concat(bars, ignore_index=True)


class ForecastTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bars = history()
        cls.panel = build_features(cls.bars)
        cls.dates = cls.bars.date.unique()

    def test_future_edits_do_not_change_features(self):
        changed = self.bars.copy()
        changed.loc[changed.date > self.dates[400], ["open", "high", "low", "close"]] *= 2
        before = self.panel.date <= self.dates[400]
        pd.testing.assert_frame_equal(self.panel[before], build_features(changed)[before])

    def test_bad_history_rejected(self):
        with self.assertRaisesRegex(ValueError, "duplicate"):
            build_features(pd.concat([self.bars, self.bars.iloc[:1]]))
        with self.assertRaisesRegex(ValueError, "missing trading sessions"):
            build_features(self.bars.iloc[1:])
        with self.assertRaisesRegex(ValueError, "Missing features"):
            label(
                build_features(
                    self.bars[~((self.bars.ticker == "QQQ") & (self.bars.date >= self.dates[420]))]
                ),
                1,
            )

    def test_labels_and_purging(self):
        data = label(self.panel, 5)
        stock = data[data.ticker == "NVDA"]
        self.assertEqual(stock.label_date.iloc[-1], self.dates[-1])
        self.assertEqual(stock.date.iloc[-1], self.dates[-6])
        self.assertEqual(stock.up.iloc[0], int(stock.close.iloc[5] > stock.close.iloc[0]))
        train, score = split(data, self.dates[300], self.dates[400])
        self.assertLess(train.label_date.max(), self.dates[300])
        self.assertEqual(len(score), 95 * len(TARGETS))
        self.assertEqual(set(score.ticker), set(TARGETS))
        self.assertLess(score.label_date.max(), self.dates[400])

    def test_fit_stack_and_holdout_isolation(self):
        data = label(self.panel, 1)
        with threadpool_limits(limits=1):
            past = evaluate_period(data, self.dates[320], self.dates[430])
            scored = evaluate_period(data, self.dates[430], self.dates[600], past)
            changed = data.copy()
            later = changed.date >= self.dates[430]
            changed.loc[later, "up"] = 1 - changed.loc[later, "up"]
            repeat = evaluate_period(changed, self.dates[430], self.dates[600], past)
        self.assertTrue(scored[STACK].between(0, 1).all())
        pd.testing.assert_frame_equal(scored.drop(columns="up"), repeat.drop(columns="up"))
        with self.assertRaisesRegex(ValueError, "Calibration"):
            calibrate(scored, scored)

    def test_coverage_and_matching_baseline(self):
        f = pd.DataFrame(
            {
                "date": self.dates[:4],
                "model": [0.85, 0.5, 0.15, 0.55],
                "up": [1, 1, 0, 1],
                "majority": [0.54] * 4,
            }
        )
        row = metrics(f, "model", 0.7)
        self.assertEqual(
            (row["calls"], row["coverage"], row["accuracy"], row["baseline_accuracy"]),
            (2, 0.5, 1.0, 0.5),
        )
        abstain = metrics(f, "model", 0.95)
        self.assertEqual(abstain["calls"], 0)
        self.assertNotIn("accuracy", abstain)
        self.assertTrue(np.isnan(paired_interval(f, "model")).all())

    def test_opening_only_uses_known_inputs(self):
        history = opening_features(self.panel)
        end = self.dates[-1]
        today = history[history.session == end]
        prior = history[history.session < end]
        # Replay the final morning with the final day's bar entirely removed.
        replay = opening_features(self.panel[self.panel.date < end], today)
        np.testing.assert_allclose(today[FEATURES], replay[FEATURES])
        np.testing.assert_allclose(
            score_open(prior, today).opening, score_open(prior, replay).opening
        )
        with self.assertRaisesRegex(ValueError, "next-session"):
            opening_features(self.panel, today)


if __name__ == "__main__":
    unittest.main()
