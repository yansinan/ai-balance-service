#!/usr/bin/env node
/**
 * Standalone HTTP host for the dsh-balance host half.
 *
 * dsh-balance (https://github.com/yansinan/dsh-balance) already implements the
 * whole provider matrix: gateway-first queries, local-key fallbacks, Qwen cookie
 * / Mintgreen / `bl` CLI chain, MiniMax host probing, caching and masking.
 * Its index.js is a DeepSeek Harness (cordis) plugin, so this shim supplies the
 * tiny slice of the plugin context it actually touches:
 *
 *   ctx.credentials.resolve(ref)  -> credential from the env file (or process env)
 *   ctx.webServer.register(route) -> collect the /api/balance prefix route
 *   ctx.connection.admit(req)     -> not called (we pass an admitted peer)
 *   ctx.effect(fn)                -> run fn() immediately
 *
 * No provider logic is duplicated here: the module is imported unchanged and
 * `apply(ctx)` registers the route, which we serve on a plain node:http server.
 *
 * Environment:
 *   DSH_BALANCE_DIR             checkout of dsh-balance (default: ../../dsh-balance)
 *   DSH_BALANCE_GATEWAY         LiteLLM gateway base URL
 *   BALANCE_HOST / BALANCE_PORT listen address (default 0.0.0.0:4120)
 *   BALANCE_CREDENTIALS_FILE    KEY=VALUE file with local fallback credentials
 *                               (default ~/.config/balance-service/credentials.env)
 */
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const LIB_DIR = process.env.DSH_BALANCE_DIR
  ?? resolve(import.meta.dirname, '../../dsh-balance')
const PORT = Number(process.env.BALANCE_PORT ?? 4120)
const HOST = process.env.BALANCE_HOST ?? '0.0.0.0'
const CREDENTIALS_FILE = process.env.BALANCE_CREDENTIALS_FILE
  ?? resolve(process.env.HOME ?? '/home/dr', '.config/balance-service/credentials.env')

/** Parse a KEY=VALUE env file; missing file yields an empty map. */
function readEnvFile(path) {
  const values = {}
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return values
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    if (
      value.length >= 2
      && ((value.startsWith('"') && value.endsWith('"'))
        || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1)
    }
    values[key] = value
  }
  return values
}

const credentials = { ...readEnvFile(CREDENTIALS_FILE) }
const routes = []

const ctx = {
  effect(run) {
    run()
  },
  credentials: {
    async resolve(ref) {
      const value = credentials[ref] ?? process.env[ref]
      if (value !== undefined && value !== '') return { value }
      return undefined
    },
  },
  webServer: {
    register(route) {
      routes.push(route)
      return () => {}
    },
  },
  connection: {
    // The plugin only calls this when no admitted peer is passed; we always
    // pass one, but keep a permissive stub so the contract is honest.
    admit() {
      return {}
    },
  },
}

const plugin = await import(pathToFileURL(resolve(LIB_DIR, 'index.js')).href)
plugin.apply(ctx)

const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
  if (pathname === '/healthz') {
    const body = JSON.stringify({ ok: true, routes: routes.map(route => route.path) })
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(body)
    return
  }
  const route = routes.find(entry => pathname === entry.path || pathname.startsWith(`${entry.path}/`))
  if (route === undefined) {
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'not found' }))
    return
  }
  try {
    await route.handler(req, res, { admitted: true })
  } catch (error) {
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    }
    res.end(String(error?.message ?? error))
  }
})

server.listen(PORT, HOST, () => {
  console.log(`balance-service listening on http://${HOST}:${PORT} (lib=${LIB_DIR})`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)))
}
