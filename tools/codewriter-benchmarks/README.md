# Planning-response codewriter benchmarks

The benchmark freezes **planner and Jev decisions**, not codewriter requests.

```text
initial user prompt → planner / Jev / preparation dependencies
                      ║ checkpoint: operation input, controls and responses
                      → resume production workflow
                      → current CodeRequest → selected router → pipeline → inference
                      → production checks / assembly / repair
```

The same suite can be used with different request contracts, writer compositions and
inference providers. Request and inference events remain in execution journals only.

## Checkpoints and capture

There is one current suite: **`suite/manifest.json`**, containing 30 cases.
`codewriter-benchmarks-planning-checkpoint` is defined in
`vera/benchmarks/BenchmarkProtocol.ets`. Fresh captures retain the initial operation and
the ordered preparation responses (`role`, request fingerprint `key`, `value`), not the
planner's rendered request body, serialized continuation, program, language resources
or expected CodeRequests. Capture executes production preparation without coding.
Replay supplies frozen responses, rejects missing or unused decisions before coding,
and reconstructs the production continuation. Later response-induced dependencies
remain ordinary workflow calls.

The checked-in suite contains offline regression fixtures for production preparation
with the D123 needs prompt. It reuses the archived planner replies and the selector
replies for unchanged requests. It is not a D123 provider capture or a measure of D123
planner quality. Compare writers using the same suite.

The original December 30, 2026 capture is in commit
`5fb7bbc35731ed539877e8bb042c23a5766296e9` at `tools/codewriter-benchmarks/suite/`.
The original `manifest.json` has SHA-256
`0e61b7c522121402c8c51db024b3b9bfd7262442623ea8af647d7116f7cfc107`
and lists the original SHA-256 of every checkpoint. Its workflow lock identity is
`fe1302042a5fb64f0b9a63f5dbd6d013b50857348f7c1d8a33295ed6efb8a069`.

All 30 original checkpoints passed strict replay on the parent source. An offline
adapter then supplied those same replies to current production preparation. It checked
request order and bodies against the parent replay, and checked the fingerprints against
the original checkpoints after substituting the original system prompt for D123 in the
comparison only. The D123 prompt changed 31 of 38 planner fingerprints. The other seven
planner fingerprints, 47 selector fingerprints and 28 lookup fingerprints stayed the
same. No checkpoint bytes outside those 31 keys changed in `ae141eb446fa0ec96760ad3fa8e82c9cb3841347`.

The review fixes changed six of those fixtures. `hf-05-descriptive`,
`el-02-descriptive` and `si-01-terse` no longer ask the selector to verify a shell
that implements none of the requested behavior. Their other requests are unchanged.
In `hf-02-descriptive`, `pf-06-descriptive` and `tp-02-descriptive`, only the
`addEntry` return in the selector's program changed: it now keeps the date, time or
toggle draft. The selector still asks about a chart, envelope balances or the sorted
itinerary, respectively. Those features are not in the supplied programs, so these
three requests have explicit offline `no` answers without provider metadata. The
remaining 24 checkpoints are byte-for-byte unchanged. No live preparation services
were called. The suite lock records the sources and settings used for this replay.

Each request in `requests.json` has a case ID and one production operation input.

```json
[
  {"id":"counter","input":{"entry":"buildScreen","prompt":"Make a counter."}}
]
```

The manifest indexes checkpoints by ID and digest. Each checkpoint stores the operation controls
from capture. The device receives them with the checkpoint in `/job`. Both targets
reject different controls before replay and leave application settings unchanged.
Replay checks request fingerprints, including planner instructions and selector
criteria. Changed preparation calls can require recapture. A failed build can
still trigger whole-screen fallback and fresh lookups after resumption.

The suite lock records the sources and settings used to produce the checkpoints.
For the archived replies, see the original capture above. A new run can use changed code. Its separate execution lock records the current files and settings
so workers can detect changes between cases. ETS hashes follow the harness loader
(including `VERA_SOURCE_ROOT`), while resources follow `VERA_REPO_ROOT`. File names
stay relative so identical copies have the same identity. Device builds require
the loader and app project to use the same ETS root. Neither lock freezes
follow-up model replies.

