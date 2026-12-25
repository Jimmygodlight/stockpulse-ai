// NYSE regular equities calendar, https://www.nyse.com/markets/hours-calendars
// Weekday closures match v61.journal.SESSION. Add exceptional closures here.
// prettier-ignore
const closed = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
  '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31',
  '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
  '2028-01-17', '2028-02-21', '2028-04-14', '2028-05-29', '2028-06-19',
  '2028-07-04', '2028-09-04', '2028-11-23', '2028-12-25',
])
const early = new Set(['2026-11-27', '2026-12-24', '2027-11-26', '2028-07-03', '2028-11-24'])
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
    nowMs >= Date.UTC(2029, 0, 1, 5)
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
