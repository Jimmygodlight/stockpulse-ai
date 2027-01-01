// A successful click only means the download was requested. Browsers do not
// report whether the user accepted it or where they saved the file.
export function requestDownload(name, content, type) {
  // Only the application's text reports can become browser downloads.
  if (typeof content !== 'string' || !content || typeof name !== 'string') return false
  const backup = name === 'stockpulse-practice.json' && type === 'application/json'
  const report =
    /^stockpulse-(?:practice|(?:screen|journal|comparison)-\d{4}-\d{2}-\d{2})\.csv$/.test(name) &&
    (type === 'text/csv' || type === 'text/csv;charset=utf-8')
  if (!backup && !report) return false
  let url
  try {
    const link = document.createElement('a')
    url = URL.createObjectURL(new Blob([content], { type }))
    link.href = url
    link.download = name
    link.click()
    return true
  } catch {
    return false
  } finally {
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
