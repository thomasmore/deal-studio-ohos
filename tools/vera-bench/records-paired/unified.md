# Single pass layout selection

On the 40 fixed plans, D used 74 selector requests instead of C's 129. All 13 programs that opened without a code
writer in C still did in D. The club directory also opened without one. This is not a measurement of phone latency.

| Before the first code request | B | C | D |
|---|---:|---:|---:|
| Plans | 40 | 40 | 40 |
| Programs opened without a code writer | 11 | 13 | 14 |
| Plans that needed a code writer | 29 | 27 | 26 |
| Selector requests | 131 | 129 | 74 |
| Selector input tokens | 250,114 | 268,354 | 197,832 |
| Selector output tokens | 46,930 | 50,216 | 43,895 |

B and C keep the prior selection protocol. Only C includes the first record layouts. D uses the regular generation
route. All three use the same archived compact plan per prompt. Selection uses cloud TypeSafe Jev responses only.
The replay looks up the exact request bytes in the archived runs and local journals. New queries are recorded
before submission. The host uses default section content, not a second model for labels or facts.
The replay stops on the first code request. It cannot count retries, estimate price or measure time to completion.

D made 40 composition requests, 12 clarification checks and 22 assembled program checks. It made no separate
list or clock selection, residual catalogue search or slot request. A negative or missing verification result
leaves the requirement with the writer. Requirements outside the plan can still be missed.

## What the UI tests covered

`verify-replay.js` compiles the returned source and dispatches the generated controls in the host VM.

* A repair log kept the date, appliance, cost and notes. Selecting the older of two repairs opened its details.
* Workouts kept their dates. Adding 20 and 10 minutes of running and 15 of cycling gave 45 minutes total.
  Changing the last run to 5 minutes of cycling updated the two chart values to 20 each.
* A four person split withheld transfers with three names. Including the fourth person with zero paid produced
  three transfers of 10 to the person who paid 40.
* A directory filtered names. A wishlist also searched notes. Both match counts changed as the query changed.
* The checks also exercised thought editing and undo, stock adjustments, per row conversion and ordered appointments.

The first D trial lost the interval and date programs. Both opened again after the host checked the working
renderers instead of requiring a second prediction about whether the proposed renderer would work.
An intermediate directory compiled with a placeholder count and no search control. The final check exercises the
search field, returned rows and count, not just compilation. Independent review also found incorrect undo after
reordering and an excessive number of VM steps on large groups. Regression tests cover both fixes.

## Structural edit checks

After removing the B and C routes, offline replay produced the same 14 writer free programs, byte for byte.
The remaining 26 plans reached the writer. Of the 14, ten stored an editable list plan. The other four did not.

Add `--check-edits` to the replay command below to try each offered choice on an independent copy of the original
program with its initial state. The first run opened 174 of 180 variants. Adding search to the equal settlement
view caused six compiler failures because both loops declared `recAt`. After separating those names, all 180
compiled, ran and reopened. These are synthetic votes, not measurements of Jev accuracy, cost or phone speed.

`layout-edit-check.js` exercises five edits in sequence on populated rows and a custom section. The state and
persistence checks cover old rows, drafts, undo, incompatible changes, saving, reopening and source fallback.

## Limits and compatibility

* Only a user record's existing fields can be grouped, searched, adjusted or ranked. A calculated row supports
  one operation on two numbers. Multiple dependent row operations still need a writer.
* Grouped summaries and settlement accept up to 500 records. Larger restored lists remain accessible for editing,
  paging, removal and undo. The summary is unavailable until the list is within the limit. No rows are truncated.
* The settlement view handles equal shares rounded in cents, not arbitrary weighted shares. The user must enter
  each participant by name, including people who paid zero.
* The host retains 19 specialized renderers. It does not convert saved projects. Programs with retired kinds
  still run from their saved bytecode. Refinement uses source when it cannot reconstruct a saved composition.
  Not every old block has a direct equivalent. In particular, specialized schedules, reading thresholds and reward
  ledgers that do not fit the generic capabilities are writer work. Personal records cannot be filled with examples.
* A full phone run needs the App creation home and a fresh output directory. See `docs/record-benchmark.md`.

## Reproduction

Use `VERA_TYPESCRIPT_PATH` and private directories outside the checkout. The archive is the original compact B run.
Current builds support only D. To repeat the historical comparison use revision `d3b2b9f` with `--arms BCD`.
The seed journal contains later exact requests and replies. The cache holds additional unified selection requests.
A new output directory is required. With missing replies the command stops offline. Only `--execute --limit N`
permits up to N fresh TypeSafe requests with `TYPESAFE_API_KEY`. An uncertain submission is never repeated.

```sh
base=$HOME/vera-benchmarks
work=$base/unified-3Dir3W
runner=tools/vera-bench/records-paired
out=$(mktemp -d "$work/replay-XXXXXX")
node "$runner/replay.js" --archive "$base/needs-only-KBYCPJ" \
  --seed "$base/records-priorities-yEJdXI/journal" --cache "$work/cache" --out "$out" --arms D
node "$runner/verify-replay.js" "$out"
```

The reported comparison is in `~/vera-benchmarks/unified-3Dir3W/checked`. The earlier trials and failures remain
in the same private directory. For tests without these private inputs, run `unified-route-check.js`,
`record-capabilities-check.js` and `functional-layouts-check.js` under `tools/vera-harness/`.
