const origin = 'https://breach.abhinayps.me'
const preferenceKey = 'aps.breach.analytics'
const enabled = import.meta.env.PROD && location.origin === origin

export type AnalyticsEvent =
  | 'page_view' | 'pairing_started' | 'pairing_success' | 'pairing_failed'
  | 'camera_enabled' | 'gesture_detected'
  | 'transfer_started' | 'transfer_success' | 'transfer_failed'
  | 'tutorial_opened' | 'tutorial_completed' | 'download_completed'

type Choice = 'allow' | 'decline'

let choice: Choice | null = null
let frame: HTMLIFrameElement | undefined
let pending: AnalyticsEvent[] = []
let ready = false
let pageViewed = false
let initialized = false

export function track(event: AnalyticsEvent) {
  if (choice !== 'allow' || !frame) return
  if (!ready) {
    if (pending.length < 32) pending.push(event)
    return
  }
  try { frame.contentWindow?.postMessage(event, origin) } catch {}
}

function start() {
  if (frame) return
  try {
    const next = document.createElement('iframe')
    next.hidden = true
    next.title = 'BREACH analytics'
    next.referrerPolicy = 'no-referrer'
    next.src = '/analytics.html'
    frame = next
    if (!pageViewed) track('page_view')
    document.body.append(next)
  } catch { stop() }
}

function stop() {
  try {
    const analyticsWindow = frame?.contentWindow as (Window & { 'ga-disable-G-PD12V9RCVC'?: boolean }) | null
    if (analyticsWindow) analyticsWindow['ga-disable-G-PD12V9RCVC'] = true
  } catch {}
  frame?.remove()
  frame = undefined
  pending = []
  ready = false
}

function readChoice(): Choice | null {
  try {
    const stored = localStorage.getItem(preferenceKey)
    if (stored === 'allow' || stored === 'decline') return stored
  } catch {}
  return null
}

export function initAnalytics() {
  if (!enabled || initialized) return
  initialized = true
  const panel = document.querySelector<HTMLElement>('#analytics-consent')
  const settings = document.querySelector<HTMLButtonElement>('#analytics-settings')
  if (!panel || !settings) return

  const apply = (value: Choice | null) => {
    choice = value
    panel.hidden = value !== null
    settings.setAttribute('aria-expanded', String(value === null))
    if (value === 'allow') start()
    else stop()
  }

  window.addEventListener('message', (event) => {
    if (!frame || event.origin !== origin || event.source !== frame.contentWindow ||
        event.data !== 'breach-analytics-ready' || ready) return
    ready = true
    for (const entry of pending) {
      track(entry)
      if (entry === 'page_view') pageViewed = true
    }
    pending = []
  })
  window.addEventListener('storage', (event) => {
    if (event.key === preferenceKey || event.key === null) apply(readChoice())
  })

  settings.hidden = false
  settings.onclick = () => {
    panel.hidden = !panel.hidden
    settings.setAttribute('aria-expanded', String(!panel.hidden))
    if (!panel.hidden) panel.querySelector('button')?.focus()
  }
  panel.addEventListener('click', (event) => {
    const value = (event.target as HTMLElement).dataset.analyticsChoice
    if (value !== 'allow' && value !== 'decline') return
    try { localStorage.setItem(preferenceKey, value) } catch {}
    apply(value)
    settings.focus()
  })
  apply(readChoice())
}
