"""Build a static site and an offline copy that needs no HTTP server."""

import base64
import gzip
import shutil
from pathlib import Path


def build_site(output, web=None):
    web = web or Path(__file__).with_name("web")
    for asset in web.iterdir():
        if asset.is_file():
            shutil.copyfile(asset, output / asset.name)
    # One-click copy for the project portfolio. Only the generated research output is embedded.
    encoded = base64.b64encode(gzip.compress((output / "data.json").read_bytes(), mtime=0)).decode()
    script = (
        (web / "app.js")
        .read_text()
        .replace(
            'fetch("data.json")',
            f'Promise.resolve(new Response(new Blob([Uint8Array.from(atob("{encoded}"),c=>c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream("gzip"))))',
        )
    )
    csv = base64.b64encode((output / "metrics.csv").read_bytes()).decode()
    script = script.replace('href="metrics.csv"', f'href="data:text/csv;base64,{csv}"')
    html = (
        (web / "index.html")
        .read_text()
        .replace(
            '<link rel="stylesheet" href="style.css">',
            "<style>" + (web / "style.css").read_text() + "</style>",
        )
    )
    html = html.replace('<script defer src="app.js"></script>', "").replace(
        '<a class="link" href="StockPulse.html" download>Save dashboard ↓</a>', ""
    )
    (output / "StockPulse.html").write_text(
        html.replace("</body>", "<script>" + script + "</script></body>")
    )
