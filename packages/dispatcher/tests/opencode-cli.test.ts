import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createOpencodeCliAdapter } from '../src/adapters/opencode-cli.js';
import type { StreamEvent } from '../src/stream-parser.js';

function fixture(name: string): string[] {
  const path = fileURLToPath(new URL(`./fixtures/opencode/${name}`, import.meta.url));
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0);
}

// Run every line of a captured fixture through one adapter instance, the way
// the worker does, and collect the full StreamEvent sequence.
function runFixture(name: string): StreamEvent[] {
  const adapter = createOpencodeCliAdapter();
  const events: StreamEvent[] = [];
  for (const line of fixture(name)) {
    events.push(...adapter.parseLine(line));
  }
  return events;
}

describe('opencode adapter — buildArgs', () => {
  it('builds a run invocation with json + skip-permissions', () => {
    const args = createOpencodeCliAdapter().buildArgs({});
    expect(args).toEqual(['run', '--format', 'json', '--dangerously-skip-permissions']);
  });

  it('adds -m for model and -s for resume', () => {
    const args = createOpencodeCliAdapter().buildArgs({
      model: 'opencode-go/deepseek-v4-flash',
      resumeFromSessionId: 'ses_abc',
    });
    expect(args).toEqual([
      'run',
      '--format',
      'json',
      '--dangerously-skip-permissions',
      '-m',
      'opencode-go/deepseek-v4-flash',
      '-s',
      'ses_abc',
    ]);
  });

  it('appends extraArgs last', () => {
    const args = createOpencodeCliAdapter().buildArgs({ extraArgs: ['--agent', 'plan'] });
    expect(args.slice(-2)).toEqual(['--agent', 'plan']);
  });
});

describe('opencode adapter — composePrompt', () => {
  it('prepends the system prompt with the codex delimiter', () => {
    const adapter = createOpencodeCliAdapter();
    expect(adapter.composePrompt?.({ systemPrompt: 'SYS', prompt: 'do it' })).toBe(
      'SYS\n\n---\n\ndo it',
    );
  });

  it('returns the prompt unchanged when there is no system prompt', () => {
    const adapter = createOpencodeCliAdapter();
    expect(adapter.composePrompt?.({ prompt: 'do it' })).toBe('do it');
  });
});

describe('opencode adapter — multi-tool run (real fixture)', () => {
  const events = runFixture('multi-tool.jsonl');

  it('emits exactly one session event from the first line', () => {
    const sessions = events.filter((e) => e.kind === 'session');
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      kind: 'session',
      sessionId: expect.stringMatching(/^ses_/),
    });
  });

  it('normalizes lowercase tool names to Claude names', () => {
    const toolNames = events
      .filter((e) => e.kind === 'tool_use')
      .map((e) => (e as Extract<StreamEvent, { kind: 'tool_use' }>).name);
    expect(toolNames).toEqual(['Read', 'Write', 'Bash']);
  });

  it('pairs each tool_use with a synthesized tool_result', () => {
    const toolUses = events.filter((e) => e.kind === 'tool_use');
    const toolResults = events.filter((e) => e.kind === 'tool_result');
    expect(toolResults).toHaveLength(toolUses.length);
    // bash exited 0 → not an error
    const bashResult = toolResults.find(
      (_e, i) => (toolUses[i] as Extract<StreamEvent, { kind: 'tool_use' }>).name === 'Bash',
    ) as Extract<StreamEvent, { kind: 'tool_result' }>;
    expect(bashResult.isError).toBe(false);
    expect(bashResult.content).toBe('9\n');
  });

  it('emits the assistant text answer', () => {
    const texts = events
      .filter((e) => e.kind === 'text')
      .map((e) => (e as Extract<StreamEvent, { kind: 'text' }>).text);
    expect(texts).toContain('9');
  });

  it('reports per-step cost on each result event', () => {
    const costs = events
      .filter((e) => e.kind === 'result')
      .map((e) => (e as Extract<StreamEvent, { kind: 'result' }>).totalCostUsd);
    expect(costs.every((c) => typeof c === 'number' && c > 0)).toBe(true);
    // The supervisor sums these; the run total should be ~0.00189.
    const total = costs.reduce((a, c) => a + (c ?? 0), 0);
    expect(total).toBeCloseTo(0.0018893504, 6);
  });

  it('accumulates token usage so the final result holds run totals', () => {
    const results = events.filter((e) => e.kind === 'result') as Array<
      Extract<StreamEvent, { kind: 'result' }>
    >;
    const last = results[results.length - 1];
    // input is the sum of per-step input tokens (11773+171+68+56).
    expect(last.tokenUsage?.input).toBe(12068);
    // output folds in reasoning tokens: (60+96+95+2)+(47+41+7+6).
    expect(last.tokenUsage?.output).toBe(354);
    // monotonic non-decreasing accumulation
    const inputs = results.map((r) => r.tokenUsage?.input ?? 0);
    expect(inputs).toEqual([...inputs].sort((a, b) => a - b));
  });
});

