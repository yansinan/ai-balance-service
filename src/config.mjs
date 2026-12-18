/** Runtime configuration for the standalone balance service. */

export const LITELLM_BASE_URL = (process.env.LITELLM_BASE_URL ?? 'https://litellm.tail2e6efb.ts.net').replace(/\/+$/, '')
export const BALANCE_HOST = process.env.BALANCE_HOST ?? '0.0.0.0'
export const BALANCE_PORT = Number(process.env.BALANCE_PORT ?? 4120)
export const UPSTREAM_TIMEOUT_MS = Number(process.env.BALANCE_UPSTREAM_TIMEOUT_MS ?? 15000)
export const SCHEMA_VERSION = 'ai-balance/v1'