Direct operation fixtures can exercise other real production entry points; a direct
program response alone is not an accepted application.

## Running

Requires the host TypeScript loader, for example:

```sh
export VERA_TYPESCRIPT_PATH=/path/to/typescript/lib/typescript.js
node tools/codewriter-benchmarks/capture.js --requests tools/codewriter-benchmarks/requests.json --out NEW_SUITE_DIR
node tools/codewriter-benchmarks/check-suite.js --suite NEW_SUITE_DIR/manifest.json
# Or validate the synchronized saved checkpoint cohort:
node tools/codewriter-benchmarks/check-suite.js \
  --suite tools/codewriter-benchmarks/suite/manifest.json
node tools/codewriter-benchmarks/codewriter-benchmarks.js --target host \
  --suite NEW_SUITE_DIR/manifest.json \
  --writers tools/codewriter-benchmarks/writers/cloud-production.json --out NEW_RUN_DIR
```

Capture can call live preparation services. Runs can call inference and response-induced
planning/Jev dependencies. They require explicit authorization/credentials; offline
checks below do neither. Never put credentials into writer profiles or logs.

Writer profiles select `pipelines` (`default`, `trained-model`, or illustration-only `compact-section`) independently from
inference execution configuration. The `replacement-program` writer profile and the
direct `program`/`legacy-program` operation entries were retired with the legacy
whole-program replacement path; replay historical checkpoints that use those entries
on the parent revision of the retirement change. The default composition uses the same source decoder as the cloud application for code operations; conversation turns remain raw. The shared ETS `BenchmarkWriters.ets` selects actual application pipeline slots for both targets; `pipeline-runner.js` is only the host journal adapter. Tests may supply
explicit typed slots and a fake server; there is no benchmark pipeline DSL.

`writer.js` implements inference execution only (`prompt`, `options` → `suffix`).
All pipelines supply ordered messages and optional assistant prefill, with no transport
mode or model control tokens. The supplied chat endpoint executor preserves ordered
tool messages and per-call budgets/temperature/thinking, and explicitly rejects
unsupported assistant prefill/constrained sampler controls. Other HTTP/native executors
may support these without changing pipeline rendering. No implicit rewriting,
flattening, dropped prefill or fallback.
The generic local chat transport reserves the full output allowance and rejects overflow. The trained llama-server executor rejects an input that fills context and caps generation to the remaining context, matching the upstream trained execution policy.
No automatic retries, allowance multiplication or backend switching occur.

Suites retain capture source identity and host deterministic clock/random settings. OHOS uses its device clock/random implementation; exact wall-clock or RNG parity is not claimed. A new writer or runner implementation requires a new execution identity, not a new suite. Frozen planning replay is checked offline before inference or device IO. A change to CodeRequest construction alone does not require recapture; changes to the planning interactions may require new captured decisions. Compare execution locks when interpreting results. Never rewrite the capture lock.
The process deadline bounds a case, not an additional model attempt.

## Device

`vera/benchmarks/DeviceBenchmarkAdapter.ets` executes the same prepared workflows **and pipelines
on-device**. The authenticated loopback host relay handles relayed inference, dependencies
and journals—not rendering, decoding or workflow execution. Native runs use the relay only for dependencies and journals.

- `/request` records and validates the actual encoded request; no historical request is compared.
- `/inference` carries actual `InferencePrompt` / `InferenceOptions` and returns an
  `InferenceSuffix` to the device pipeline for decoding.
- `/native-event` journals inference executed on-device without invoking host inference.
- `/response` records completed operation output. Zero/one/multiple inference calls
  belong to the same explicit invocation.
- The selected writer is invoked after frozen preparation has been restored; no historical request barrier.
- Source identity, one-device requirement and capability-protected loopback endpoint
  remain enforced. No uninstall, data clearing or saved-project mutation is performed.

`device.js --prepare 1 --suite MANIFEST` writes a build identity only. Build/install,
launching the runner and any live inference require separate authorization.
Both targets use `vera/benchmarks/BenchmarkRunner.ets` for invocation lifetime, frozen preparation replay, and result construction. Device completion is acknowledged separately from the result. The offline device test is host simulation, not an ArkTS build/device proof.

