# Planner regression check after rebasing onto main

30 December 2026 · upstream `e3c193dc` · host VM · 16 requests per planner

**Keep B as the default.** B had the shortest median time to an app. D made six fewer
writer calls and opened one more app, but its chess clock reset both sides on a switch.
Its budget app opened without the requested Settings page. The [larger comparison](planner-comparison.md)
also found that opening a screen can overstate how often the requested controls work.

## Live comparison

| Metric | A · upstream | B · default | D · D123 |
|---|---:|---:|---:|
| Opened | 15/16 | 15/16 | 16/16 |
| Opened in five seconds | 12 | 11 | 12 |
| Opened without a writer | 8 | 9 | 9 |
| Median time to app | 2.29 s | 1.43 s | 1.84 s |
| Mean time to app | 3.40 s | 4.77 s | 3.01 s |
| 90th percentile | 6.79 s | 12.79 s | 5.70 s |
| Median on the 15 common openings | 2.29 s | 1.43 s | 2.15 s |
| Planner calls | 16 | 16 | 16 |
| Selector calls | 25 | 33 | 27 |
| Initial writer calls | 7 | 6 | 7 |
| Writer repairs and edits | 2 | 9 | 2 |
| **Total writer calls** | **9** | **15** | **9** |
| Planner tokens | 61,460 | 22,890 | 24,301 |
| Selector tokens | 124,640 | 83,384 | 57,194 |
| Writer tokens | 234,448 | 413,749 | 234,506 |
| **All reported tokens** | **420,548** | **520,023** | **316,001** |
| Output tokens across all stages | 44,277 | 34,781 | 21,269 |
| Estimated total at app rates | $0.0159 | $0.0223 | $0.0109 |
| Clarifications shown | 0 | 2 | 1 |

Time runs from `buildScreen` through initialization and decoding of a nonempty final view.
It includes planning, selection, writing, repairs and compilation. The host accepted each
offered default immediately. Subtracting answer waits removed zero recorded milliseconds.
Latency uses successful opens. Usage includes failures, cached input and all reported output.
All 166 calls reported usage. No separate content calls were needed. Costs use the app's
[cloud](../entry/src/main/ets/vera/harness/model/Pricing.ets) and
[selector](../entry/src/main/ets/vera/SelectorMetrics.ets) estimates.

B's table tennis app took 20.61 seconds and five writer calls, four of them repairs.
Together, table tennis, chess and task switching accounted for 321,457 of B's 520,023 tokens.
This sample deliberately emphasizes interactions. A single run per prompt cannot establish
a stable ranking or a change in provider speed.

## What worked after opening

These targeted checks used the actual controls in the host VM. No phone was used.

* **Chess clock.** A and B started and switched twice, with only the selected side ticking.
  B also paused and resumed. D started, but switching restored both sides to 5:00.
* **Scoring and time tracking.** Both sides scored in all three table tennis apps. These
  checks cover individual points. They do not establish deuce or match rules. All three
  polls stopped accepting votes when closed and reset. Task timers switched, paused and
  reset after starting them through their available controls.
* **Navigation.** A and B returned invalid screen references or missing need IDs for the
  budget app. The one-call rule prevented replanning. D displayed a single budget screen.
* **Computed records.** All three arms retained two job charges and the grand total after
  reload, found the 15-minute appointment overlap, and saved an edited task's completion.
* **Timers.** In B and D the tea selector originally displayed a fixed 4:00 despite a
  running ticker. The composer now shows the countdown above the controls and keeps the
  selected duration in the summary. All 21 calculator, timer and log checks passed on
  replay. The [regression test](../tools/vera-harness/clock-controls-check.js) changes the
  tea, starts the timer, checks the visible time, stops it and resets it.
* **Reminders.** All three apps opened. The host cannot verify scheduled delivery. B and D
  reported incomplete work. None received credit for delivering a notification.

## Scope and reproducibility

Only the needs system prompt varied. All arms used the same rebased application, streamed
DeepSeek Flash with temperature zero, thinking disabled and a 3,000-token planner limit,
and TypeSafe Jev. A used the upstream `NEEDS_PROMPT`, B used the packaged
[compact prompt](../entry/src/main/resources/rawfile/record-bench-needs-only.txt) without
the file's final newline, and D used the [experimental patch](planner-d.patch). The D
layout arm of the [record benchmark](record-benchmark.md) is a different experiment.

One worker rotated the three arms. Each attempt allowed one plan and up to eight selector
and eight downstream model calls. The batch limits were 48, 272 and 136 respectively.
The host disabled the separate surface classifier, device API search and external lookups.
There were no redraws. The same 16 requests were fixed before dispatch.

| Source | Requests |
|---|---|
| [Coverage](prompts/coverage-gold.json) | `pt-05-descriptive`, `ts-06-descriptive` |
| [Composition](../tools/vera-harness/compose-fresh.tsv) | `compose-unit-2`, `compose-cooking-6`, `compose-near-2`, `compose-beyond-4` |
| [Needs](prompts/needs-plan-25.md) | `needs-14`, `needs-21`, `needs-22` |
| Prior interactions | `chess`, `table-tennis`, `shifts`, `poll`, `timer`, `log`, `split` |

Before the timer correction, all 174 archived request bodies from the first December 29
replicate matched exactly. The rebased code reproduced all 48 outcomes and the source and
bytecode of all 45 opens. A second offline pass reproduced the 166 fresh requests, 48
outcomes and 46 generated apps. Replaying both sets with the final correction preserved
every request and outcome. Only the B and D selectable tea timers changed in each set.
The table reports live measurements taken before that display correction.

The independent [writer suite](../tools/codewriter-benchmarks/README.md) required a fresh
capture because its planner instructions, selector criteria and operation controls changed.
All 30 original case IDs and prompts were retained. No paid writer inference was used for
that capture. To check the refreshed decisions offline with the host TypeScript loader,
run the following from the repository root.

```sh
node tools/codewriter-benchmarks/check-suite.js --suite tools/codewriter-benchmarks/suite/manifest.json
node tools/vera-harness/clock-controls-check.js
node tools/vera-harness/deepseek-observations-check.js
node tools/vera-harness/run-breakdown-check.js
```
