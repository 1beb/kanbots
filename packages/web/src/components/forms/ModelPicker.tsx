import { useEffect, useMemo } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../hooks/useFetch.js';
import type { ProviderId } from '../../types.js';

interface ModelEntry {
  id: string;
  label: string;
}

// Mirror @kanbots/llm catalogue. Keep in sync.
const MODELS: Record<ProviderId, ModelEntry[]> = {
  'claude-code': [
    { id: 'claude-opus-4-7', label: 'Claude Opus 4.7' },
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
  ],
  'codex-cli': [
    { id: 'gpt-5', label: 'GPT-5' },
    { id: 'gpt-5-mini', label: 'GPT-5 mini' },
  ],
  'opencode-cli': [
    { id: 'opencode-go/deepseek-v4-flash', label: 'DeepSeek V4 Flash (opencode)' },
    { id: 'opencode-go/deepseek-v4-pro', label: 'DeepSeek V4 Pro (opencode)' },
    { id: 'opencode-go/glm-5', label: 'GLM-5 (opencode)' },
    { id: 'opencode-go/glm-5.1', label: 'GLM-5.1 (opencode)' },
    { id: 'opencode-go/kimi-k2.5', label: 'Kimi K2.5 (opencode)' },
    { id: 'opencode-go/kimi-k2.6', label: 'Kimi K2.6 (opencode)' },
    { id: 'opencode-go/mimo-v2.5', label: 'MiMo V2.5 (opencode)' },
    { id: 'opencode-go/mimo-v2.5-pro', label: 'MiMo V2.5 Pro (opencode)' },
    { id: 'opencode-go/minimax-m2.5', label: 'MiniMax M2.5 (opencode)' },
    { id: 'opencode-go/minimax-m2.7', label: 'MiniMax M2.7 (opencode)' },
    { id: 'opencode-go/qwen3.5-plus', label: 'Qwen3.5 Plus (opencode)' },
    { id: 'opencode-go/qwen3.6-plus', label: 'Qwen3.6 Plus (opencode)' },
  ],
};

const PROVIDER_LABELS: Record<ProviderId, string> = {
  'claude-code': 'Claude Code',
  'codex-cli': 'Codex CLI',
  'opencode-cli': 'opencode',
};

export interface ModelPickerValue {
  provider: ProviderId;
  model: string;
}

export interface ModelPickerProps {
  value: ModelPickerValue | null;
  onChange: (next: ModelPickerValue) => void;
  className?: string;
  /**
   * If true, only providers that support agent runs are shown.
   * `claude-code`, `codex-cli`, and `opencode-cli` all qualify, so this is
   * currently a no-op filter — kept on the API for parity with chat-only
   * futures.
   */
  agentRunsOnly?: boolean;
}

export function ModelPicker({ value, onChange, className, agentRunsOnly }: ModelPickerProps) {
  const { data: providers } = useFetch('providers', () => api.getProviders());

  const options = useMemo(() => {
    if (!providers) return [] as Array<{ provider: ProviderId; models: ModelEntry[] }>;
    return providers.providers
      .filter((p) => p.enabled && p.hasKey)
      .filter((p) =>
        agentRunsOnly
          ? p.id === 'claude-code' || p.id === 'codex-cli' || p.id === 'opencode-cli'
          : true,
      )
      .map((p) => ({ provider: p.id, models: MODELS[p.id] ?? [] }));
  }, [providers, agentRunsOnly]);

  // Auto-select first option if value is unset and options become available.
  useEffect(() => {
    if (value || options.length === 0) return;
    const first = options[0];
    if (!first || first.models.length === 0) return;
    const firstModel = first.models[0];
    if (firstModel) {
      onChange({ provider: first.provider, model: firstModel.id });
    }
  }, [value, options, onChange]);

  const selectedKey = value ? `${value.provider}:${value.model}` : '';

  return (
    <select
      className={className}
      value={selectedKey}
      onChange={(e) => {
        const [provider, model] = e.target.value.split(':') as [ProviderId, string];
        if (provider && model) onChange({ provider, model });
      }}
    >
      {options.length === 0 ? <option value="">(no providers configured)</option> : null}
      {options.map(({ provider, models }) => (
        <optgroup key={provider} label={PROVIDER_LABELS[provider]}>
          {models.map((m) => (
            <option key={`${provider}:${m.id}`} value={`${provider}:${m.id}`}>
              {m.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
