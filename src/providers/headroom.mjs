import { callGateway, describeFailure } from '../upstream.mjs'

/**
 * Headroom token-savings metric (serverhome proxy), read through nginx's
 * /headroom/stats route on the same LiteLLM base URL as the balance routes.
 *
 * savingsPercent uses Headroom's `tokens.savings_percent` definition:
 * saved tokens / all forwarded input tokens (diluted by prefix-cache reads,
 * which is why it is much lower than newInputSavingsPercent). The latter is
 * included in the JSON for consumers that want the compression-only ratio.
 */
export default {
  id: 'headroom',
  displayName: 'Headroom',
  async read({ refresh = false } = {}) {
    try {
      const { status, body } = await callGateway({ path: '/headroom/stats', refresh })
      const tokens = body?.tokens ?? {}
      const savingsPercent = Number(tokens.savings_percent)
      if (status === 200 && Number.isFinite(savingsPercent)) {
        const newInput = Number(tokens.new_input_savings_percent)
        const before = Number(tokens.total_before_compression)
        const saved = Number(tokens.saved)
        return {
          status: 'ok',
          kind: 'metric',
          savingsPercent,
          newInputSavingsPercent: Number.isFinite(newInput) ? newInput : undefined,
          tokensBefore: Number.isFinite(before) ? before : undefined,
          tokensSaved: Number.isFinite(saved) ? saved : undefined,
          source: 'gateway',
        }
      }
      return { status: 'failed', reason: `litellm:http-${status}` }
    } catch (error) {
      return { status: 'failed', reason: `litellm:${describeFailure(error)}` }
    }
  },
}
