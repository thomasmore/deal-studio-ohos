# Which record layouts prevent a writer request?

On 40 fixed development plans, the revised layouts avoided the first writer request for two applications.
Two more gained editing without needing a writer. This experiment measured routing, not end to end latency.

## Method

Use the 40 prompts in `cases.json` and one archived compact NeedsPlan reply per prompt, unchanged in both arms.
Run the current agent on the host. Replay cloud TypeSafe replies only for matching request bytes. Journal new
selector requests by SHA256 before submission. Stop at the first code request instead of buying a writer reply.
Compile and open applications that did not request code in the host Vera VM. No phone or local Jev was used.
The comparison includes all previous writer free cases. It is not a holdout or a new sample of planner outputs.

B and C both support the new quantities and field capacity. C puts the additional choices in the existing
composition request. B does not. This changes the context of other choices in that request too.
A separate verifier checks the assembled program for prose claims. Missing evidence leaves the writer available.

| Before the first code request | B | C |
|---|---:|---:|
| Plans | 40 | 40 |
| Built and opened without a writer | 11 | 13 |
| Reached a writer | 29 | 27 |
| Selector calls | 131 | 129 |
| Selector input tokens | 250,114 | 268,268 |
| Selector output tokens | 46,930 | 50,216 |
| Sum of recorded selector times | 27.812 s | 28.560 s |

The selector times combine old and new calls. They are not paired wall times or billing totals. The 40 pairs
used 40 distinct new selector submissions including the preliminary nine pairs, not 260 fresh submissions.
Jev returned a layout other than `none` on 17 of 26 offers. That is not a count of successful bindings.
The run stops before writing, so it cannot tell whether the other 27 requests became easier to implement.

## Observed behavior

Nine of the original eleven applications had identical source. The other two gained editing. All four changed
writer free outputs below were exercised through their generated handlers in the host VM.

| Request | B | C |
|---|---|---|
| `tp-03` travel | Writer | 10 EUR at 1.2 and 500 JPY at 0.01 gave 17 USD. Editing 10 to 20 gave 29 after reload. |
| `ts-03` appointments | Writer | 15:00, 08:30, 12:00 sorted correctly. Editing 15:00 to 08:00 moved it first. |
| `pt-03` thoughts | No edit | Edited Blue to Red and reloaded. |
| `si-02` pantry | No edit | Edited Rice from 3 to 7 and reloaded. This does not prove stock adjustments. |

The original two archived writer paths for travel and appointments took 8.446 s in three calls. Those are
historical costs, not measured savings. A layout can also add misleading figures. Tests now reject a row
formula replaced by a scalar total and suppress a second display of the same product total.

## Separate test of the revised planner

Three new DeepSeek Flash requests used the original user messages with the revised system instructions.
They took 1.499, 1.405 and 2.181 seconds respectively. There were eight additional fresh TypeSafe submissions.
Both arms received each same new plan. No writer was purchased. These three probes are not in the table above.

* `el-03`: The planner used both new quantities. The first compilation exposed a generated conditional
  expression Vera cannot parse. After fixing the emitter, replay of the same replies opened without a writer
  in both arms. Scores and weights (80,25), (96,75), (50,20) produced 80%, 92%, 85% and warnings Yes, No, Yes.
  The generated screen still showed a labeled weighted points intermediate.
* `tp-03`: The planner gave a correct row product but `entries.total * 0` for the total. Both arms still
  requested a writer. The fixed plan success therefore does not demonstrate reliable fresh travel generation.
* `ts-04`: All six fields survived. Chained calculations over dates, times, breaks and rates still needed
  writing. Six fields solve storage, not general calculation across a sequence of row formulas.

## Repair replay

The archived itinerary and purchase tracker reached thinking rewrites after an unchanged edit or a repeated
patch separator. Replaying those prefixes now requests a bounded ordinary rewrite with the earlier diagnostic
and outstanding needs. The two old thinking turns took 40.209 s. No replacement was purchased, so the cost
and success of the new route are unknown. The final thinking fallback remains available within the attempt cap.

## Checks

With `VERA_TYPESCRIPT_PATH` set, run from the repository root:

```sh
node tools/vera-harness/record-pipeline-check.js
node tools/vera-harness/record-layout-check.js
node tools/vera-harness/agent-check.js
```

These regression checks use simulated votes, not the live selector. The private experiment directory is
`~/vera-benchmarks/records-priorities-yEJdXI/`. `all.js`, `new.js` and `verify.js` replay the two comparisons
and behavioral probes with no `--execute` flag. They depend on the original `~/vera-benchmarks/needs-only-KBYCPJ/`
archive and local journals. They do not measure writer latency or native rendering.
