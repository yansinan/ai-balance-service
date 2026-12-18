import { callGateway, describeFailure } from '../upstream.mjs'
import { parseDeepseek } from '../normalize.mjs'

export default {
  id: 'deepseek',
  displayName: 'DeepSeek',
  async read({ refresh = false } = {}) {
    const reasons = []
    try {
      const { status, body } = await callGateway({ path: '/balance/deepseek', refresh })
      const parsed = status === 200 ? parseDeepseek(body) : undefined
      if (parsed !== undefined) return { ...parsed, source: 'gateway' }
      reasons.push(`litellm:http-${status}`)
    } catch (error) {
      reasons.push(`litellm:${describeFailure(error)}`)
    }
    return { status: 'failed', reason: reasons.join(' ') }
  },
}
