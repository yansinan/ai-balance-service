/** Thin JSON client for the LiteLLM gateway. No provider credentials live here. */

import { LITELLM_BASE_URL, UPSTREAM_TIMEOUT_MS } from './config.mjs'

const RETRYABLE_STATUS = new Set([502, 503, 504])
const RETRY_DELAY_MS = 200
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function callGateway({ method = 'GET', path, body, refresh = false }) {
  const suffix = refresh ? '?refresh=1' : ''
  const headers = { accept: 'application/json' }
  let payload
  if (body !== undefined) {
    headers['content-type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const deadline = Date.now() + UPSTREAM_TIMEOUT_MS
  for (let attempt = 0; ; attempt += 1) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('gateway timeout')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), remaining)
    try {
      const response = await fetch(`${LITELLM_BASE_URL}${path}${suffix}`, {
        method,
        headers,
        body: payload,
        signal: controller.signal,
      })
      const text = await response.text()
      if (attempt === 0 && RETRYABLE_STATUS.has(response.status) && Date.now() + RETRY_DELAY_MS < deadline) {
        await sleep(RETRY_DELAY_MS)
        continue
      }
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = undefined
      }
      return { status: response.status, body: parsed }
    } catch (error) {
      if (attempt === 0 && !controller.signal.aborted && Date.now() + RETRY_DELAY_MS < deadline) {
        await sleep(RETRY_DELAY_MS)
        continue
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
}

export function describeFailure(error) {
  let text = String(error?.name === 'AbortError' ? 'timeout' : error?.message ?? error)
  const cause = error?.cause
  if (cause !== undefined && cause !== null) {
    const detail = typeof cause === 'object'
      ? [cause.code, cause.message].filter(Boolean).join(': ')
      : String(cause)
    if (detail && !text.includes(detail)) text = `${text} (${detail})`
  }
  return text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]').slice(0, 160)
}
