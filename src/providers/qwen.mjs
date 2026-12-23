import { callGateway, describeFailure } from '../upstream.mjs'
import { parseQwenSnapshot } from '../normalize.mjs'

export default {
  id: 'qwen',
  displayName: 'Qwen',
  async read({ refresh = false } = {}) {
    const reasons = []
    try {
      // The console cookie and `bl` CLI stay in qwen-cli behind LiteLLM; this
      // service has no provider credentials of its own.
      const { status, body } = await callGateway({ method: 'POST', path: '/quota/qwen', body: {}, refresh })
      const parsed = status === 200 ? parseQwenSnapshot(body) : undefined
      if (parsed !== undefined) return { ...parsed, source: 'gateway' }
      reasons.push(`litellm:http-${status}`)
    } catch (error) {
      reasons.push(`litellm:${describeFailure(error)}`)
    }
    return { status: 'failed', reason: reasons.join(' ') }
  },
}
