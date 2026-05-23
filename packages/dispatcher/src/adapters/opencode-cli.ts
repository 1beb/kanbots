import { detectRateLimit as detectRateLimitFromText, type StreamEvent } from '../stream-parser.js';
import type { AgentCliAdapter, BuildArgsInput, ComposePromptInput } from './types.js';

// Schema captured from a real `opencode 1.15.10` run
// (`opencode run --format json`). Fixtures live in
// tests/fixtures/opencode/. The stream is one JSON object per line with the
// envelope { type, part, sessionID, timestamp }. Five `type` values are
// observed: step_start, tool_use, text, step_finish, error. Notably opencode
// has NO separate tool_result event (a tool_use arrives already `completed`
// with its output embedded) and NO session-init event (`sessionID` is on
// every line). See spiketest/FINDINGS.md for the full report.

interface OpencodeTokens {
  total?: number;
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
}

interface OpencodeToolState {
  status?: string;
  input?: unknown;
  output?: unknown;
  metadata?: { exit?: number | null; diff?: unknown; truncated?: boolean } & Record<
    string,
    unknown
  >;
  title?: string;
}

interface OpencodePart {
  type?: string;
  // text events
  text?: string;
  // tool_use events
  tool?: string;
  callID?: string;
  state?: OpencodeToolState;
  // step_finish events
  cost?: number;
  tokens?: OpencodeTokens;
  reason?: string;
}

interface OpencodeError {
  name?: string;
  data?: { message?: string; ref?: string };
}

interface OpencodeEnvelope {
  type: string;
  sessionID?: string;
  part?: OpencodePart;
  error?: OpencodeError;
  timestamp?: number;
}

const SYSTEM_PROMPT_DELIMITER = '\n\n---\n\n';

// opencode names its tools lowercase (read/write/edit/bash/...). kanbots'
// containment.ts and diff-hunk logic key on Claude's capitalized names, so we
// normalize here — the architectural rule the codex adapter also follows:
// tool-name mapping lives in the adapter, never in containment.
const TOOL_NAME_MAP: Readonly<Record<string, string>> = Object.freeze({
  read: 'Read',
  write: 'Write',
  edit: 'Edit',
  bash: 'Bash',
  list: 'LS',
  glob: 'Glob',
  grep: 'Grep',
  webfetch: 'WebFetch',
  todowrite: 'TodoWrite',
  todoread: 'TodoRead',
  patch: 'Edit',
});

function normalizeToolName(tool: string): string {
  return TOOL_NAME_MAP[tool.toLowerCase()] ?? tool;
}

function num(x: unknown): number {
  return typeof x === 'number' && Number.isFinite(x) ? x : 0;
}

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null;
}

/**
 * opencode's adapter is created per-run (not a shared singleton like
 * claude/codex) because it must accumulate token counts across `step_finish`
 * events: opencode reports usage *per step*, while kanbots persists the run
 * total from the final `result` event. The closure below holds that
 * per-run state. The worker calls this factory once per `startAgentRun`.
 */
export function createOpencodeCliAdapter(): AgentCliAdapter {
  let sessionEmitted = false;
  let accInput = 0;
  let accOutput = 0;

  return {
    command: 'opencode',
    promptDelivery: 'argv',

    buildArgs(opts: BuildArgsInput): string[] {
      // opencode has no `--append-system-prompt`; composePrompt prepends it to
      // the user prompt instead (same as codex). `allowedTools` is N/A — the
      // tool surface is gated by --dangerously-skip-permissions + the
      // isolated worktree the dispatcher already runs us in.
      const args: string[] = ['run', '--format', 'json', '--dangerously-skip-permissions'];
      if (opts.model) {
        args.push('-m', opts.model);
      }
      const isResume =
        typeof opts.resumeFromSessionId === 'string' && opts.resumeFromSessionId.length > 0;
      if (isResume) {
        // `-s <id>` continues a specific session — the analogue of claude's
        // `--resume`. The id is exactly the `sessionID` from the JSON stream.
        args.push('-s', opts.resumeFromSessionId as string);
      }
      if (opts.extraArgs && opts.extraArgs.length > 0) {
        args.push(...opts.extraArgs);
      }
      return args;
    },

    composePrompt(input: ComposePromptInput): string {
      if (!input.systemPrompt || input.systemPrompt.length === 0) {
        return input.prompt;
      }
      return `${input.systemPrompt}${SYSTEM_PROMPT_DELIMITER}${input.prompt}`;
    },

    parseLine(line: string): StreamEvent[] {
      const trimmed = line.trim();
      if (trimmed.length === 0) return [];
      if (!trimmed.startsWith('{')) return [];
      let ev: OpencodeEnvelope;
      try {
        ev = JSON.parse(trimmed) as OpencodeEnvelope;
      } catch (err) {
        return [
          {
            kind: 'parse_error',
            raw: trimmed,
            message: err instanceof Error ? err.message : String(err),
          },
        ];
      }
      if (typeof ev.type !== 'string') return [];

      const out: StreamEvent[] = [];
      // opencode has no session-init event; synthesize one from the first
      // line that carries a sessionID. The supervisor's handler is an
      // idempotent update, so emitting at most once is sufficient.
      if (!sessionEmitted && typeof ev.sessionID === 'string' && ev.sessionID.length > 0) {
        out.push({ kind: 'session', sessionId: ev.sessionID, model: null });
        sessionEmitted = true;
      }

      switch (ev.type) {
        case 'step_start':
          break;
        case 'text': {
          const text = ev.part?.text;
          if (typeof text === 'string') {
            out.push(...extractTextWithDecisions(text));
          }
          break;
        }
        case 'tool_use':
          out.push(...mapToolUse(ev.part));
          break;
        case 'step_finish': {
          const tokens = ev.part?.tokens;
          if (tokens) {
            accInput += num(tokens.input);
            // reasoning tokens are model-generated; fold them into output.
            accOutput += num(tokens.output) + num(tokens.reasoning);
          }
          // Cost is reported PER STEP. We emit a `result` per step carrying
          // this step's cost (the supervisor sums totalCostUsd across result
          // events) and the accumulated token totals (so the final result —
          // step_finish with reason "stop" — persists run-wide token usage).
          out.push({
            kind: 'result',
            isError: false,
            text: '',
            tokenUsage: { input: accInput, output: accOutput },
            durationMs: null,
            totalCostUsd: typeof ev.part?.cost === 'number' ? ev.part.cost : null,
          });
          break;
        }
        case 'error': {
          const message = ev.error?.data?.message ?? ev.error?.name ?? 'opencode stream error';
          const rl = detectRateLimitFromText(message);
          if (rl) out.push(rl);
          out.push({
            kind: 'result',
            isError: true,
            text: message,
            tokenUsage:
              accInput > 0 || accOutput > 0 ? { input: accInput, output: accOutput } : null,
            durationMs: null,
            totalCostUsd: null,
          });
          break;
        }
        default:
          break;
      }
      return out;
    },

    detectRateLimit(text: string) {
      return detectRateLimitFromText(text);
    },
  };
}

