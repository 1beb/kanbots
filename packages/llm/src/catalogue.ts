import type { ModelEntry, ProviderId } from './types.js';

/**
 * Static model catalogue shipped with the app. Update when providers ship new
 * flagship models. The Settings UI reads this to populate per-provider model
 * dropdowns; the model picker reads it to render grouped options.
 */
export const MODELS: ModelEntry[] = [
  // Claude Code subscription
  {
    provider: 'claude-code',
    id: 'claude-opus-4-7',
    label: 'Claude Opus 4.7',
    contextWindow: 1_000_000,
    toolUse: true,
    recommended: true,
  },
  {
    provider: 'claude-code',
    id: 'claude-sonnet-4-6',
    label: 'Claude Sonnet 4.6',
    contextWindow: 1_000_000,
    toolUse: true,
  },
  {
    provider: 'claude-code',
    id: 'claude-haiku-4-5',
    label: 'Claude Haiku 4.5',
    contextWindow: 200_000,
    toolUse: true,
  },
  // Codex CLI (OpenAI agentic CLI)
  {
    provider: 'codex-cli',
    id: 'gpt-5',
    label: 'GPT-5',
    contextWindow: 400_000,
    toolUse: true,
    recommended: true,
  },
  {
    provider: 'codex-cli',
    id: 'gpt-5-mini',
    label: 'GPT-5 mini',
    contextWindow: 400_000,
    toolUse: true,
  },
  // opencode CLI (provider-agnostic). Curated to the hosted `opencode-go/*`
  // models (context windows from the models.dev registry). opencode also
  // accepts any `provider/model` string via the "Custom model" field, and it
  // self-reports cost for every model — so no pricing table is needed here
  // (unlike codex/claude).
  {
    provider: 'opencode-cli',
    id: 'opencode-go/deepseek-v4-flash',
    label: 'DeepSeek V4 Flash (opencode)',
    contextWindow: 1_000_000,
    toolUse: true,
    recommended: true,
  },
  {
    provider: 'opencode-cli',
    id: 'opencode-go/deepseek-v4-pro',
    label: 'DeepSeek V4 Pro (opencode)',
    contextWindow: 1_000_000,
    toolUse: true,
  },
  {
    provider: 'opencode-cli',
    id: 'opencode-go/glm-5',
    label: 'GLM-5 (opencode)',
    contextWindow: 202_752,
    toolUse: true,
  },
  {
    provider: 'opencode-cli',
    id: 'opencode-go/glm-5.1',
    label: 'GLM-5.1 (opencode)',
    contextWindow: 202_752,
    toolUse: true,
  },
  {
    provider: 'opencode-cli',
    id: 'opencode-go/kimi-k2.5',
    label: 'Kimi K2.5 (opencode)',
    contextWindow: 262_144,
    toolUse: true,
  },
  {
    provider: 'opencode-cli',
    id: 'opencode-go/kimi-k2.6',
    label: 'Kimi K2.6 (opencode)',
    contextWindow: 262_144,
    toolUse: true,
  },
  {
    provider: 'opencode-cli',
    id: 'opencode-go/mimo-v2.5',
    label: 'MiMo V2.5 (opencode)',
    contextWindow: 1_000_000,
    toolUse: true,
  },
  {
    provider: 'opencode-cli',
    id: 'opencode-go/mimo-v2.5-pro',
    label: 'MiMo V2.5 Pro (opencode)',
    contextWindow: 1_048_576,
    toolUse: true,
  },
  {
    provider: 'opencode-cli',
    id: 'opencode-go/minimax-m2.5',
    label: 'MiniMax M2.5 (opencode)',
    contextWindow: 204_800,
    toolUse: true,
  },
  {
    provider: 'opencode-cli',
    id: 'opencode-go/minimax-m2.7',
    label: 'MiniMax M2.7 (opencode)',
    contextWindow: 204_800,
    toolUse: true,
  },
  {
    provider: 'opencode-cli',
    id: 'opencode-go/qwen3.5-plus',
    label: 'Qwen3.5 Plus (opencode)',
    contextWindow: 262_144,
    toolUse: true,
  },
  {
    provider: 'opencode-cli',
    id: 'opencode-go/qwen3.6-plus',
    label: 'Qwen3.6 Plus (opencode)',
    contextWindow: 262_144,
    toolUse: true,
  },
];

export function modelsForProvider(provider: ProviderId): ModelEntry[] {
  return MODELS.filter((m) => m.provider === provider);
}

export function recommendedModel(provider: ProviderId): ModelEntry | null {
  return (
    MODELS.find((m) => m.provider === provider && m.recommended) ??
    MODELS.find((m) => m.provider === provider) ??
    null
  );
}

export function findModel(provider: ProviderId, id: string): ModelEntry | null {
  return MODELS.find((m) => m.provider === provider && m.id === id) ?? null;
}
