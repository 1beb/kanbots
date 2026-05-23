import { z } from 'zod';
import type { AgentRunProvider } from '@kanbots/dispatcher';
import type {
  AgentEvent,
  AgentRun,
  Card,
  ChatConversation,
  Message,
} from '@kanbots/local-store';
import type { ChatPayload, ChatPostMessageResult } from '../bridge.js';
import { alreadyActive, parseArgs } from './errors.js';
import type { HandlerDeps } from './types.js';

const KNOWN_PROVIDERS: ReadonlySet<AgentRunProvider> = new Set([
  'claude-code',
  'codex-cli',
  'opencode-cli',
]);

function resolveChatProvider(
  deps: HandlerDeps,
  explicit: AgentRunProvider | undefined,
  resumeFrom: AgentRun | null,
): AgentRunProvider {
  if (resumeFrom !== null) {
    const persisted = resumeFrom.provider;
    if (persisted && KNOWN_PROVIDERS.has(persisted as AgentRunProvider)) {
      return persisted as AgentRunProvider;
    }
    return 'claude-code';
  }
  if (explicit) return explicit;
  try {
    const def = deps.store.providerSettings.get().defaultProvider;
    if (def && KNOWN_PROVIDERS.has(def as AgentRunProvider)) {
      return def as AgentRunProvider;
    }
  } catch {
    // settings row may be missing on first run — fall through
  }
  return 'claude-code';
}

const createSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
  })
  .strict();

const getSchema = z
  .object({
    conversationId: z.number().int().positive(),
  })
  .strict();

const renameSchema = z
  .object({
    conversationId: z.number().int().positive(),
    title: z.string().min(1).max(200),
  })
  .strict();

const deleteSchema = z
  .object({
    conversationId: z.number().int().positive(),
  })
  .strict();

const PROVIDER_ENUM = z.enum(['claude-code', 'codex-cli', 'opencode-cli']);

const postMessageSchema = z
  .object({
    conversationId: z.number().int().positive(),
    body: z.string().min(1).max(65_536),
    dispatch: z.boolean().optional(),
    model: z.string().min(1).max(120).optional(),
    provider: PROVIDER_ENUM.optional(),
    appendSystemPrompt: z.string().max(20_000).optional(),
  })
  .strict();

const stopRunSchema = z
  .object({ runId: z.number().int().positive() })
  .strict();

const DEFAULT_TITLE = 'New chat';

/**
 * Derive a human-friendly chat title from the first user message. Falls back
 * to the default sentinel if the message is empty or all whitespace. Kept
 * deterministic and zero-cost (no LLM round-trip) — the user can always
 * rename via `chat:rename` if the auto-derived title is poor.
 */
function deriveChatTitle(body: string): string {
  const firstLine = body.split('\n').find((line) => line.trim().length > 0) ?? '';
  const cleaned = firstLine.replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) return DEFAULT_TITLE;
  if (cleaned.length <= 60) return cleaned;
  return `${cleaned.slice(0, 57)}…`;
}

const SYSTEM_PROMPT_DEFAULT = `KANBOTS_CHAT_CONTEXT — this conversation is a general-purpose chat with the kanbots agent. It is NOT scoped to any single issue.

You can use the kanban tools provided by the kanbots MCP server (createIssue, updateIssue, moveIssueStatus, archiveIssue, splitIssue, dispatchAgent, stopAgentRun, listIssues, getIssue, listAgentRuns, resolvePendingDecision) to act on the user's board, and the standard workspace tools (Bash, Read, Edit, Glob, Grep, Write) to inspect and edit code.

When the user asks about "the board", "open issues", "recent runs", or similar, prefer the kanban tools over reading the database directly.`;

function makeChatPayload(
  deps: HandlerDeps,
  conversation: ChatConversation,
): ChatPayload {
  const messages: Message[] = deps.store.messages.list(conversation.threadId);
  const events: AgentEvent[] = deps.store.events.listByThread(conversation.threadId);
  const cards: Card[] = deps.store.cards.listByThread(conversation.threadId);
  const activeRun = deps.store.agentRuns.findActiveForThread(conversation.threadId);
  const latestRun =
    activeRun ?? deps.store.agentRuns.findLatestForThread(conversation.threadId);
  return {
    conversation,
    messages,
    events,
    cards,
    activeRun,
    latestRun,
  };
}

export async function list(deps: HandlerDeps): Promise<ChatConversation[]> {
  return deps.store.chatConversations.list();
}

export async function create(
  deps: HandlerDeps,
  args: { title?: string },
): Promise<ChatPayload> {
  const parsed = parseArgs(createSchema, args ?? {});
  const conversation = deps.store.chatConversations.create({
    title: parsed.title ?? DEFAULT_TITLE,
  });
  return makeChatPayload(deps, conversation);
}

export async function get(
  deps: HandlerDeps,
  args: { conversationId: number },
): Promise<ChatPayload> {
  const parsed = parseArgs(getSchema, args);
  const conversation = deps.store.chatConversations.findById(parsed.conversationId);
  if (!conversation) {
    throw new Error(`chat conversation ${parsed.conversationId} not found`);
  }
  return makeChatPayload(deps, conversation);
}

export async function rename(
  deps: HandlerDeps,
  args: { conversationId: number; title: string },
): Promise<ChatConversation> {
  const parsed = parseArgs(renameSchema, args);
  return deps.store.chatConversations.rename(parsed.conversationId, parsed.title);
}

