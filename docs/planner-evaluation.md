# Vera planner D evaluation

The December 23 handoff led to a host comparison and an approved phone trial on
December 28, 2026. The final offline replay was on December 29.

**Keep B in production.** D improved the controls in both repeated host examples. On the phone its
scoreboard worked immediately, but the chess clock opened with a separate countdown above the player
clocks. Start ran only that countdown. A user who pressed the most prominent button would still get
the wrong behavior.

The phone was left on the signed D trial with the new unsaved scoreboard open at 0–0. The working
tree and final unsigned build use B. [The experimental patch](planner-d.patch) reproduces D in a
separate copy. It has no effect on a normal build.

## What changed in the app

* `VeraCompose` preserves an input named by its exact identifier in a custom need, even when its
  label overlaps an entry field. The recorded scoreboard plan and decisions formerly kept 3 of 5
  inputs. They now keep all 5, including `gamesToWin` and `pointsToWin`. This makes them available to
  the writer. It cannot force the writer to use them.
* New screen plans can put a directly operated section ahead of setup or an optional form. A live
  interaction can precede a calculated result. Notices retain priority. Component numbers, widget
  panes and older plans without the priority flag keep their existing behavior. Saved literal
  sections preserve their placement across serialization.
* For a custom section beside a built-in clock, the verifier now runs a bounded simulation on
  disposable state. It follows the rendered Start button, active ticker and enabled controls with
  their actual arguments. The selector and existing repair loop receive observations. A control
  disabled at the default time may legitimately need more time or input.
* The earlier device clock had both switches disabled after Start. The C replay allowed a first tap,
  then disabled the opposite control and ignored the other tap. Both faults are visible to the
  verifier even though the programs compile.

The phone trial and both confirmation arms used the same first version of these changes.
**After the trial**, the verifier gained two sample touches on a visible surface and a 16 ms frame
check. The composer can also move a self-timed surface ahead of a countdown when it reads the duration
and uses its own frame and pointer handlers. A dependency on the built-in clock's state or handlers
keeps Start first. Replaying the phone clock moved the faces first and left all handler code intact.
The scoreboard source was byte-identical. All 14 clock and 15 scoreboard behavior checkpoints matched
before and after the edit. The separate countdown still exists. These last changes were tested offline
and in an unsigned build only.

## First replies

The protocol, prompts, schedule, scoring rules, budgets and replay choices were frozen before the
calls. Five first replies per English request used streamed `deepseek-flash`, temperature 0, thinking
off and a 3,000-token limit. Arms were interleaved. All 270 replies parsed and produced sketches
without planning repairs or retries. One D2 mortgage reply omitted the type of three figures.

One reviewer scored shuffled IDs with the arm labels hidden, then sealed the scores before matching
them to variants. Repeated replies count, and wording can reveal the instructions. This is a small
descriptive test with no independent second reviewer. One owner means that one need covers controls,
changing state and results. Prominence requires explicit large, directly tappable displays for both
sides. Questions here were proposed in JSON.

The development set reused the eight earlier requests. Each row has 40 replies, including 25
interactive plans, 10 clock or tennis plans and 15 ordinary controls.

| Change from B | Distinct | Core | One owner | Prominent pair | Unrequested log | Questions | Median plan |
|---|---:|---:|---:|---:|---:|---:|---:|
| B, compact | 34 | 25 | 6 | 0 | 6 | 15 | 2.593 s |
| D1, visual priority and direct touch | 35 | 24 | 6 | 10 | 3 | 6 | 2.950 s |
| D2, require a whole interaction per owner | 34 | 25 | 17 | 1 | 1 | 15 | 2.563 s |
| D3, default before asking | 34 | 25 | 2 | 0 | 4 | 13 | 2.561 s |

Each change improved its designated metric within the allowed loss of one core plan, one control
or one malformed reply. All arms covered 10/15 controls. D1 alone also produced nine live-data
needs for tennis or buzzer requests. D3's gain was small and ownership declined. The preselected
rule combined all three edits as D123, called D below.

Confirmation used the two regressions and three earlier controls plus six requests withheld from
selection. Each arm had 55 replies. The new interactions covered task switching, occupancy and voting.
The new controls covered a countdown, bill splitting and a book log.

