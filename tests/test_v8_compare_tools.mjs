import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  comparisonRoute,
  comparisonHash,
  comparisonLink,
  comparisonCSV,
} from '../v8/public/compare-tools.js'

test('Comparison links describe one window, distinct tickers and no other browser state', () => {
  const hash = comparisonHash(['BRK-B', 'AAPL'], '3M')
  assert.equal(hash, '#compare/3M/BRK-B,AAPL')
  assert.deepEqual(comparisonRoute(hash.slice(1)), { period: '3M', tickers: ['BRK-B', 'AAPL'] })
  assert.deepEqual(comparisonRoute('compare/1d/nvda'), { period: '1D', tickers: ['NVDA'] })
  assert.equal(
    comparisonLink('https://example.org/site/?source=private#practice', hash),
    'https://example.org/site/#compare/3M/BRK-B,AAPL',
  )
  assert.equal(
    comparisonHash(['SPY', 'NVDA', 'NVDA', 'MSFT', 'Q', 'X', 'Y', 'Z']),
    '#compare/1W/NVDA,MSFT,Q,X,Y',
  )
  assert.equal(comparisonHash([], '1Y'), '#compare/1Y')
  assert.deepEqual(comparisonRoute('compare'), { period: '1W', tickers: [] })
  assert.deepEqual(comparisonRoute('compare/1Y'), { period: '1Y', tickers: [] })
})

test('Malformed links cannot inject labels, introduce duplicate lines or include extra fields', () => {
  for (const s of [
    'overview',
    'compare/1W/AAA,',
    'compare/1M/AAA,aaa',
    'compare/7D/ABC',
    'compare/1M/ABC/other',
    'compare/1M/"',
    'compare/1Y/1',
    'compare/1D/SPY',
    'compare/1M/A,B,C,D,E,F',
    'compare/1M/%41',
    'compare/1M/AAAAAAABBBBB',
    'compare/1M/ß',
  ])
    assert.equal(comparisonRoute(s), null, s)
  assert.equal(comparisonLink('https://example.org/', '#compare/1D/ABC?bad'), null)
  assert.equal(comparisonLink('file:///local/index.html', '#compare/1M/MSFT'), null)
})

test('CSV matches the chart window, retains zeros and leaves missing values blank', () => {
  const result = {
    dates: ['2026-01-02', '2026-01-05'],
    rows: [
      { ticker: 'NVDA', values: [0, -1.12345678] },
      { ticker: 'AMD', values: [] },
    ],
    benchmark: { ticker: 'SPY', values: [0, 2] },
  }
  assert.equal(
    comparisonCSV(result),
    'Date,NVDA (%),AMD (%),SPY (%)\r\n2026-01-02,0,,0\r\n2026-01-05,-1.123457,,2',
  )
  assert.equal(comparisonCSV({ ...result, benchmark: null }), '')
  assert.equal(comparisonCSV({ ...result, rows: [{ ticker: '=1+1', values: [0, 1] }] }), '')
  assert.equal(comparisonCSV({ ...result, rows: [{ ticker: 'AMD', values: [] }] }), '')
})
