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

export function parseQwenUsage(body) {
  const envelope = body?.data?.DataV2?.data
  if (envelope?.code !== 'SUCCESS' || envelope?.success !== true) return undefined
  const usage = envelope.data
  if (usage === null || typeof usage !== 'object') return undefined
  const windows = []
  for (const [prefix, label] of [['5Hour', '5h'], ['1Week', 'week'], ['1Month', 'month']]) {
    const raw = Number(usage[`per${prefix}Percentage`])
    if (!Number.isFinite(raw)) continue
    const usedPercent = raw > 1 ? raw : raw * 100
    const resetMs = Number(usage[`per${prefix}ResetTime`])
    windows.push({
      label,
      remainingPercent: Math.max(0, Math.min(100, 100 - usedPercent)),
      resetAt: Number.isFinite(resetMs) && resetMs > 0 ? new Date(resetMs).toISOString() : undefined,
    })
  }
  if (windows.length === 0) return undefined
  const remainingPercent = Math.min(...windows.map(window => window.remainingPercent))
  const nextReset = windows.map(window => window.resetAt).filter(value => value !== undefined).sort()[0]
  return {
    status: 'ok',
    kind: 'token-plan',
    topUpUrl: QWEN_TOP_UP_URL,
    planName: 'Qwen Token Plan',
    windows,
    remainingPercent,
    resetAt: nextReset,
  }
}

export function markQwenAccount(parsed, account) {
  if (account !== 'mintgreen') return parsed
  return { ...parsed, planName: 'Qwen Token Plan (Mintgreen)', account: 'mintgreen' }
}
