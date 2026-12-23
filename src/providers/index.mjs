/** Provider registry. Add a new provider by adding its adapter here. */
import deepseek from './deepseek.mjs'
import minimax from './minimax.mjs'
import stepfun from './stepfun.mjs'
import qwen from './qwen.mjs'
import free from './free.mjs'
import gemini from './gemini.mjs'

export default [deepseek, minimax, stepfun, qwen, free, gemini]
