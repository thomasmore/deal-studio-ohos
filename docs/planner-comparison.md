# Vera planner comparison · 29 December 2026

The [December 30 rebase check](planner-rebase.md) covers the updated model gateway, a 16-request
live comparison and a fix for selectable countdowns.

**D is the efficiency winner. Keep B as the default until D passes the interaction and navigation checks.**
Compared with B, D used 16.2% fewer reported tokens and 11.6% fewer writer calls. Most of the saving
came from repairs. Median time to an app and the number of writerless apps were close. D had ten
rejected first plans, including all three attempts at daily medicine reminders. Its chess clock still
failed to start correctly once. The [earlier phone trial](planner-evaluation.md) also exposed a clock
problem. This comparison ran on the host and left the app and phone unchanged.

## Primary comparison

Each planner saw the same 130 repository requests three times. Time to app runs from `buildScreen`
entry through initialization and decoding of the final app's first nonempty view. It excludes recorded
answer waits and includes the work of deciding whether to ask, planning, selection, writing, repairs and
compilation. The host accepted the offered default immediately. Phone rendering and user think time are
outside the measurement. Time to app uses successful runs. Counts and usage per attempt include failures.

| Repository results | A · upstream | B · local default | D · D123 |
|---|---:|---:|---:|
| Opened / attempted | 376 / 390 | 378 / 390 | 376 / 390 |
| Median time to app | 3.33 s | 2.14 s | 2.10 s |
| Mean time to app | 5.71 s | 5.16 s | 4.38 s |
| 90th percentile | 13.20 s | 11.26 s | 11.42 s |
| 95th percentile | 18.34 s | 18.44 s | 14.77 s |
| Open within 5 seconds | 247 (63.3%) | 262 (67.2%) | 276 (70.8%) |
| Open within 10 seconds | 324 | 330 | 331 |
| First, potentially incomplete preview, median | 0.66 s | 0.52 s | 0.52 s |
| Mean time to any outcome, including failure | 5.77 s | 6.83 s | 5.24 s |
| Writerless apps / attempts | 188 (48.2%) | 213 (54.6%) | 211 (54.1%) |
| Writerless share of opened apps | 50.0% | 56.3% | 56.1% |
| Writerless without reported omissions or flags | 184 | 204 | 195 |
| Writer calls including repairs | 401 | 371 | 328 |
| Initial calls / repair calls | 190 / 211 | 168 / 203 | 166 / 162 |
| Attempts needing repairs | 103 | 97 | 76 |
| Writer calls per attempt | 1.03 | 0.95 | 0.84 |
| Selector calls | 766 | 822 | 736 |
| Questions proposed / shown | 16 / 10 | 92 / 25 | 55 / 14 |
| Opened with a partial result, missed need or notice | 66 | 61 | 43 |
| Opened with a recorded drop | 35 | 27 | 37 |
| Opened with neither flag nor drop | 289 | 294 | 306 |
| Distinct prompts opening all three times | 120 / 130 | 122 / 130 | 120 / 130 |
| Distinct prompts opening writerless all three times | 53 | 63 | 64 |

A writerless app opened with zero code-writer requests. Following Vera's [run breakdown](../entry/src/main/ets/vera/RunBreakdown.ets),
repairs include compact edits, rewrites and whole-program repairs. Display text generation is separate.
One D writerless app needed that extra call. Requiring no DeepSeek calls after planning yields **188,
213 and 210**. Failed attempts never count as writerless. A drop can be an unused input or value, and
can coincide with a flag. Even unflagged apps can miss behavior.

## How much faster?

The same prompt and repeat opened under all three planners 360 times. This comparison controls for
which attempts succeeded. D beat B on 209 of those 360 and the median paired saving was 70 ms.
The median of paired differences measures the typical change for the same request. The difference
of medians compares the middle times in two separately sorted lists.
The intervals below use 10,000 paired bootstrap resamples within suites. The 90 prompt families keep
all repeats and all wordings of a coverage intent together. They describe this test set.

| Matched openings | A | B | D |
|---|---:|---:|---:|
| Median | 3.13 s | 2.09 s | 2.10 s |
| Mean | 5.38 s | 4.82 s | 4.29 s |
| Mean planner request | 1.83 s | 1.71 s | 1.45 s |
| Mean wall time remaining after subtracting that request | 3.55 s | 3.11 s | 2.84 s |
| Writer calls | 356 | 323 | 300 |
| Writerless apps | 186 | 207 | 202 |

