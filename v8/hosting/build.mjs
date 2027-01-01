// Node 22+. Build one self-contained Worker from an explicit public file list.
// Usage: node v8/hosting/build.mjs OUTPUT.js [DIRECTORY_WITH_VERIFIED_SNAPSHOTS]
import { readFile, writeFile, lstat, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { validMarket } from '../public/market.js'
import { validModel as validFeed } from '../public/feed-validation.js'

const here = fileURLToPath(new URL('.', import.meta.url))
const publicDir = resolve(here, '../public')
const files = {
  'text/html; charset=utf-8': 'index.html privacy.html',
  'text/css; charset=utf-8':
    'alerts.css app.css compare.css heatmap.css monitor.css practice.css privacy.css screens.css studies.css widget.css workspace.css',
  'text/javascript; charset=utf-8':
    'alerts.js app.js charts.js compare-tools.js compare-view.js comparison.js download.js feed-validation.js forecast.js freshness.js heatmap.js intraday.js market.js minutes.js monitor.js personal-quotes.js practice-feed.js practice-view.js practice.js quote-channel.js refresh-clock.js screens.js session.js snapshots.js stream.js studies.js widget.js',
  'application/json; charset=utf-8': 'data.json history.json market.json venues.json',
  'image/svg+xml': 'icons.svg mark.svg',
  'text/plain; charset=utf-8': 'licenses.txt',
  'font/woff2': 'inter.woff2',
}
export async function bundle(snapshots = publicDir) {
  const assets = Object.create(null)
  for (const [type, names] of Object.entries(files)) {
    for (const name of names.split(' ')) {
      const file = join(['data.json', 'market.json'].includes(name) ? snapshots : publicDir, name)
      if (!(await lstat(file)).isFile()) throw Error('Invalid release file ' + name)
      let text = await readFile(file, type === 'font/woff2' ? 'base64' : 'utf8')
      if (name === 'index.html')
        text = text.replace('<head>', '<head>\n    <meta name="stockpulse-stream" content="v1" />')
      if (name === 'data.json' && !validFeed(JSON.parse(text)))
        throw Error('Invalid model snapshot')
      if (name === 'market.json' && !validMarket(JSON.parse(text)))
        throw Error('Invalid stock snapshot')
      assets['/' + name] = [type, text]
    }
  }
  const handler = await readFile(join(here, 'handler.mjs'), 'utf8')
  const relay = await readFile(join(here, 'relay.mjs'), 'utf8')
  return `${handler}
${relay}
const assets = ${JSON.stringify(assets)}
export default createHandler(assets,relay)
`
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = process.argv[2]
  if (!target) throw Error('Missing output file')
  const source = await bundle(process.argv[3])
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, source, { flag: 'wx' })
}
