import { callGateway, describeFailure } from '../upstream.mjs'
import { parseStepfun } from '../normalize.mjs'

export default {
  id: 'stepfun',
  displayName: 'StepFun',
  async read({ refresh = false } = {}) {
    const reasons = []
    try {
      const { status, body } = await callGateway({ path: '/quota/stepfun', refresh })
      const parsed = status === 200 ? parseStepfun(body) : undefined
      if (parsed !== undefined) return { ...parsed, source: 'gateway' }
      reasons.push(`litellm:http-${status}`)
    } catch (error) {
      reasons.push(`litellm:${describeFailure(error)}`)
    }
    return { status: 'failed', reason: reasons.join(' ') }
  },
}
