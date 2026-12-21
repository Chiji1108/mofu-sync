const port = new URLSearchParams(location.search).get('report')
const output = document.querySelector('#out')!
if (port && /^[0-9]+$/.test(port) && location.hostname === '127.0.0.1') {
  const report = () => fetch('http://127.0.0.1:' + port, { method: 'POST', body: output.textContent || 'starting' })
  new MutationObserver(report).observe(output, { childList: true })
  report()
}
addEventListener('error', e => { output.textContent += e.message + ' failed' })
addEventListener('unhandledrejection', e => { output.textContent += String(e.reason) + ' failed' })
export {}