| Measure | B | D |
|---|---:|---:|
| Distinct replies | 43/55 | 45/55 |
| Core interaction | 24/25 | 25/25 |
| One owner | 2/25 | 20/25 |
| One owner on new interactions | 1/15 | 13/15 |
| Prominent pair | 1/10 | 10/10 |
| Unrequested manual log | 10/25 | 0/25 |
| Chess plans with a stock countdown | 4/5 | 0/5 |
| Questions proposed | 17/55 | 2/55 |
| Control plans covering the request | 25/30 | 25/30 |
| Correct monthly payment example, to cents | 4/5 | 3/5 |
| Mean input / output tokens | 1,162 / 351 | 1,309 / 261 |
| Median planning time | 2.098 s | 2.087 s |

## Running the plans on the host

Each selected reply entered the normal app route once with cloud TypeSafe Jev and the cloud writer,
no phone lookups and default answers. The limit per case was eight selector and four writer requests,
including repairs. Two cases reached the writer limit and stayed in the denominator. The cap only
describes the harness. All 32 served programs recompiled to the recorded bytecode.

Development used replicate 1 for both regressions on the original code. B's clock showed no times.
D1 switched when started from the second side and lacked pause. D2 switched and paused but opened
at zero before resetting to five minutes. D3 hit the cap. The four scoreboards supported scoring
after matching the actual controls. D1 and D3 had partial writer results.

Confirmation used replicate 1 for all 11 requests and replicate 3 for both regressions. Totals below
include failed and partial cases. Times pair the recorded planning latency with the subsequent
pipeline time. They exclude human waiting and offline verification.

| Measure | B | D |
|---|---:|---:|
| Served | 12/13 | 13/13 |
| Questions actually shown | 2 | 0 |
| Selector / writer calls | 36 / 15 | 22 / 7 |
| Median across all 13 cases | 4.111 s | 5.048 s |
| Mean across all 13 cases | 8.665 s | 5.104 s |
| Median of four clock and tennis cases | 16.453 s | 8.257 s |
| Median of six ordinary controls | 2.266 s | 2.071 s |

* Both B clocks switched through stock Start and separate controls. One opened at zero and reset
  inconsistently. The other had a partial writer result. Both D clocks showed large faces above
  settings, switched twice, locked on timeout and reset. In D replicate 1 a face tap paused and
  resumed, but the increment applied on pause. Replicate 3 applied the increment on handoff and
  had no pause.
* Both B scoreboards used separate point buttons. One included a manual log and the other required
  New Game. Both D scoreboards supported immediate scoring on large panels, deuce, win by two,
  automatic game advance, match lockout and reset. A field mapping resolved an automated check
  on D replicate 1. Original checks and follow-ups are kept separately.
* D passed all three new interactions. B passed voting, required Pause to start task timing and
  reached the writer cap for occupancy.
* Both arms passed five of six ordinary core checks. Daily water totals carried yesterday's entries
  across a simulated day change. Mortgage payments matched at two positive rates. The additional
  zero-rate test showed $0 instead of $1,000 per month on $120,000 over ten years in both arms.
  Categories, page totals, countdown behavior and bill splitting worked. D dropped an unused glass
  size and an unused standalone category input. Entry categories remained editable.

The host journal accounts for 270 planner, 89 selector and 42 writer calls, within the respective
270, 272 and 136 limits. The recorded usage was 1,692,033 input tokens, 1,266,078 cache hits and
253,119 output tokens. The host cost estimate was $0.23694 using the app rates. Billing can differ.

## Phone trial

The in-place system update used `./update-phone.sh`. The two isolated unsigned builds differed only
in the planner resource across 97 entries. All 97 D payloads matched the signed HAP. The installed
and signed hashes matched in full. At the final check the project index and settings hashes still
matched the pre-update values. These checks cover two files. No project was saved or overwritten.

Normal Generate used App mode, cloud DeepSeek Flash and cloud TypeSafe Jev. Each run was journaled
before the tap and matched by prompt, timestamp and isolated log offsets. The first scoreboard
request failed during DNS resolution. After the user restored connectivity and authorized a new
test, Vera showed USB network enabled. The new request started from a blank screen. For the next
approved update, follow the user's preference to re-enable USB network if needed and verify the
connection before generating. Protect the current unsaved preview first.

