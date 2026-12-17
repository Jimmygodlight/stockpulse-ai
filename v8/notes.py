"""Optional AI selection of verified context for today's paper signals.

One request per invocation with new picks. Only the pick tickers and candidate
facts leave the machine. Provider prose never reaches the published dashboard.
"""

import json
import os
import re
import sys
from http.client import HTTPException
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import HTTPRedirectHandler, Request, build_opener

PROVIDERS = {
    "openai": ("OpenAI", "gpt-4.1-mini"),
    "gemini": ("Gemini", "gemini-3.5-flash"),
}
HISTORY = {"growth", "roa", "return63"}


def _facts(row):
    options = {}
    if row.get("growth") is not None:
        options["growth"] = f"Year-over-year revenue growth was {row['growth']:+.1%}."
    if row.get("roa") is not None:
        options["roa"] = f"Annualized return on assets was {row['roa']:.1%}."
    prices = row.get("prices", [])
    if len(prices) >= 64 and prices[-64] and prices[-1]:
        change = prices[-1] / prices[-64] - 1
        options["return63"] = f"The stock returned {change:+.1%} over 63 sessions."
    if row.get("volatility") is not None:
        options["volatility"] = (
            f"Annualized volatility over 63 sessions was {row['volatility']:.1%}."
        )
    if row.get("beat") is not None:
        options["beat"] = (
            f"V7 estimates a {row['beat']:.1%} chance of beating SPY after costs "
            "over the next 40 sessions."
        )
    return options


class _NoRedirect(HTTPRedirectHandler):
    """Never forward a credential header to a redirect target."""

    def redirect_request(self, *args):
        return None


def _ask(provider, model, key, facts):
    prompt = (
        "Select two useful facts for each stock. Choose one historical driver "
        "(growth, roa or return63) and one risk or benchmark fact (volatility or beat). "
        "Lead with the more important fact. Highlight counterevidence when possible. "
        "Use only available IDs. Return only a JSON object mapping each ticker "
        'to two IDs, e.g. {"ABC":["beat","return63"]}. Choices follow.\n'
        + json.dumps(facts)
    )
    headers = {"Content-Type": "application/json"}
    if provider == "openai":
        url = "https://api.openai.com/v1/chat/completions"
        headers["Authorization"] = f"Bearer {key}"
        body = {
            "model": model,
            "store": False,
            "messages": [{"role": "user", "content": prompt}],
            "max_completion_tokens": 512,
            "response_format": {"type": "json_object"},
        }
    else:
        if not re.fullmatch(r"[A-Za-z0-9._-]+", model):
            raise ValueError("Invalid model name")
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        headers["x-goog-api-key"] = key
        body = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "maxOutputTokens": 1024,
                "responseMimeType": "application/json",
            },
        }
    request = Request(url, data=json.dumps(body).encode(), headers=headers)
    with build_opener(_NoRedirect).open(request, timeout=20) as response:
        result = json.loads(response.read(65536))
    if provider == "openai":
        return json.loads(result["choices"][0]["message"]["content"])
    return json.loads(result["candidates"][0]["content"]["parts"][-1]["text"])


def enhance(output: Path, provider: str) -> int:
    """Add notes atomically. Return zero if skipped or if enrichment fails."""
    if provider not in PROVIDERS:
        raise ValueError("Choose openai or gemini")
    label, default = PROVIDERS[provider]
    key = os.getenv(f"{provider.upper()}_API_KEY", "").strip()
    model = os.getenv(f"STOCKPULSE_{provider.upper()}_MODEL", default)
    if not key:
        print(
            f"No {provider.upper()}_API_KEY. Skipping optional notes.", file=sys.stderr
        )
        return 0
    feed = json.loads(output.read_text(encoding="utf-8"))
    picks = {p["ticker"] for p in feed["picks"]}
    if len(picks) > 3 or any(
        not re.fullmatch(r"[A-Z][A-Z0-9-]{0,10}", t) for t in picks
    ):
        raise ValueError("Expected up to three valid tickers")
    rows = {
        row["ticker"]: row
        for row in feed["stocks"]
        if row["ticker"] in picks and not row.get("note")
    }
    facts = {ticker: _facts(row) for ticker, row in rows.items()}
    if not facts or any(
        HISTORY.isdisjoint(f) or not (f.keys() - HISTORY) for f in facts.values()
    ):
        return 0
    try:
        result = _ask(provider, model, key, facts)
        if not isinstance(result, dict) or result.keys() != facts.keys():
            raise ValueError("Unexpected tickers")
        for ticker, ids in result.items():
            if (
                not isinstance(ids, list)
                or len(ids) != 2
                or sum(i in HISTORY for i in ids) != 1
            ):
                raise ValueError("Expected one historical fact and one comparison")
            rows[ticker]["note"] = " ".join(facts[ticker][i] for i in ids)
            rows[ticker]["noteProvider"] = label
        with TemporaryDirectory(dir=output.parent) as scratch:
            tmp = Path(scratch) / "notes.json"
            tmp.write_text(
                json.dumps(
                    feed, allow_nan=False, ensure_ascii=False, separators=(",", ":")
                )
                + "\n",
                encoding="utf-8",
            )
            tmp.replace(output)
    except (OSError, HTTPException, ValueError, TypeError, LookupError, RecursionError):
        print(
            f"{label} notes unavailable. Keeping local explanations.", file=sys.stderr
        )
        return 0
    return len(facts)
