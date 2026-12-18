import { callGateway, describeFailure } from '../upstream.mjs'
import { GEMINI_TOP_UP_URL } from '../normalize.mjs'

export default {
  id: 'gemini',
  displayName: 'Gemini',
  async read({ refresh = false } = {}) {
    try {
      const { status, body } = await callGateway({ path: '/spend/gemini', refresh })
      if (status === 200 && typeof body?.remaining === 'number') {
        return {
          status: 'ok',
          kind: 'budget',
          topUpUrl: GEMINI_TOP_UP_URL,
          currency: body.currency ?? 'CNY',
          budget: body.budget,
          spent: body.monthSpend,
          spentToday: body.todaySpend,
          remaining: body.remaining,
          percentUsed: body.percentUsed,
          calls: body.calls,
          rate: body.rate,
          source: 'gateway',
        }
      }
      return { status: 'unavailable', reason: `litellm:http-${status}`, topUpUrl: GEMINI_TOP_UP_URL }
    } catch (error) {
      return {
        status: 'unavailable',
        reason: `litellm:${describeFailure(error)}`,
        topUpUrl: GEMINI_TOP_UP_URL,
      }
    }
  },
}
