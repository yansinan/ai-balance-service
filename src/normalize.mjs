/**
 * Provider payload normalization.
 *
 * The parser bodies are carried over from dsh-balance's host half so the
 * service and the existing DSH plugin / e-Paper clients agree on every field.
 * Fetching is intentionally NOT part of this module: adapters only see raw
 * JSON obtained from LiteLLM.
 */

export const DEEPSEEK_TOP_UP_URL = 'https://platform.deepseek.com/top_up'
export const MINIMAX_PLAN_URL = 'https://platform.minimaxi.com/console/plan'
export const STEPFUN_TOP_UP_URL = 'https://platform.stepfun.ai/account-overview'
export const QWEN_TOP_UP_URL = 'https://platform.qianwenai.com/home/analytics/token-plan/individual'
export const GEMINI_TOP_UP_URL = 'https://aistudio.google.com/apikey'

/** One MiniMax usage window: the counts the server reported, plus its reset. */
export function windowOf(entry, prefix) {
  const number = value => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
  const total = number(entry[`${prefix}total_count`])
  const used = number(entry[`${prefix}usage_count`])
  const remainingPercent = number(entry[`${prefix}remaining_percent`])
  const status = number(entry[`${prefix}status`])
  const resetField = prefix === 'current_interval_' ? 'end_time' : 'weekly_end_time'
  const reset = number(entry[resetField])
  return {
    total,
    used,
    remainingPercent,
    status,
    resetAt: reset !== undefined ? new Date(reset).toISOString() : undefined,
  }
}

export function parseDeepseek(body) {
  const infos = Array.isArray(body?.balance_infos) ? body.balance_infos : []
  if (infos.length === 0) return undefined
  return {
    status: 'ok',
    available: body.is_available !== false,
    topUpUrl: DEEPSEEK_TOP_UP_URL,
    wallets: infos.map(info => ({
      currency: String(info.currency ?? ''),
      total: String(info.total_balance ?? '0'),
      granted: String(info.granted_balance ?? '0'),
      toppedUp: String(info.topped_up_balance ?? '0'),
    })),
  }
}

/** MiniMax Token Plan payload in the shape the clients render. */
export function parseMinimaxTokenPlan(body, planUrl = MINIMAX_PLAN_URL) {
  const models = Array.isArray(body?.model_remains) ? body.model_remains : []
  if (models.length === 0) return undefined
  return {
    status: 'ok',
    kind: 'token-plan',
    topUpUrl: planUrl,
    models: models.map(entry => ({
      model: String(entry.model_name ?? ''),
      session: windowOf(entry, 'current_interval_'),
      weekly: windowOf(entry, 'current_weekly_'),
    })),
  }
}

/** StepFun subscription quota payload in the shape the clients render. */
export function parseStepfun(body) {
  const buckets = Array.isArray(body?.quota?.credit_buckets) ? body.quota.credit_buckets : []
  const bucket = buckets.find(entry => entry?.type === 'subscription') ?? buckets[0]
  if (bucket === undefined) return undefined
  const total = Number(bucket.total)
  const remaining = Number(bucket.remaining)
  const usedPercent = Number(bucket.used_percent)
  const remainingPercent = Number.isFinite(usedPercent)
    ? Math.max(0, Math.min(100, 100 - usedPercent))
    : Number.isFinite(total) && total > 0 && Number.isFinite(remaining)
      ? Math.max(0, Math.min(100, (remaining / total) * 100))
      : undefined
  if (remainingPercent === undefined) return undefined
  const resetMs = Number(bucket.resets_at_ms)
  const expiresMs = Number(bucket.expires_at_ms ?? body?.plan?.subscription?.expires_at_ms)
  return {
    status: 'ok',
    kind: 'subscription',
    topUpUrl: STEPFUN_TOP_UP_URL,
    planName: String(body?.plan?.name ?? ''),
    totalCredits: String(bucket.total ?? ''),
    remainingCredits: String(bucket.remaining ?? ''),
    remainingPercent,
    resetAt: Number.isFinite(resetMs) && resetMs > 0 ? new Date(resetMs).toISOString() : undefined,
    expiresAt: Number.isFinite(expiresMs) && expiresMs > 0 ? new Date(expiresMs).toISOString() : undefined,
  }
}

/** qwen-cli multi-account Token Plan snapshot → one display row.
 *
 * Precedence keeps the old single-row behaviour: first configured account with
 * quota left, otherwise the last usable account (key 0 → backup fallback).
 * Every account stays visible in `accounts` for tooltips; qwen-cli's
 * `GET /quota/token-plan?account=<name>` serves a specific account on demand.
 */
export function parseQwenSnapshot(body) {
  const accounts = Array.isArray(body?.accounts) ? body.accounts : []
  const usable = accounts.filter(entry =>
    entry !== null
    && typeof entry === 'object'
    && entry.status !== 'failed'
    && Array.isArray(entry.windows)
    && typeof entry.remainingPercent === 'number'
    && Number.isFinite(entry.remainingPercent))
  if (usable.length === 0) return undefined
  const chosen = usable.find(entry => entry.remainingPercent > 0) ?? usable[usable.length - 1]
  const windows = chosen.windows
    .filter(window => window !== null
      && typeof window === 'object'
      && typeof window.remainingPercent === 'number'
      && Number.isFinite(window.remainingPercent))
    .map(window => ({
      label: String(window.label ?? 'window'),
      remainingPercent: Math.max(0, Math.min(100, window.remainingPercent)),
      ...(typeof window.resetAt === 'string' ? { resetAt: window.resetAt } : {}),
    }))
  if (windows.length === 0) return undefined
  const remainingPercent = Math.min(...windows.map(window => window.remainingPercent))
  const resets = windows.map(window => window.resetAt).filter(value => value !== undefined).sort()
  const account = typeof chosen.account === 'string' ? chosen.account : undefined
  const suffix = account && account !== 'main'
    ? ` (${account.charAt(0).toUpperCase()}${account.slice(1)})`
    : ''
  return {
    status: 'ok',
    kind: 'token-plan',
    topUpUrl: QWEN_TOP_UP_URL,
    planName: `Qwen Token Plan${suffix}`,
    windows,
    remainingPercent,
    ...(resets.length > 0 ? { resetAt: resets[0] } : {}),
    ...(account ? { account } : {}),
    accounts: accounts.map(entry => ({
      account: typeof entry?.account === 'string' ? entry.account : 'unknown',
      status: typeof entry?.status === 'string' ? entry.status : 'failed',
      ...(typeof entry?.remainingPercent === 'number' ? { remainingPercent: entry.remainingPercent } : {}),
      ...(typeof entry?.error === 'string' ? { error: entry.error } : {}),
    })),
  }
}