| Difference | D minus B | 95% interval |
|---|---:|---:|
| Mean time on matched openings | −0.53 s | −1.16 to +0.07 s |
| Difference of matched medians | +0.01 s | −0.45 to +0.48 s |
| Median of paired time differences | −0.07 s | −0.13 to −0.02 s |
| Reported tokens per attempt | −5,574 | −9,048 to −2,403 |
| Writer calls per attempt | −0.110 | −0.210 to −0.015 |
| Writerless rate | −0.5 pp | −5.4 to +4.4 pp |
| Opening rate | −0.5 pp | −2.8 to +1.5 pp |

B and D both cut the matched median by about a second relative to A. **There is no clear overall
latency advantage between B and D.** D's strongest time savings were in the 165 matched coverage
openings, averaging 5.93 s versus B's 7.15 s. B led on the 129 composition openings, 2.01 s versus
2.27 s. D led on the 66 matched openings in the needs suite, 4.14 s versus 4.48 s. Restricting
the comparison to the 239 cases where every arm opened without a flag or drop gave means of 3.17 s,
2.65 s and 2.79 s. These subsets select for different kinds of work.

The [DeepSeek incident](https://status.deepseek.com/incidents/7450284270117) ran from 11:54 to 12:35 UTC.
We paused for provider errors and never resubmitted an attempt. Some failures preceded the incident.
Dropping the entire comparison if any arm overlapped it left 351 matched openings at 5.26 s, 4.67 s
and 4.21 s. D minus B was −0.46 s (95% interval −1.08 to +0.11 s). Starting the exclusion at the
first cluster of HTTP 500 responses at 11:49 reduced the gap to 0.28 s. Pauses between attempts do
not enter individual timings. The full sample includes three timeouts of about 315 seconds.

## Token use and cost

| Reported usage over 390 attempts | A | B | D |
|---|---:|---:|---:|
| Planner input + output | 1,485,181 | 573,064 | 616,341 |
| Selector input + output | 2,933,002 | 3,289,925 | 2,271,355 |
| Writer input + output | 10,252,151 | 9,544,498 | 8,344,401 |
| Display text input + output | 1,964 | 0 | 1,615 |
| All input | 13,561,331 | 12,226,726 | 10,377,764 |
| Of which cached DeepSeek input | 10,607,855 | 9,074,106 | 8,041,214 |
| All output | 1,110,967 | 1,180,761 | 855,948 |
| **Total** | **14,672,298** | **13,407,487** | **11,233,712** |
| Per attempt | 37,621 | 34,378 | 28,804 |
| Calls missing usage | 5 | 3 | 1 |
| Estimated USD for measured usage | $0.5018 | $0.4680 | $0.4029 |

D used 43,277 more planner tokens than B. It saved 1,018,570 selector tokens and 1,200,097 writer
tokens. Of the 43 fewer writer calls, **41 were repairs**. Among the 360 matched successes the
writer-call gap narrowed to 23. Failing early can also save calls. The plans asked TypeSafe to assess
whether to interrupt the user 16, 92 and 50 times. Five D proposals never reached that step.
Changing only the planner can therefore change the cost of the rest of the pipeline.

Token totals measure workload across two services. Prices differ by service, stage and cache status.
Estimates use [the app's rates](../entry/src/main/ets/vera/SelectorMetrics.ets) at dispatch and exclude
unknown usage. On the 381 comparisons with usage known for all arms, D still saved 5,584 tokens per
attempt against B. No invoice or future price is implied.

## What actually worked

Every one of the 1,254 opened apps recompiled to identical bytecode and restored the same initial view.
All 3,639 isolated edits or taps completed without a runtime error. Those tests check execution.
For behavior we tried worked examples, changed inputs, timer transitions, saved log entries and
direct interactions. These checks were selected during the run, with original results retained when
an alternate field or control mapping was used. They cover selected behaviors only.

| Host checks passed, including failures in denominators | A | B | D |
|---|---:|---:|---:|
| 55 repository prompts × 3 | 159 / 165 | 157 / 165 | 160 / 165 |
| Of those, 35 worked composition prompts × 3 | 102 / 105 | 101 / 105 | 104 / 105 |
| 14 previous regression prompts × 3 | 34 / 42 | 32 / 42 | 34 / 42 |
| Chess clock starts and switches twice | 3 / 3 | 1 / 3 | 2 / 3 |
| Chess clock also passes pause, resume and reset | 0 / 3 | 1 / 3 | 0 / 3 |
| Table tennis scores on both sides immediately | 2 / 3 | 2 / 3 | 3 / 3 |
| Table tennis also advances games, locks and resets | 1 / 3 | 1 / 3 | 3 / 3 |

- In D's second chess clock, the first touch left both clocks at 5:00. Pressing Reset first made
  the two handoffs work. The original failure stands. D's third tennis app used different internal
  score names. Both scores already changed on screen. Mapping those four names let the same full
  test verify deuce, win by two, match lockout and reset.
- All nine daily water trackers saved entries but carried yesterday's total into a simulated new day.
  Two D mortgage apps, one in each cohort, dropped the amount and term and displayed only an interest
  rate. The tests could not enter a principal. Both openings counted as writerless.
- An exploratory single-reviewer check of the first 20 descriptive coverage plans per arm found
  all requested operations in 10 A, 13 B and 13 D replies. After plan validation the counts were
  10, 13 and 12. The reviewer saw some earlier failures before inspecting the masked plans.

First-plan rejections were **4 / 4 / 10**. All ten D failures triggered the
[navigation check](../entry/src/main/ets/vera/NeedsPlan.ets). Some described an in-app destination
without screens or transitions. Another described the phone calendar's external editor. D failed
`needs-14` on all three attempts. A and B opened it every time. A further 5 / 5 / 3 attempts lacked live
data, and 5 / 3 / 1 encountered provider errors. A second planner call was disallowed to compare first
replies. [The app normally allows up to three attempts](../entry/src/main/ets/vera/NeedsChoose.ets).

**Next step** — distinguish external actions from internal navigation, require valid metadata for
internal destinations, and verify a chess clock's first touch and both switches from a fresh start.
Retain the D efficiency measures as a baseline for that evaluation. This benchmark alone cannot
establish that a new default would improve the phone experience.

## Design and verification

A is the 14,441-character upstream `NEEDS_PROMPT` at `25be06c8`. The file was unchanged at
`e3c193dc`. B is the local cloud [5,037-character prompt](../entry/src/main/resources/rawfile/record-bench-needs-only.txt).
[D123](planner-d.patch) has 5,793 characters and changes interaction ownership, control priority and
when to ask questions. Only the planner system text varied. All arms used a frozen copy of local
`26637ac4` including working-tree edits, streamed DeepSeek Flash and TypeSafe Jev. The planner used
temperature zero, thinking off and a 3,000-token ceiling. Four workers rotated which arm ran first.
Each arm took each position once per prompt. The caps were one planner, eight selector and eight
post-planner DeepSeek calls per attempt.

The primary set comprises [60 held-out coverage prompts](prompts/coverage-gold.json) for 20 intents,
[45 composition test rows](../tools/vera-harness/compose-fresh.tsv) and [25 needs prompts](prompts/needs-plan-25.md).
The older refusal labels are historical context. Nine coverage requests exercise unsupported operations.
Thirteen requests overlap the writer benchmark. The separate surface classifier, device API discovery
and live lookups were disabled. Excluding the ten classifier matches gave matched means of 5.07 s,
4.51 s and 4.18 s. Device integrations were never executed.

| Additional cohorts | A | B | D |
|---|---:|---:|---:|
| Prior 14, opened / 42 | 41 | 41 | 42 |
| Prior 14, median / mean | 5.48 / 8.07 s | 5.51 / 11.09 s | 4.70 / 7.76 s |
| Prior 14, writerless / writer calls | 12 / 68 | 17 / 62 | 17 / 44 |
| Prior 14, reported tokens | 2,424,005 | 2,056,656 | 1,492,024 |
| All 144, opened / 432 | 417 | 419 | 418 |
| All 144, median / mean | 3.54 / 5.94 s | 2.27 / 5.74 s | 2.39 / 4.72 s |
| All 144, writerless / writer calls | 200 / 469 | 230 / 433 | 228 / 372 |
| All 144, reported tokens | 17,096,303 | 15,464,143 | 12,725,736 |

The 1,296 attempts produced 5,208 provider calls. The providers reported 45,286,182 tokens, with
usage unknown for 11 calls. The app's estimated cost for measured usage was $1.59.
All 1,296 offline replays matched the recorded
request hashes and outcomes, including the source and bytecode for each served app. The local evidence
directory contains the interactive report, per-attempt and per-call CSVs, saved prompts, replay source,
masking key and checksums. Keep the archive private. With the archive available, run its
`verify-offline.sh` to repeat the offline verification.
