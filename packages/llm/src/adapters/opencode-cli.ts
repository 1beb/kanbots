import {
  startAgentRun as defaultStartAgentRun,
  type AgentRunHandle,
  type StartAgentRunOptions,
} from '@kanbots/dispatcher';
import type {
  ChatRequest,
  ChatResponse,
  ProviderAdapter,
  ProviderCredentials,
  ValidateResult,
} from '../types.js';

/**
 * opencode CLI adapter. Wraps the dispatcher's `startAgentRun`, which routes
 * to the opencode-cli adapter inside the dispatcher when
 * `provider: 'opencode-cli'` is set on the run options.
 *
 * Auth: opencode finds its own credentials (`opencode providers login` writes
 * `~/.local/share/opencode/auth.json`). The app does not store or inject
 * opencode credentials.
 *
 * One-shot `chat()` is unsupported — same carve-out as codex: the composer
 * and sentry-analyzer continue to run on Claude.
 */
export const opencodeCliAdapter: ProviderAdapter = {
  id: 'opencode-cli',
  capabilities: {
    streaming: true,
    toolUse: true,
    parallelToolCalls: false,
    imageInput: true,
    resumeBySessionId: true,
    agentRuns: true,
  },

  async validate(_creds: ProviderCredentials): Promise<ValidateResult> {
    // No-op, mirroring codex: we don't probe `opencode` here. The dispatcher
    // surfaces a meaningful error if the binary is missing on PATH at run
    // time, and a missing-credential run fails fast (exit 1) rather than
    // hanging — confirmed in the feasibility spike.
    return { ok: true };
  },

  async chat(_req: ChatRequest, _creds: ProviderCredentials): Promise<ChatResponse> {
    throw new Error(
      'opencode-cli adapter does not support one-shot chat. Use `startAgentRun` for interactive runs.',
    );
  },

  startAgentRun(opts: StartAgentRunOptions, _creds: ProviderCredentials): AgentRunHandle {
    return defaultStartAgentRun({ ...opts, provider: 'opencode-cli' });
  },
};
