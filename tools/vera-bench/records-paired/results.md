# Editable and computed records on the phone

The second complete run was faster in total but did not show a reliable reduction in writer work.
The largest saving was on a request where neither layout was used. Keep this experiment opt-in.

## Setup

Eight record-related descriptive requests from the development set, not a random sample or a holdout.
Each arm generated a new application on the same phone with DeepSeek Flash and cloud TypeSafe Jev.
B used the compact NeedsPlan prompt. C also offered editable records and two-operand row arithmetic
with an optional sum. Neither arm included the four older host-only layout experiments. The two arms
did not share planner output or writer responses. Arm order followed the original dev index, not the
subset index. The runner verified the exact prompt, mode and provider flags for every submission.

The pilot is described in [record-benchmark.md](../../../docs/record-benchmark.md). No persistent
project was created. In-place updates preserved identity and first install time. The saved project
index and settings hashes before and after the runs matched. Benchmark mode was switched off.

## Second complete run

Time is gen-start to gen-end in seconds, not host automation time. Both arms recorded zero wait time.
Writer calls include retries and repairs, inferred from legacy turn traces rather than billing records.
All 16 attempts reported builds. This is not a correctness verdict.

| Request | First | B seconds | C seconds | B writes | C writes | Layout present in C source |
|---|---|---:|---:|---:|---:|---|
| el-03 Grades | B | 14.581 | 13.327 | 1 | 1 | Computed, writer handles grade and warning |
| hc-03 Repairs | B | 2.398 | 3.888 | 0 | 0 | None |
| pf-01 Purchases | B | 42.030 | 16.249 | 5 | 2 | None, record_log |
| pt-02 Task ranking | C | 11.248 | 10.753 | 1 | 1 | None |
| pt-03 Thought inbox | B | 2.160 | 5.149 | 0 | 0 | Editable |
| si-02 Pantry | C | 1.677 | 13.244 | 0 | 2 | Editable, writer handles adjustments |
| tp-03 Travel | B | 12.541 | 4.646 | 1 | 0 | Computed, amount times rate |
| ts-04 Shifts | C | 27.385 | 15.931 | 2 | 2 | Editable, writer handles shift calculations |
| Total | | 114.020 | 83.187 | 10 | 8 | Five selected |

| Metric | B | C |
|---|---:|---:|
| Mean seconds | 14.253 | 10.398 |
| Median seconds | 11.895 | 11.999 |
| No writer calls | 3 | 3 |
| Writer seconds | 52.788 | 31.924 |
| Writer input tokens | 315,724 | 240,476 |
| Writer output tokens | 12,606 | 6,238 |
| All model turns | 21 | 19 |
| All model input tokens | 328,151 | 252,927 |
| All model output tokens | 14,801 | 8,516 |
| Agent Jev calls | 31 | 43 |

C was faster in five pairs. Purchases accounted for 25.781 of the 30.833 second difference. Excluding
purchases, writer time increased from 21.028 to 25.202 seconds. For the five requests where C actually
used a layout, writer calls rose from four to five, writer output from 3,210 to 3,849 tokens and writer
time from 18.135 to 21.464 seconds. These subsets are diagnostics, not causal estimates.

Travel used different plans. B sent two figure needs to the writer. C described conversion and summation
as one other need, built the row and sum, and required no writer after alignment. This does not prove
that the same plan would have been faster. The phone run measured generation, not local LLM inference.

The host VM recompiled the exact C sources from phone traces. The thought inbox changed one of two
entries, reloaded, cancelled an edit, removed and restored a row. Travel converted 10 EUR at 1.2 and
500 JPY at 0.01 to 12 and 5 USD. Changing 10 to 20 updated 17 to 29 USD. Reload, remove and undo gave
29, 24 and 29. These were not taps on the phone. The remaining apps have no full behavioral verdict.

## Earlier runs and builds

* First complete run: 16 builds, B 70.148 s and C 94.052 s. Writer calls 8 and 7, writer time 22.683
  and 38.046 s, writer output 4,139 and 4,717 tokens. The runner timed out during travel B. Its existing
  terminal trace was recovered without a second submission. A runner revision was recorded in the
  continuation journal for the remaining arms. Private root: `~/vera-benchmarks/phone-records-WJvCeN`.
* The next build added numeric, draft, pagination, confidence and read-only preview protections. The
  single grade B run took 11.906 s. Leaving full screen tried to snapshot a read-only session, so that
  batch stopped. It is not part of either comparison. Root: `~/vera-benchmarks/phone-records-v2-ZGMkuS`.
* The second complete run fixed exiting the read-only preview and kept `entryTotal` with the writer
  when it meant a sum of the first numeric field rather than computed values. Its private root is
  `~/vera-benchmarks/phone-records-final-31GKcN`. Measured HAP SHA-256:
  `a1ae1221627f2c2fc9f88b141e7b4954b52546093438ad4a0e2bc45520c45aff`.
* After measurement the binder was tightened to keep literal units and editable suffixes with the
  writer rather than equating a field identifier to its value. This build passed host tests and was
  installed, not rebenchmarked. SHA-256:
  `2fd69de4be9d7f375589f90f6ddeca77116dd9da10c4cd2fe2f7d3d2c66e0011`.

Offline checks with `VERA_TYPESCRIPT_PATH` set, from the repository root:

```sh
node tools/vera-harness/record-layout-check.js
python3 -m unittest discover -s tools/vera-bench/records-paired -p 'test_*.py'
node tools/vera-bench/records-paired/verify-phone-sources.js ~/vera-benchmarks/phone-records-final-31GKcN/pairs
```