## Execution records

- `execution.jsonl`: `code-request` / `code-response` / `code-error`, and actual
  `inference-request` / `inference-response` / `inference-error` records. Each inference
  links to its request invocation, including concurrent or multi-call pipelines.
- `transport.jsonl`: backend IO, raw replies and local backend-rendered prefix/token counts.
- `dependencies.jsonl`: actual non-writer dependencies, separate from inference.
- `program.vera`, `result.json`, `checks.json`: workflow outcome and diagnostic checks.
- `operation-response.json`: direct operation response when no app assembly is involved.

Reports separate cases, coding cases, request invocations and inference calls.
Composition-only completion is not writer success; accepted bytecode/compile/smoke
is not complete task correctness or verified persistent/device behavior.

## Offline checks

```sh
node tools/codewriter-benchmarks/check-protocol.js
node tools/codewriter-benchmarks/check-prepared.js
node tools/codewriter-benchmarks/check.js
node tools/codewriter-benchmarks/check-device.js
```

Fresh fixtures exercise concrete request creation, JSON checkpoints, missing/extra frozen
decisions, old-format rejection, actual configured pipelines with zero/one/multiple
inference calls, different compositions from the same checkpoint, invocation linkage,
transport capability/capacity errors, and device-local pipeline execution via fake IO.

## Upstream trained model

The `trained-model` composition uses the installed release description and signature
index, the same typed operation inputs as the default composition, and pipeline-owned
trained request preprocessing. Plain program editing/repair collapses state only within
the local pipeline and returns a fully restored candidate to the ordinary workflow.
The fixed Qwen template uses thinking off, as the upstream training contract specifies;
adapter choices are explicit inference controls. No hidden cloud fallback.

- `writers/device-local-model.json`: actual native execution on the phone through
  upstream's queued llama.cpp implementation. The configured release must already
  be installed. All inference events are journaled via the relay; it does not infer.
- `writers/host-local-model.json`: host llama-server using the same Qwen renderer.
  Configure it with the installed release's base file only, the matching model alias
  (`vera-v4-e2-qwen3.5-2b-base` for VERA v4) and the profile's 8,192-token context.
  The current VERA v4 release has no LoRA adapters; for a release that has them,
  their IDs must match the profile. The runner checks the alias, context, single
  slot and loaded adapter names. Profiles do not download weights or switch global
  adapter scales.

The `writers/host-default.json` profile instead runs the default prompt strategy against a small host model. These profiles are examples, not measured model baselines.

## Illustration-only compact section writer

The `compact-section` router is an opt-in, illustration-only benchmark writer
for a small local model. It is not a proposed production replacement. It substitutes only the ordinary section initial, edit and rewrite
pipelines. These retain the task context and existing section/repair response
contracts, but use a concise language and UI signature prompt and cap each
inference at 2,000 output tokens. Whole-app, scene and discovered-platform-tool
sections retain the production prompt and allowance. This is not a trained
model strategy or a change to the default writer.

The two 8,192-context host profiles target an existing local Qwen3 0.6B
llama-server at `127.0.0.1:18961` (one slot, model alias `qwen3-0.6b`).
Compare them on the same frozen planning checkpoint:

```sh
node tools/codewriter-benchmarks/run.js --suite tools/codewriter-benchmarks/suite/manifest.json \
  --writers tools/codewriter-benchmarks/writers/host-small-default.json,tools/codewriter-benchmarks/writers/host-compact-section.json \
  --case pf-03-terse --out NEW_RUN_DIR
```

Use the actual backend-tokenized prefix lengths from `transport.jsonl`, context
reservation rejections, completed replies, output tokens, elapsed inference
times and workflow acceptance. A received reply alone is not proof that the
generated section compiles or fulfills its needs. No planner or Jev recapture
is required for this comparison.

The offline contract and continuation check is:

```sh
node tools/codewriter-benchmarks/check-compact-section.js
```

For a smaller controlled example, freeze the counter fixture's synthetic
planner and selector decisions and execute both writers against the same
local backend. This isolates generation from planning IO:

```sh
node tools/codewriter-benchmarks/compact-example.js --out NEW_RUN_DIR
```

