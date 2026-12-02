const origin = 'https://breach.abhinayps.me'
const id = 'G-PD12V9RCVC'
const events = new Set([
  'page_view', 'pairing_started', 'pairing_success', 'pairing_failed',
  'camera_enabled', 'gesture_detected', 'transfer_started', 'transfer_success',
  'transfer_failed', 'tutorial_opened', 'tutorial_completed', 'download_completed',
])

// Give the Google tag its own fixed document with no BREACH inputs, URLs or referrers.
if (location.href === origin + '/analytics.html' && window.parent !== window && document.referrer === '') {
  const page = { page_location: origin + '/', page_title: 'BREACH / TRANSFER', page_referrer: '' }
  let loaded = false
  let failed = false
  window.dataLayer = []
  function gtag() { window.dataLayer.push(arguments) }

  const denied = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' }
  gtag('consent', 'default', { ...denied, analytics_storage: 'denied' })
  gtag('consent', 'update', { ...denied, analytics_storage: 'granted' })
  gtag('js', new Date())
  gtag('config', id, {
    ...page,
    send_page_view: false,
    ignore_referrer: true,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    cookie_domain: 'none',
    cookie_prefix: 'breach',
  })

  window.addEventListener('message', (event) => {
    if (!failed && (loaded || window.dataLayer.length < 40) &&
        event.source === window.parent && event.origin === origin && events.has(event.data)) {
      gtag('event', event.data, { ...page, send_to: id })
    }
  })

  const script = document.createElement('script')
  script.src = 'https://www.googletagmanager.com/gtag/js?id=' + id
  script.async = true
  script.referrerPolicy = 'no-referrer'
  script.onload = () => { loaded = true }
  script.onerror = () => { failed = true; window.dataLayer.length = 0 }
  document.head.append(script)
  window.parent.postMessage('breach-analytics-ready', origin)
}
