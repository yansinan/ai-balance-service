import { callGateway, describeFailure } from '../upstream.mjs'
import { QWEN_TOP_UP_URL } from '../normalize.mjs'

const accountList = body => (Array.isArray(body?.free_accounts) ? body.free_accounts : [])

export default {
  id: 'free',
  displayName: 'Free',
  async read({ refresh = false } = {}) {
    let status
    let body
    try {
      // qwen-cli returns every free-tier account's reading in free_accounts,
      // alongside the token-plan snapshot's per-account readings.
      const response = await callGateway({ method: 'POST', path: '/quota/qwen', body: {}, refresh })
      status = response.status
      body = response.body
    } catch (error) {
      return { status: 'failed', reason: `litellm:${describeFailure(error)}` }
    }
    if (status !== 200) return { status: 'failed', reason: `litellm:http-${status}` }
    const raw = accountList(body)
    if (raw.length === 0) return { status: 'failed', reason: 'qwen-cli returned no free-tier account readings' }
    const accounts = raw.map(entry => {
      const account = String(entry?.account ?? 'unknown')
      const state = typeof entry?.status === 'string' ? entry.status : 'failed'
      const remainingPercent = typeof entry?.remainingPercent === 'number' && Number.isFinite(entry.remainingPercent)
        ? entry.remainingPercent
        : undefined
      const reason = typeof entry?.reason === 'string' && entry.reason !== '' ? entry.reason.slice(0, 160) : undefined
      const models = typeof entry?.models === 'number' && Number.isFinite(entry.models) ? entry.models : undefined
      const usableModels = typeof entry?.usableModels === 'number' && Number.isFinite(entry.usableModels) ? entry.usableModels : undefined
      const totalTokens = typeof entry?.totalTokens === 'number' && Number.isFinite(entry.totalTokens) ? entry.totalTokens : undefined
      const note = typeof entry?.note === 'string' && entry.note !== '' ? entry.note.slice(0, 160) : undefined
      return {
        account,
        status: state,
        ...(remainingPercent === undefined ? {} : { remainingPercent }),
        ...(models === undefined ? {} : { models }),
        ...(usableModels === undefined ? {} : { usableModels }),
        ...(totalTokens === undefined ? {} : { totalTokens }),
        ...(reason === undefined ? {} : { reason }),
        ...(note === undefined ? {} : { note }),
      }
    })
    const failed = accounts.filter(entry => entry.status === 'failed')
    if (failed.length > 0) {
      return {
        status: 'failed',
        reason: failed.map(entry => `${entry.account}:${entry.reason ?? 'failed'}`).join(' '),
      }
    }
    // Zero-balance accounts stay in the weighted average with their full
    // totalTokens weight (contributing 0%).
    // Accounts with zero Text free-tier models (e.g. zcore, Vision-only free
    // quotas) stay visible in `accounts` but must not dilute the weighted
    // average of accounts that actually have free Text models.
    const readable = accounts.filter(entry => (entry.status === 'ok' || entry.status === 'exhausted')
      && entry.remainingPercent !== undefined
      && (entry.models === undefined || entry.models > 0))
    if (readable.length > 0) {
      const weighted = readable.map(entry => ({
        percent: entry.remainingPercent,
        weight: entry.totalTokens !== undefined && entry.totalTokens > 0 ? entry.totalTokens : 1,
      }))
      const totalWeight = weighted.reduce((sum, item) => sum + item.weight, 0)
      const remainingPercent = weighted.reduce((sum, item) => sum + item.percent * item.weight, 0) / totalWeight
      return {
        status: 'ok',
        kind: 'free-group',
        topUpUrl: QWEN_TOP_UP_URL,
        planName: 'Free',
        remainingPercent,
        accounts,
        source: 'gateway',
      }
    }
    return {
      status: 'failed',
      reason: accounts.map(entry => `${entry.account}:${entry.reason ?? entry.status}`).join(' ') || 'no account readings',
    }
  },
}