describe('opencode adapter — edit run (real fixture)', () => {
  const events = runFixture('edit.jsonl');

  it('normalizes the edit tool and emits a diff_hunk', () => {
    const toolNames = events
      .filter((e) => e.kind === 'tool_use')
      .map((e) => (e as Extract<StreamEvent, { kind: 'tool_use' }>).name);
    expect(toolNames).toContain('Edit');
    const hunks = events.filter((e) => e.kind === 'diff_hunk') as Array<
      Extract<StreamEvent, { kind: 'diff_hunk' }>
    >;
    expect(hunks.length).toBeGreaterThanOrEqual(1);
    const hunk = hunks[0];
    expect(hunk.mode).toBe('edit');
    expect(hunk.filePath).toMatch(/hello\.txt$/);
    expect(hunk.before).toContain('lazy');
    expect(hunk.after).toContain('sleepy');
  });
});

describe('opencode adapter — error run (real fixture)', () => {
  const events = runFixture('error.jsonl');

  it('maps opencode error events to a failed result', () => {
    const results = events.filter((e) => e.kind === 'result') as Array<
      Extract<StreamEvent, { kind: 'result' }>
    >;
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results.every((r) => r.isError)).toBe(true);
    expect(results[0].text).toMatch(/Model not found/i);
  });
});

describe('opencode adapter — robustness', () => {
  it('returns parse_error for malformed JSON', () => {
    const out = createOpencodeCliAdapter().parseLine('{not json');
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe('parse_error');
  });

  it('ignores blank and non-JSON lines', () => {
    const adapter = createOpencodeCliAdapter();
    expect(adapter.parseLine('')).toEqual([]);
    expect(adapter.parseLine('   ')).toEqual([]);
    expect(adapter.parseLine('plain status text')).toEqual([]);
  });

  it('flags a non-zero bash exit as an error result', () => {
    const adapter = createOpencodeCliAdapter();
    const line = JSON.stringify({
      type: 'tool_use',
      sessionID: 'ses_x',
      part: {
        type: 'tool',
        tool: 'bash',
        callID: 'call_1',
        state: {
          status: 'completed',
          input: { command: 'false' },
          output: '',
          metadata: { exit: 1 },
        },
      },
    });
    const out = adapter.parseLine(line);
    const result = out.find((e) => e.kind === 'tool_result') as Extract<
      StreamEvent,
      { kind: 'tool_result' }
    >;
    expect(result.isError).toBe(true);
  });

  it('detects an upstream rate-limit error', () => {
    const adapter = createOpencodeCliAdapter();
    const line = JSON.stringify({
      type: 'error',
      sessionID: 'ses_x',
      error: { name: 'UnknownError', data: { message: 'Error 429: rate limit exceeded' } },
    });
    const out = adapter.parseLine(line);
    expect(out.some((e) => e.kind === 'rate_limit')).toBe(true);
    expect(out.some((e) => e.kind === 'result' && e.isError)).toBe(true);
  });
});
