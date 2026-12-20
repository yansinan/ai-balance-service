#!/usr/bin/env node
/** Standalone AI balance aggregation service. */

import http from 'node:http'
import { BALANCE_HOST, BALANCE_PORT, LITELLM_BASE_URL, SCHEMA_VERSION } from './config.mjs'
import providers from './providers/index.mjs'

const VERSION = '0.2.1'
// Optional access log (off by default). /healthz is excluded so an idle
// instance writes no steady-state log lines; use it on a standby backend
// (e.g. the x1tablet backup in nginx ai_balance_pool) to count whether any
// real request ever reached it: `docker logs ai-balance-service`.
const ACCESS_LOG = process.env.BALANCE_ACCESS_LOG === '1'

function json(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

async function buildSnapshot({ refresh = false } = {}) {
  const entries = await Promise.all(providers.map(async provider => {
    try {
      return [provider.id, await provider.read({ refresh })]
    } catch (error) {
      return [provider.id, { status: 'failed', reason: `${error?.name ?? 'Error'}: ${String(error?.message ?? error).slice(0, 160)}` }]
    }
  }))
  return {
    schema: SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    providers: Object.fromEntries(entries),
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (ACCESS_LOG && url.pathname !== '/healthz') {
    res.on('finish', () => {
      console.log(`${new Date().toISOString()} ${req.method} ${url.pathname}${url.search} ${res.statusCode} from=${req.socket.remoteAddress ?? '-'}`)
    })
  }
  if (req.method === 'GET' && url.pathname === '/healthz') {
    json(res, 200, {
      ok: true,
      service: 'ai-balance-service',
      version: VERSION,
      schema: SCHEMA_VERSION,
      upstream: LITELLM_BASE_URL,
      providers: providers.map(provider => provider.id),
    })
    return
  }
  if (req.method !== 'GET') {
    json(res, 405, { error: 'method not allowed' })
    return
  }
  if (url.pathname !== '/quota' && url.pathname !== '/api/balance/snapshot') {
    json(res, 404, { error: 'not found' })
    return
  }
  const refresh = url.searchParams.get('refresh') === '1'
  try {
    const snapshot = await buildSnapshot({ refresh })
    const anyOk = Object.values(snapshot.providers).some(provider => provider?.status === 'ok')
    const status = anyOk ? 200 : 503
    if (url.pathname === '/api/balance/snapshot') {
      // Legacy shape for the e-Paper client and old DSH plugin during migration.
      json(res, status, { ...snapshot.providers, fetchedAt: snapshot.generatedAt })
      return
    }
    // nginx only fails over to the standby replica on 5xx; a 200 snapshot with
    // every provider failed would be cached and hide the healthy replica.
    json(res, status, snapshot)
  } catch (error) {
    json(res, 503, { error: `${error?.name ?? 'Error'}: ${String(error?.message ?? error).slice(0, 160)}` })
  }
})

server.listen(BALANCE_PORT, BALANCE_HOST, () => {
  console.log(`ai-balance-service listening on http://${BALANCE_HOST}:${BALANCE_PORT} upstream=${LITELLM_BASE_URL}`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)))
}