export async function deleteConversation(
  deps: HandlerDeps,
  args: { conversationId: number },
): Promise<{ ok: true }> {
  const parsed = parseArgs(deleteSchema, args);
  const conversation = deps.store.chatConversations.findById(parsed.conversationId);
  if (!conversation) return { ok: true };
  // If a run is active on this conversation's thread, stop it first so we
  // don't leave an orphaned claude process behind.
  const active = deps.store.agentRuns.findActiveForThread(conversation.threadId);
  if (active !== null) {
    try {
      await deps.supervisor.stop(active.id);
    } catch {
      // best-effort
    }
  }
  deps.store.chatConversations.delete(parsed.conversationId);
  return { ok: true };
}

export async function postMessage(
  deps: HandlerDeps,
  args: {
    conversationId: number;
    body: string;
    dispatch?: boolean;
    model?: string;
    provider?: 'claude-code' | 'codex-cli' | 'opencode-cli';
    appendSystemPrompt?: string;
  },
): Promise<ChatPostMessageResult> {
  const parsed = parseArgs(postMessageSchema, args);
  const conversation = deps.store.chatConversations.findById(parsed.conversationId);
  if (!conversation) {
    throw new Error(`chat conversation ${parsed.conversationId} not found`);
  }
  const dispatch = parsed.dispatch ?? true;

  // Snapshot the existing message count *before* inserting so we can detect
  // whether this is the first user turn — used below to auto-title an
  // untitled chat from the first prompt.
  const priorMessageCount = deps.store.messages.list(conversation.threadId).length;

  const message = deps.store.messages.create({
    threadId: conversation.threadId,
    role: 'user',
    body: parsed.body,
  });
  deps.store.chatConversations.touch(conversation.id);

  if (priorMessageCount === 0 && conversation.title === DEFAULT_TITLE) {
    const derived = deriveChatTitle(parsed.body);
    if (derived !== DEFAULT_TITLE) {
      deps.store.chatConversations.rename(conversation.id, derived);
    }
  }

  let dispatchError: string | null = null;
  let activeRun: AgentRun | null = null;
  let latestRun: AgentRun | null = null;
  if (dispatch) {
    const active = deps.store.agentRuns.findActiveForThread(conversation.threadId);
    const latest = active ?? deps.store.agentRuns.findLatestForThread(conversation.threadId);
    // If the user explicitly picked a provider that doesn't match the latest
    // run's provider, treat it as a provider switch and start a fresh run
    // instead of silently resuming the old session under the wrong CLI.
    const switchingProvider =
      active === null &&
      parsed.provider !== undefined &&
      latest !== null &&
      latest.provider !== null &&
      latest.provider !== parsed.provider;
    const willResume =
      !switchingProvider &&
      ((active !== null && active.status === 'awaiting_input') ||
        (active === null && latest !== null && latest.sessionId !== null));
    const willStart = active === null && !willResume;
    if (active !== null && !willResume) {
      throw alreadyActive(`agent run #${active.id} is already ${active.status}`, active);
    }
    const appendSystemPrompt =
      parsed.appendSystemPrompt !== undefined
        ? `${SYSTEM_PROMPT_DEFAULT}\n\n${parsed.appendSystemPrompt}`
        : SYSTEM_PROMPT_DEFAULT;
    // Resolve the provider that will actually be spawned *before* preparing
    // the MCP wiring — claude wants `--mcp-config <file>`, codex wants
    // `-c mcp_servers.<name>.*` overrides, and passing the wrong shape
    // crashes the child immediately (codex rejects `--mcp-config` as an
    // unknown flag and exits with code 2).
    const dispatchProvider = resolveChatProvider(
      deps,
      parsed.provider,
      willResume ? latest : null,
    );
    let toolPrep: Awaited<ReturnType<NonNullable<typeof deps.chatTools>['prepareForRun']>> | null = null;
    if (deps.chatTools) {
      try {
        toolPrep = await deps.chatTools.prepareForRun({ provider: dispatchProvider });
      } catch {
        toolPrep = null;
      }
    }
    try {
      if (willResume && latest !== null) {
        await deps.supervisor.resumeChat({
          runId: latest.id,
          prompt: parsed.body,
          appendSystemPrompt,
          ...(toolPrep ? { extraArgs: toolPrep.extraArgs, env: toolPrep.env } : {}),
        });
      } else if (willStart) {
        await deps.supervisor.startChat({
          threadId: conversation.threadId,
          prompt: parsed.body,
          ...(parsed.model !== undefined ? { model: parsed.model } : {}),
          ...(parsed.provider !== undefined ? { provider: parsed.provider } : {}),
          appendSystemPrompt,
          ...(toolPrep ? { extraArgs: toolPrep.extraArgs, env: toolPrep.env } : {}),
        });
      }
    } catch (err) {
      dispatchError = err instanceof Error ? err.message : String(err);
      if (toolPrep) toolPrep.cleanup();
    }
  }

  activeRun = deps.store.agentRuns.findActiveForThread(conversation.threadId);
  latestRun = activeRun ?? deps.store.agentRuns.findLatestForThread(conversation.threadId);

  const updated = deps.store.chatConversations.findById(conversation.id) ?? conversation;
  return {
    conversation: updated,
    message,
    activeRun,
    latestRun,
    ...(dispatchError !== null ? { dispatchError } : {}),
  };
}

export async function stopRun(
  deps: HandlerDeps,
  args: { runId: number },
): Promise<AgentRun> {
  const parsed = parseArgs(stopRunSchema, args);
  return deps.supervisor.stop(parsed.runId);
}
