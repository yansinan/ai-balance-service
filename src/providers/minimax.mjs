import { callGateway, describeFailure } from '../upstream.mjs'
import { MINIMAX_PLAN_URL, parseMinimaxTokenPlan } from '../normalize.mjs'

export default {
  id: 'minimax',
  displayName: 'MiniMax',
  async read({ refresh = false } = {}) {
    const reasons = []
    try {
      const { status, body } = await callGateway({ path: '/quota/minimax', refresh })
      const parsed = status === 200 ? parseMinimaxTokenPlan(body, MINIMAX_PLAN_URL) : undefined
      if (parsed !== undefined) return { ...parsed, source: 'gateway' }
      reasons.push(`litellm:http-${status}`)
    } catch (error) {
      reasons.push(`litellm:${describeFailure(error)}`)
    }
    return { status: 'failed', reason: reasons.join(' ') }
  },
}