Times are milliseconds. Elapsed is the app's `elapsedMs`. Stages may overlap. Both successful runs
used the Hybrid compose route, reported a written section, and had no missed or dropped needs.
The phone showed no question. Both successful traces recorded zero answer wait.

| Run | Elapsed | Planner | Selector | Writer | Repair | Compile and first run |
|---|---:|---:|---:|---:|---:|---:|
| 1 · Chess clock | 19,215 | 3,228 | 1,455 | 11,525 | 1,961 | 60 |
| 2 · Scoreboard, DNS failure | 12,105 | 12,092 | — | — | — | — |
| 3 · Scoreboard, connected | 8,877 | 2,000 | 840 | 5,285 | — | 64 |

| Run | Selector HTTP / local | Writer calls including repair | Input / cached / output | Estimated USD |
|---|---:|---:|---:|---:|
| 1 | 2 / 0 | 2 | 62,339 / 51,584 / 2,664 | 0.002792 |
| 2 | 0 / 0 | 0 | Unknown | Unknown |
| 3 | 3 / 0 | 1 | 32,957 / 26,112 / 2,785 | 0.001965 |

All three run records flagged metrics as partial. The app supplied estimates for the two successful
runs. Each of these included two tool lookups. The on-device breakdown for run 3 also included
402 ms of planning work.

**Clock.** The stock Start button ran the top timer down to 4:52 while the player displays stayed
at 5:00. Both player faces were tappable without scrolling, below the countdown and minutes field.
Tapping a face started its own timer. Two switches, pause, resume and player reset worked. At one
minute with a five-second increment, Black timed out at 0:00, White won, the result locked and
Reset clocks restored both sides to 1:00.

**Scoreboard.** Both large panels came before settings. Both scored immediately. Undo worked.
At 10–10 the first extra point left the game open. The next point awarded the game and advanced
automatically. At 3–0 a further point left the winner locked. Undo restored 10–0 in the third game,
and scoring again restored the winner. Cancel kept the result and confirmed Reset cleared it.
There was no log action.

## Reproduce without paid calls

Local main was `26637ac4276323031c6343165b9bb7fe037dbae4` with pre-existing edits. The private
snapshot includes them. Run these commands from the repository root on the benchmark machine.
The first two checks use synthetic programs and also work without the private archive.

```bash
export VERA_TYPESCRIPT_PATH="$HOME/workspace/dexter/engine/node_modules/typescript/lib/typescript.js"
node tools/vera-harness/planner-interactions-check.js
node tools/vera-harness/clock-controls-check.js
git apply --check docs/planner-d.patch
```

With the private host archive available, run its `verify-offline.sh` for the recorded replay.
The phone evidence stays in a separate private archive. Do not publish either archive.
The host archive contains the frozen protocol, scores, case journals, sources, call ledger, automatic
and mapped checks and three source snapshots. See its README for details. Never rerun a paid directory.

| Artifact | SHA-256 |
|---|---|
| Production B | `7b45fc6154de19ed26112144819c40c6fddf9fc76975472a3d5f5818cb20f362` |
| Trial D123 | `f46774b452ded20553e9caaba8696737a8e5404b4e7e7972da8896e8a320262e` |
| Signed and installed trial | `2387879326a2ac77ea4a0c845308a150251ef94c400e3a50b2ff18a26be8533e` |
| Final unsigned B build | `55fec271ce68517c024e2169e999902798fbe5bc3016ef50cadcba7a8878a433` |

All 69 selected current harness checks passed. The two new files cover composition and control
transitions separately. The route fixture now answers the functional selector questions. The
metrics fixture distinguishes agent trace events from HTTP calls. Both revised fixtures also passed
on the untouched snapshot. The final unsigned build had zero diagnostics.

The separate historical writer parity test matched the timer prompt pair but stopped on an old
agent without the current functional selector interface. Comparing the captured and final sources
through both typed adapters matched all eight fixtures offline.

Before any rollout, repeat the native checks on a candidate that avoids a second independent clock.
Require the player controls first, two working handoffs, correct increment behavior, and immediate
panel scoring. Keep pause, date boundaries and zero-rate calculations as separate checks.
