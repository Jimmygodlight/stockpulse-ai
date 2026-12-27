// NYSE regular equities calendar, https://www.nyse.com/markets/hours-calendars
// Published through 2029. For 2030–35 we project regular US exchange rules.
// Weekday closures = pandas.bdate_range minus pandas.date_range(freq=SESSION)
// using v61.journal.SESSION. Review both calendars for exceptional closures.
// prettier-ignore
const closed = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
  '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31',
  '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
  '2028-01-17', '2028-02-21', '2028-04-14', '2028-05-29', '2028-06-19',
  '2028-07-04', '2028-09-04', '2028-11-23', '2028-12-25',
  '2029-01-01', '2029-01-15', '2029-02-19', '2029-03-30', '2029-05-28',
  '2029-06-19', '2029-07-04', '2029-09-03', '2029-11-22', '2029-12-25',
  '2030-01-01', '2030-01-21', '2030-02-18', '2030-04-19', '2030-05-27',
  '2030-06-19', '2030-07-04', '2030-09-02', '2030-11-28', '2030-12-25',
  '2031-01-01', '2031-01-20', '2031-02-17', '2031-04-11', '2031-05-26',
  '2031-06-19', '2031-07-04', '2031-09-01', '2031-11-27', '2031-12-25',
  '2032-01-01', '2032-01-19', '2032-02-16', '2032-03-26', '2032-05-31',
  '2032-06-18', '2032-07-05', '2032-09-06', '2032-11-25', '2032-12-24',
  '2033-01-17', '2033-02-21', '2033-04-15', '2033-05-30', '2033-06-20',
  '2033-07-04', '2033-09-05', '2033-11-24', '2033-12-26',
  '2034-01-02', '2034-01-16', '2034-02-20', '2034-04-07', '2034-05-29',
  '2034-06-19', '2034-07-04', '2034-09-04', '2034-11-23', '2034-12-25',
  '2035-01-01', '2035-01-15', '2035-02-19', '2035-03-23', '2035-05-28',
  '2035-06-19', '2035-07-04', '2035-09-03', '2035-11-22', '2035-12-25',
])

// 13:00 ET on trading days that fall on July 3, the Friday after
// Thanksgiving, or December 24. A weekend does not shift an early close.
// prettier-ignore
const early = new Set([
  '2026-11-27', '2026-12-24',
  '2027-11-26',
  '2028-07-03', '2028-11-24',
  '2029-07-03', '2029-11-23', '2029-12-24',
  '2030-07-03', '2030-11-29', '2030-12-24',
  '2031-07-03', '2031-11-28', '2031-12-24',
  '2032-11-26',
  '2033-11-25',
  '2034-07-03', '2034-11-24',
  '2035-07-03', '2035-11-23', '2035-12-24',
])
const hour = 3600000
const ny = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  hourCycle: 'h23',
})
function parts(ms) {
  return Object.fromEntries(ny.formatToParts(ms).map(({ type, value }) => [type, Number(value)]))
}
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
function trading(ms) {
  const weekday = new Date(ms).getUTCDay()
  return weekday !== 0 && weekday !== 6 && !closed.has(iso(ms))
}

// All dates refer to New York. The clock boundaries are epoch milliseconds
// for today's wall times and only represent a session when tradingDay is true.
export function session(nowMs = Date.now()) {
  // Both January boundaries are midnight EST, equivalent to 05:00 UTC.
  if (
    !Number.isFinite(nowMs) ||
    nowMs < Date.UTC(2026, 0, 1, 5) ||
    nowMs >= Date.UTC(2036, 0, 1, 5)
  )
    return null
  const { year, month, day: date } = parts(nowMs)
  // Walk calendar dates in UTC to avoid skipping or repeating dates on DST changes.
  const today = Date.UTC(year, month - 1, date)
  const day = iso(today)
  let prior = today - 24 * hour
  while (!trading(prior)) prior -= 24 * hour
  // At 16:00 UTC New York has already made any clock change for this date.
  const anchor = today + 16 * hour
  const base = anchor - parts(anchor).hour * hour
  const opens = base + 9.5 * hour
  const closes = base + (early.has(day) ? 13 : 16) * hour
  const tradingDay = trading(today)
  const open = tradingDay && nowMs >= opens && nowMs < closes
  return { day, previous: iso(prior), tradingDay, open, opens, closes }
}
