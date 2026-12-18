/** Thin JSON client for the LiteLLM gateway. No provider credentials live here. */

import { LITELLM_BASE_URL, UPSTREAM_TIMEOUT_MS } from './config.mjs'

export async function callGateway({ method = 'GET', path, body, refresh = false }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS)
  try {
    const suffix = refresh ? '?refresh=1' : ''
    const headers = { accept: 'application/json' }
    let payload
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    const response = await fetch(`${LITELLM_BASE_URL}${path}${suffix}`, {
      method,
      headers,
      body: payload,
      signal: controller.signal,
    })
    const text = await response.text()
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = undefined
    }
    return { status: response.status, body: parsed }
  } finally {
    clearTimeout(timer)
  }
}

export function describeFailure(error) {
  const text = String(error?.name === 'AbortError' ? 'timeout' : error?.message ?? error)
  return text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]').slice(0, 160)
}