function mapToolUse(part: OpencodePart | undefined): StreamEvent[] {
  if (!part || typeof part.callID !== 'string' || typeof part.tool !== 'string') {
    return [];
  }
  const toolUseId = part.callID;
  const name = normalizeToolName(part.tool);
  const state = part.state ?? {};
  const out: StreamEvent[] = [{ kind: 'tool_use', toolUseId, name, input: state.input ?? null }];
  out.push(...extractOpencodeDiffHunks(toolUseId, name, state.input));
  // opencode emits the tool_use already `completed` with its output embedded,
  // so we synthesize the matching tool_result from the same event.
  if (typeof state.status === 'string') {
    const exit = state.metadata?.exit;
    const isError = (typeof exit === 'number' && exit !== 0) || state.status !== 'completed';
    out.push({
      kind: 'tool_result',
      toolUseId,
      isError,
      content: state.output ?? null,
    });
  }
  return out;
}

/**
 * Synthesize diff_hunk events from opencode edit/write tool inputs. opencode's
 * edit tool uses { filePath, oldString, newString }; write uses
 * { filePath, content } — different field names than Claude's, so we can't
 * reuse stream-parser's extractDiffHunkEvents directly.
 */
function extractOpencodeDiffHunks(
  toolUseId: string,
  name: string,
  input: unknown,
): Array<Extract<StreamEvent, { kind: 'diff_hunk' }>> {
  if (!isObject(input)) return [];
  if (name === 'Edit') {
    const filePath = typeof input.filePath === 'string' ? input.filePath : null;
    const before = typeof input.oldString === 'string' ? input.oldString : null;
    const after = typeof input.newString === 'string' ? input.newString : null;
    if (!filePath || before === null || after === null) return [];
    return [{ kind: 'diff_hunk', toolUseId, filePath, opIndex: 0, mode: 'edit', before, after }];
  }
  if (name === 'Write') {
    const filePath = typeof input.filePath === 'string' ? input.filePath : null;
    const after = typeof input.content === 'string' ? input.content : null;
    if (!filePath || after === null) return [];
    return [
      { kind: 'diff_hunk', toolUseId, filePath, opIndex: 0, mode: 'write', before: null, after },
    ];
  }
  return [];
}

const DECISION_BLOCK_RE = /```kanbots-decision\s*\n([\s\S]*?)\n```/g;

// Mirror of the codex adapter's extractTextWithDecisions: re-run the
// decision-block detector over assistant text so decision cards work for
// opencode too.
function extractTextWithDecisions(text: string): StreamEvent[] {
  if (text.length === 0) return [];
  const out: StreamEvent[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(DECISION_BLOCK_RE)) {
    const before = text.slice(lastIndex, match.index ?? 0);
    if (before.trim().length > 0) out.push({ kind: 'text', text: before });
    const body = match[1] ?? '';
    const decision = parseDecisionBody(body);
    if (decision) out.push(decision);
    lastIndex = (match.index ?? 0) + match[0].length;
  }
  const tail = text.slice(lastIndex);
  if (tail.trim().length > 0) out.push({ kind: 'text', text: tail });
  if (out.length === 0 && text.trim().length > 0) {
    out.push({ kind: 'text', text });
  }
  return out;
}

function parseDecisionBody(body: string): StreamEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isObject(parsed)) return null;
  const question = typeof parsed.question === 'string' ? parsed.question : null;
  const rawOptions = Array.isArray(parsed.options) ? parsed.options : null;
  if (!question || !rawOptions) return null;
  const options: Array<{ value: string; label: string }> = [];
  for (const opt of rawOptions) {
    if (!isObject(opt)) continue;
    const value = typeof opt.value === 'string' ? opt.value : null;
    const label = typeof opt.label === 'string' ? opt.label : value;
    if (value && label) options.push({ value, label });
  }
  if (options.length === 0) return null;
  return { kind: 'decision', question, options };
}
