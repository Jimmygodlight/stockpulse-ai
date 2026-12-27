// A successful click only means the download was requested. Browsers do not
// report whether the user accepted it or where they saved the file.
export function requestDownload(name, content, type) {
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
