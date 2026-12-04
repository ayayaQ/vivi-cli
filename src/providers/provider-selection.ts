// SPDX-License-Identifier: Apache-2.0
import type { CliProviderName } from '../conversation/session.js'
export const API_KEY_PROVIDERS = ['openai', 'openrouter', 'deepseek'] as const
export type ApiKeyProvider = (typeof API_KEY_PROVIDERS)[number]

export const PROVIDER_LABELS: Record<CliProviderName, string> = {
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  deepseek: 'DeepSeek',
  chatgpt: 'ChatGPT',
}

export type ReviewProviderName = 'openai' | 'openrouter'
export function providerEnvironmentName(provider: CliProviderName): string {
  switch (provider) {
    case 'openai':
      return 'OPENAI_API_KEY'
    case 'openrouter':
      return 'OPENROUTER_API_KEY'
    case 'deepseek':
      return 'DEEPSEEK_API_KEY'
    default:
      throw new Error('Unsupported chat provider')
  }
}
export function isReviewProvider(provider: string): provider is ReviewProviderName {
  return provider === 'openai' || provider === 'openrouter'
}
