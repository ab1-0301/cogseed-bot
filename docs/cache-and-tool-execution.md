# Cache accounting and bounded tool execution

Cache statistics describe provider-reported input tokens. They do not measure the fraction of requests that hit cache or guarantee a latency or cost reduction.

## Usage and cache policy

When authoritative counts exist, the cache-read ratio is `cacheReadTokens / totalInputTokens`. Total input includes uncached input and cache reads/creation. Missing or invalid provider values stay absent; they are not converted to confirmed cache misses. Repeated cumulative stream usage replaces prior values. Per-run totals measure consumption; `lastCallUsage` describes the last returned request rather than summing repeated history into a context-size estimate.

Native Runtime Chat Completions prefers a valid `prompt_tokens_details.cached_tokens` (including zero), falling back to a valid DeepSeek `prompt_cache_hit_tokens` only when the standard count is missing or invalid. Both counts must be non-negative safe integers; missing, negative, fractional, string or unsafe values remain unknown when neither field is valid. `prompt_tokens` remains total input: `prompt_cache_miss_tokens` is neither added to it nor treated as cache writes. Counts come from response fields, without inference from model names or endpoint URLs, and repeated cumulative usage snapshots are not added together.

Runtime metrics schema version 2 uses `input_tokens` for total input. Older rows with different semantics must not be combined without normalization. Provider totals can include other categories and are not rewritten to force arithmetic equality.

Custom compatible providers use declared transport capabilities for prompt-cache keys, session affinity and 24-hour retention. Model names and generic retention parameters are not proof of support. Optional diagnostics record counts and prefix hashes without prompts, arguments or credentials.

## Prompt and session stability

The durable transcript is an append-only prefix with the current request last. Volatile request controls remain scoped to the current request and are not persisted as user messages. Bounded in-memory foreground snapshots can retain earlier transport context while scope and input headroom permit. Archival, visibility/authority changes and headroom invalidate optional retention; an overflow can shed optional snapshots without replaying tools or changing the durable transcript.

## Tool execution and stopping

### Text read formatting reuse

Each Runtime runner owns a bounded in-memory read cache. Every `read_file` first checks the current policy and path permissions, then calls the existing `file_indexer.readRange`. Only a text result with a valid `sha256:` sourceHash can use the cache. That hash comes from the body observed by this read; there is no separate version probe, extra hash, or mtime/size/watch-based version inference.

Keys include user, session scope, tool, normalized path, sourceHash, the actual clamped character range and line-rendering format version. Cached values contain only numbered lines. Each response builds its own `runtime-file` wrapper from the current read's metadata, total, range and requested freshness. `freshness=verify` skips lookup and does not count as a cache hit; it may store neutral numbered text for a later ordinary read, without carrying over `verified` freshness.

Mutable text still incurs real file I/O on every read, including cache hits. Reuse saves only numbered-line formatting; it does not reduce executed-tool counts or imply lower model/token costs. Same-size external rewrites, preserved mtimes and path replacements are observed by the real read. Missing/invalid hashes and rich documents bypass lookup and storage; rich documents retain the existing stat-first protocol, with no extraction fallback in `read_file`.

Successful writes/edits invalidate their path. Shell, skill and connector dispatch invalidate the run scope even if dispatch fails. Entries are isolated by user/session and are not shared between runners. Formatting-cache hit/miss statistics are separate from provider prompt-cache tokens and knowledge reuse adoption metrics.

### Execution budgets

Independent supported read-only calls can share a bounded execution pool. Writes, shell, skills, connector calls and delegation remain barriers; results and emitted events preserve model order. Connector discovery reuses the existing live schema cache and preserves user tool selection.

Explicit per-turn tool-call budgets count actual executions across batches. Denied, unknown or skipped proposals do not spend execution slots; failed executions do. At the cap, remaining proposed calls receive paired skipped results. This cap limits tool executions, not model input tokens or overall cost.

At exhaustion, Core permits one tool-free summary request with at most 1,200 output tokens. It explains observed completed work, missing work and a next step. Empty, truncated, tool-using or failed summaries fall back to the deterministic receipt. The final reason remains `tool_call_limit`, which the host treats as an incomplete runtime result. There is no further tool loop or summary retry. A tool explicitly ending the turn retains precedence when no budget-skipped work remains.

Cancellation takes precedence over summary text. Returned summary consumption is still counted when cancellation suppresses its output. Permission requests are closed by request ID on cancellation, and the persisted cancellation status remains cancelled when projected back into the conversation.

Failure-loop protection distinguishes retryable tool failures from permission denials, cancellation and successful domain observations. These boundaries do not authorize retries, bypass approval or prove business completion. Completion requires actual tool receipts and any task-specific verification.
