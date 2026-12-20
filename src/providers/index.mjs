/** Provider registry. Add a new provider by adding its adapter here. */
import deepseek from './deepseek.mjs'
import minimax from './minimax.mjs'
import stepfun from './stepfun.mjs'
import qwen from './qwen.mjs'
import gemini from './gemini.mjs'
import headroom from './headroom.mjs'

export default [deepseek, minimax, stepfun, qwen, gemini, headroom]