The fixture uses real model inference and the real compiler/smoke path, but
its planning and selector dependencies are deterministic test doubles. Report
compile/acceptance separately from inference receipt.

Example host measurement (Qwen3 0.6B Q4_K_M, one CPU llama-server slot,
8,192-token context; one counter fixture run):

| Metric | Default | Compact section |
| --- | ---: | ---: |
| First backend-tokenized prompt | 22,142 | 1,538 |
| First output allowance | 6,000 | 2,000 |
| First model reply | context rejection | 115 tokens, stop |
| First reply elapsed | n/a | 4.92 s |
| Replies received over continuation | 0 | 4 |

The compact prompt was 93.1% shorter. Three replies completed normally and the
final retry reached the output limit; the custom section was not accepted by
the compiler/workflow. The default path was rejected by the context guard
before generation, not measured as a timeout. These numbers illustrate
context feasibility and access to model replies, not a code-quality or
device-performance improvement.

### Equal-context first-reply timing

For a latency comparison rather than a context-fit test, configure the same
Qwen3 0.6B model with a 32,768-token context on port 18966, one slot, eight CPU
threads and prompt caching disabled. Replay the two first logical inference
inputs from the counter example with the same 2,000-token output allowance:

```sh
node tools/codewriter-benchmarks/compare-first-replies.js \
  --source COMPACT_EXAMPLE_RUN --out NEW_RUN_DIR
```

Measured once on the same host (both replies stopped normally, no cached tokens):

| Metric | Default | Compact |
| --- | ---: | ---: |
| Input tokens | 22,142 | 1,538 |
| Prefill | 190.68 s | 2.93 s |
| Decode | 18.84 s | 1.61 s |
| First complete reply, wall clock | 209.91 s | 4.57 s |
| Output tokens | 93 | 109 |

The measured first complete reply was approximately 46 times faster with the
compact prompt. This is a single cold, first-call comparison with the same
context and output limits, not an end-to-end build or quality result.

### Full cloud suite comparison

Both writers replayed all 30 frozen planning checkpoints with DeepSeek Flash.
The compact pipelines were exercised by 24 cases; six were composition-only.

| Metric | Default | Compact |
| --- | ---: | ---: |
| Apps served (including fallbacks) | 30/30 | 30/30 |
| Custom sections accepted (no failures or missed needs) | 21/24 | 17/24 |
| Median initial input tokens | 24,495 | 3,428 |
| Total input tokens | 1,056,973 | 230,594 |
| Generation calls | 42 | 58 |
| Median inference response | 3.23 s | 2.31 s |
| Total coding-case continuation | 156.22 s | 178.04 s |

The compact strategy reduces context but loses some section quality and needs
more retries. The 2,000-token output cap contributed to five truncated replies;
this comparison measures the configured writers, not a prompt-only ablation.
Report this limitation rather than treating all served fallback apps as correct.

Reproduce the paired cloud run with:

```sh
node tools/codewriter-benchmarks/run.js --suite tools/codewriter-benchmarks/suite/manifest.json \
  --writers tools/codewriter-benchmarks/writers/cloud-production.json,tools/codewriter-benchmarks/writers/cloud-compact-section.json \
  --out NEW_RUN_DIR
```

### Matched correctness and latency demonstration

Use the counter fixture for a controlled architectural illustration. First
verify that the default and compact prompts both contain enough information
for a correct DeepSeek Flash response:

```sh
node tools/codewriter-benchmarks/compact-example.js \
  --provider cloud --out NEW_CLOUD_RUN_DIR
```

The executable verification compiles the complete generated program, starts
its real VM, locates the rendered enabled button, invokes its actual handler
twice and checks both the state and visible count: 0 → 1 → 2. Both cloud writers
passed this test in one generation request each. The measured logical prompts
were exactly equal to those used in the 32K-context local first-reply comparison
above. Thus the same compact prompt can produce a correct section with a
stronger model and substantially reduce the local provider's inference time.

This verifies the counter example, not universal equivalence: the local
model's outputs did not pass section validation, and the full cloud suite quantifies the quality tradeoff. In summary: the
counter example reduced prompt tokens by about 14× and first-response time by
about 46× on the same local model; the cloud suite shows some quality loss.
