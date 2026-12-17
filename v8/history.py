"""Export only the dated historical curves and cost cases used by the browser."""

import csv
import json
from pathlib import Path

REPORTS = Path(__file__).resolve().parents[1] / "evaluation/v7"


def history():
    result = {}
    for cohort, folder in (("expanded", REPORTS / "expanded"), ("original", REPORTS)):
        report = json.loads((folder / "report.json").read_text(encoding="utf-8"))
        with (folder / "curve.csv").open(encoding="utf-8") as stream:
            rows = list(csv.DictReader(stream))
        result[cohort] = {
            "dates": [row["date"] for row in rows],
            "costs": report["costs"],
            "equities": report["equities"],
            "decision": report["gate"]["decision"],
            **{
                name: [round(float(row[name]), 2) for row in rows]
                for name in ("spy", "v6", "v7")
            },
        }
    return result


if __name__ == "__main__":
    Path(__file__).with_name("public").joinpath("history.json").write_text(
        json.dumps(history(), allow_nan=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
