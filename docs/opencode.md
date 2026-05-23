# opencode provider

kanbots can run agent tasks through the [opencode](https://opencode.ai)
CLI, alongside Claude Code and Codex. opencode is **provider-agnostic** — one
binary reaches Anthropic, OpenAI, Google, its own hosted `opencode/` and
`opencode-go/` models, and local backends — so a single kanbots adapter
exposes all of them.

## Install

opencode must be on your `PATH`. Follow the
[opencode install guide](https://opencode.ai); verify with:

```bash
opencode --version
```

## Sign in

opencode manages its own credentials — kanbots never stores them. In
**Settings → AI providers → opencode**, click **Sign in with opencode**,
which spawns:

```bash
opencode providers login
```

Credentials are written to `~/.local/share/opencode/auth.json`. Once that
file exists, kanbots shows opencode as _configured_. You can also sign in
from a terminal with the same command.

## Choose a model

The provider card offers a curated dropdown of the hosted `opencode-go/*`
models (DeepSeek, GLM, Kimi, MiMo, MiniMax, Qwen). Because opencode accepts
**any** `provider/model` string, the dropdown also has a **Custom model…**
entry that reveals a free-text field — type anything opencode supports, e.g.:

```
anthropic/claude-sonnet-4-5
openai/gpt-5
google/gemini-2.5-pro
opencode/big-pickle        # free hosted tier
```

opencode validates the string itself and surfaces an error fast if it's
unknown — kanbots does not maintain its own allow-list.

## Cost tracking

Unlike Claude/Codex, **opencode self-reports cost.** Every step of a run
emits its actual USD cost and token usage (including cached-token
breakdown), so the per-run cost and the cost-budget cap work for _every_
model — curated or custom. kanbots does not need a pricing table for
opencode, and there is no "cost unavailable" caveat for custom models.

## Carve-outs

Even when opencode is your default agent, **issue drafting and Sentry
analysis still run on Claude.** Those are short-form prompts whose output
format kanbots currently expects from Claude. This matches Codex's behavior.

## The hang guardrail

opencode's non-interactive CLI can occasionally hang with no output and no
error ([opencode#10411](https://github.com/anomalyco/opencode/issues/10411)).
kanbots guards against this with a **supervisor idle timeout**: if an
opencode run produces no output for a window (default 3 minutes), it is
killed via the normal stop path and the run is marked
_"killed: no output from agent (possible hang)."_ A missing-credential or
invalid-model run, by contrast, fails fast (exit 1) rather than hanging.

Tune the window with the environment variable:

```bash
KANBOTS_OPENCODE_IDLE_TIMEOUT_MS=300000   # 5 minutes; 0 disables it
```

Raise it if you dispatch tasks with legitimately long, silent tool calls
(big installs, long test suites); lower it to fail hung runs faster.

## How it maps internally

opencode's `opencode run --format json` emits one JSON object per line. The
adapter (`packages/dispatcher/src/adapters/opencode-cli.ts`) normalizes that
stream into kanbots' canonical events:

| kanbots event              | opencode source                                                                |
| -------------------------- | ------------------------------------------------------------------------------ |
| `text`                     | `text` events                                                                  |
| `tool_use` + `tool_result` | a single `tool_use` event (it arrives already completed, with output embedded) |
| `diff_hunk`                | `edit`/`write` tool metadata                                                   |
| `session`                  | synthesized from the `sessionID` on the first line                             |
| `result`                   | each `step_finish`, carrying that step's cost; usage is accumulated            |
| `rate_limit`               | `error` events matching the rate-limit patterns                                |

opencode's lowercase tool names (`read`, `write`, `edit`, `bash`) are
normalized to Claude's capitalized names so worktree containment works
unchanged.

> The behavior above was captured from a real `opencode` run during a
> feasibility spike; see the fixtures under
> `packages/dispatcher/tests/fixtures/opencode/`.
