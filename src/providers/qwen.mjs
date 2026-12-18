import { callGateway, describeFailure } from '../upstream.mjs'
import { markQwenAccount, parseQwenUsage } from '../normalize.mjs'

export default {
  id: 'qwen',
  displayName: 'Qwen',
  async read({ refresh = false } = {}) {
    const reasons = []
    try {
      // The console cookie stays in the Qwen bridge behind LiteLLM; this service
      // has no provider credentials of its own.
      const { status, body } = await callGateway({ method: 'POST', path: '/quota/qwen', body: {}, refresh })
      const parsed = status === 200 ? parseQwenUsage(body) : undefined
      if (parsed !== undefined) return { ...markQwenAccount(parsed, body?.qwen_account), source: 'gateway' }
      reasons.push(`litellm:http-${status}`)
    } catch (error) {
      reasons.push(`litellm:${describeFailure(error)}`)
    }
    return { status: 'failed', reason: reasons.join(' ') }
  },
}
