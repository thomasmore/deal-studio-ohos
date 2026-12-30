# The agent: how a new screen is built

A new screen (the Generate screen, or a widget in the chat) is built by the **route** (`agent/VeraBuildRoute.ets`): the **agent**, then
the **whole screen as one hole**. A new screen is never written from scratch: what neither builds is reported as *not built*, with the
reason, on the Generate screen and in the chat alike. A change to an existing program goes to the model (refine), as before.

For a plan with several screens, the route now branches **before the flat Sketch and part selection**: one shared-module contribution implements the full app, with named views over one `AppState`. It does not run this screen pipeline once per screen. Single-screen requests keep the existing path. See [multi-view generation](multiscreen-agent.md) for the shared Generate/Chat path, validation and limitations.

## Current single screen route

Normal generation uses the same layout selection as arm D of the [record benchmark](record-benchmark.md).
For a new app with a cloud writer and the cloud TypeSafe selector, Generate uses compact planner
instructions (B). Widgets, local execution and the selector proxy keep the standard planner.
The [A/B/D comparison](planner-rebase.md) varies the instructions independently of the layout.
The planner still produces `NeedsPlan`.
`VeraCompose.buildComposeRequest` asks about compatible capabilities together with fields, formulas and effects.
`RecordLayout.ets` and `RecordSummary.ets` work on the original entries. `FunctionalLayouts.ets` adapts specialized
renderers for time, independent content and phone actions. `VeraAgent` checks prose claims and open requirements
together against the assembled program. It sends work it cannot verify to the writer.

Version `d3b2b9f` contains the historical B and C comparison routes. Current builds use one route.
Saved apps still run from source and bytecode. If their metadata names a retired kind, edits use source refinement.
The [fixed plan results](../tools/vera-bench/records-paired/unified.md) distinguish selection from working behavior.

## Reading the Metrics tab

The Metrics tab keeps the timing chart and detailed cards for the latest request. The build summary shows
what Vera reused, what it changed or wrote, and why it used another route when a reason is available.
Each request has its own result, elapsed time, cost estimate and model counts. Request history covers this
editing session, including failed, cancelled and replaced requests. Selecting an older request shows its
summary without undoing the app. Starting a new app clears the list.

The result describes the program Vera served. An assembled program uses existing parts. A hybrid program
also contains code the model wrote or repaired. A written program came from a whole program request.
A structural edit changes the saved layout. A section edit, source edit or rewrite uses the code writer.
An edit that leaves the previous preview on screen can still be a failed request.

In `vera/run-log.jsonl`, records with `metricsVersion: 2` include `breakdown.route`, `breakdown.groups`
and the reason for a fallback when known. `modelCalls` counts model requests, including selector requests.
`writerCalls` counts only requests for code, including repairs. In version 2, `elapsedMs` excludes
recorded time waiting for a planner answer. Older records can use different definitions for both fields.
Compare records within the same metrics version.

Unknown prices are not zero. Amounts are model API estimates, not invoices. Some stages overlap and some
work has no timer. Use elapsed time rather than adding the stage durations. Feature names come from the
saved layout, not a second model call or a test of the program's behavior.

## Games, toys, simulations, drawings: the surface route

A request that is something moving on its own or touched anywhere -- an arcade game, a tank battle, bouncing balls, a
drawing pad -- has no word in the plan of needs, and the parts would build it as a screen of buttons pretending to be one.
So the route asks first (`agent/AgentSurface.ets`, before the agent in `buildScreen`):

1. **Gate.** Only a request with a word that may mean such an app is asked about (`looksLikeSurface`, English and Chinese
   word lists); a to-do list never pays for the question.
2. **Brief.** One call to the plan model (`SURFACE_CLASSIFY_PROMPT`, no thinking, JSON): `surface` is `whole`, `part` or
   `none`. For `whole`, a short title and an original design -- goal, controls on a touch screen, objects, collisions,
   score, lives, levels, the look in hex colours. A named game is taken as its genre and mechanics, never its levels,
   names or artwork. For `part` (a roulette wheel beside the bets, dice above a score sheet, a signature pad on a form),
   a sentence of the scene, which goes to the agent with the request: see the next section. A `none`, or no answer,
   goes on to the agent as before.
3. **Write.** The model writes the whole program on one `ui.Surface` (`SURFACE_TOKENS`), shown the generation prompt with its
   catalogue cut to the surface's few components plus `std/gfx`, and its screen-composition advice replaced by
   `rawfile/vera-surface-skill.txt`: the shape of a frame-driven program, controls (drag, tap, a stick on the left half
   with fire on the right), collisions, limits, drawing and glow, and one complete example
   (`tools/vera-harness/examples/surface-catch.vera`, carried verbatim).
4. **Check.** Compiled, run once with every handler tapped (`VeraSmoke.ets`, which also draws every surface), then played
   (`VeraSurfacePlay.ets`): a tap in the middle, drags across it, 240 frames of 16 ms, every frame drawn. A trap, a blank
   surface or a scene that never changes is quoted back for a repair by edits (`repairProgram` with `checkSurfaceProgram`),
   at most twice; still failing, the program is written once more with thinking on.
5. **Served or not built.** A game that could not be written is reported as not built with the reason; the agent is not
   tried for it. `--ps veraSurface 0` sends every request to the agent, for comparison. Chat widgets never take this route.

Measured (deepseek-flash, 2026-10-30, one run each):

| prompt | where | served in | written | repair rounds | lines |
|---|---|---|---|---|---|
| neon arkanoid | host | 23 s | once | 1 (a `.length` without its call) | 531 |
| tank battle | host | 29 s | once | 1 (a missing local) | 650 |
| 帮我做一个小时候红白机风格的坦克大战 | host | 21 s | once | 0 | 512 |
| a drawing pad for kids with a few colours | host | 16 s | once | 1 | 237 |
| neon arkanoid | phone, Generate screen | 32.6 s | once | -- | -- |

"tic-tac-toe game" is not asked about and goes to the agent. On the phone the brick game plays in the preview at 50-56 fps
with 8-9 ms of program and painting per frame. The designs and the text on screen come back in English whatever the
request's language. Frames of the host runs are drawn with `tools/vera-harness/gfx-run.js`. Host check:
`tools/vera-harness/surface-route-check.js`.

### Solid things in 3D: the world route

When the request explicitly asks for 3D, the same classifier selects `engine: "world"` and a travel kind
(`none`, `self`, `steered`, `both`). The writer receives `rawfile/vera-world-skill.txt` and the generated
`std/scene` catalogue, builds one `ui.World`, and is checked by `VeraWorldPlay.ets` rather than the surface play.
`build(state)` describes the world only when state changes; the host handles physics, motion and effects, not a
program frame loop. `SCENE_FUNCTIONS` in `VeraScene.ets` is the API table; the pure texture, particle and model
modules supply their catalogues to the compiler, runtime checks and prompt.

- **Textures.** `scene.paint(thing, pattern, color2)` keeps the first colour and adds a second. The 11 material patterns
  are `wood`, `planks`, `brick`, `tiles`, `stone`, `grass`, `sand`, `metal`, `marble`, `checker`, `fabric`
  (`VeraTextures.ets`). They work on primitives, individual group parts, groups, tables and floors; painting a whole
  group replaces its parts' paint but keeps their first colours. Existing sphere-only patterns remain sphere-only.
  UVs repeat a tile per metre rather than stretching it across a face. The renderer generates 256×256 PNGs in
  `{filesDir}/vera/tex`, keyed by pattern, colours and seed. Disk cleanup targets 256 managed PNGs, skips active
  readers/writers, and leaves unmanaged files, directories and symlinks untouched; it is not a hard cap during active use.
- **Particles.** `scene.burst(id, trigger, x, y, z, kind, color)` supports `sparks`, `smoke`, `dust`, `debris`,
  `confetti` (`VeraParticles.ets`). Initial trigger 0 is silent; every change, including back to 0, emits once.
  Changing the position, kind or colour alone does not emit. These are host-animated visual effects, not bodies,
  and work without physics. Blasts already emit debris and smoke, shots striking bodies emit contact sparks,
  and hard watched knocks emit dust: do not duplicate them with explicit bursts. Each world keeps at most
  256 particles and 16 active bursts, evicting oldest bursts when either limit would be exceeded.
  Without a Canvas backdrop, material alpha is source colour alpha × lifetime fade. With an explicit sky
  (even without stars), stars, trails or stationary glow halos, all five kinds use the phase-2 shrinking-cube
  fallback: size × cube-root(clamp(effective alpha, 0, 1)), material alpha 1 for positive alpha, hidden at zero.
  RGB is unchanged; low-alpha colours make smaller opaque cubes, not translucent ones. Imported BLEND/unlit
  materials retain their no-shadow configuration. The next frame handles backdrop changes in either direction.
  This avoids the confirmed native-to-Canvas sRGB/premultiplication boundary fault until a platform fix; it is
  not a global alpha fix, and changing to TEXTURE does not fix that boundary.
- **Models.** `scene.model(id, name, x, y, z, size)` selects one of 36 static CC0 models from Kenney Racing Kit 2.0.
  Exact names and appearance descriptions come from `MODEL_CATALOG` in `VeraModels.ets`, generated alongside
  `tools/models/models.json`; the prompt lists that catalogue, not a second handwritten list. Prefer a matching
  model to rebuilding it from primitives. `size` is the largest side in metres, scaled uniformly; `y` is the support
  bottom, not the centre, and x/z the support midpoint. The host recentres the imported bounds and converts source
  forward +z to body forward +x: do not add a compensating 90-degree turn. Models keep their own materials and have
  no independently animated parts. Motion wrappers, `mark` and `rings` work; `paint`, `glow`, group-part use and
  `split` are rejected. Physics uses one convex hull of at most 64 points: visible openings, such as a garage's
  doorway or a gantry, are filled for collision. Use primitives for passable structures or things that must break.
  `turn` pivots about the converted centre without regrounding; path/wander retain that centre height and add their
  heading. `from` takes the converted centre offset in the parent's frame; orbit uses its centre body's height.

The model provenance is a **pinned public extracted-file mirror**, `Tiddybub/3d-assets` at
`11ff7082e566a6278553bf7623980cb93dd41e27`, not an acquired or hashed official ZIP. `models.json` records
source/output hashes and conversion metadata in `tools/models/models.json`; `LICENSE.txt` ships with the assets.
`tools/model-catalog.py --check` verifies local hashes, transformed bounds, convex-hull containment and budgets
(100 KB per GLB, 3 MB for the set). Reproduction from source additionally needs the pinned extracted inputs.

Two play diagnostics are deliberately narrower than a visual or physics proof:

- **P0020, texture readability:** projected bounding boxes at the initial camera/orbit pose and a 12×12 ground-ray
  sample estimate screen coverage. It reports only when painted area is at least 256 square points and half of the
  measured area, but less than a quarter of that paint is readable. Body readability needs a 24-point shorter side
  and a 4-point metre tile; ground tiles need 16 square points. It does not inspect rendered pixels, occlusion,
  contrast or every later camera view, and can miss a tiny painted decoration on a mostly unpainted scene.
- **P0021, model grounding:** with a floor or table, checks static models without from/shot/aim/orbit/path/wander
  against the rotated hull bottom and support contact patches (floor tolerance 0.02 m). Loose/moving models and
  worlds without floor/table are outside this check; contact is not a proof of stable balance or exact visible-mesh fit.

Host verification commands and fixtures are in `tools/vera-harness/README.md`. The exploratory phase-0 `worldSpike`
launch flag, routes, page, controller tail, packaged synthetic GLBs and obsolete mocked harness were retired on
2026-11-19. Historical measurements and pre-removal SHA-256 provenance remain in
`results/world-spike-phase0-2026-11-18.json`; the fixture generator is host-only and writes nothing by default.
The product renderer and phase 1–3 suites remain. Host checks do not establish all 36 models working on-device,
particle alpha blending or model shadows on-device, or native-memory behaviour; what the phone runs of 2026-11-18/19
did establish, and what they left open, is summarised in `docs/world-3d-verification.md`.

### A scene inside a screen

A screen of forms and lists with one drawn, moving or touched picture among them is the agent's, with the picture as a
block of its own:

1. **Plan.** The plan of needs has a type `scene` (`NeedsPlan.ets`): what is drawn, what moves or is touched, what sets
   it moving, what it decides or changes. What a scene decides -- the number it lands on, a balance it pays into, the
   results so far, the records a signature is kept with -- belongs to the scene, not to figures or entries; the inputs
   the person sets for it stay inputs. A drawing is kept as its strokes, never as an image. When the route's classifier
   said `part`, its sentence is added to the request the plan is drawn from (`sceneNote`).
2. **Route.** A scene is carried as an item of `other` marked with `SCENE_MARK` (`VeraCompose.ets`): Jev is not asked
   whether a part covers it or whether it was asked for, Align never offers it a section, and it goes straight to the
   written section with the needs it changes (`comp.custom`).
3. **Write.** The section writer (`AgentCustom.ets`) is shown `SCENE_GUIDE` (`agent/AgentScene.ets`) with a worked
   example in the section's own form, a prize wheel, and has `SCENE_TOKENS` to write in. The guide's rules come from a
   roulette table written by hand and from the generations below: controls are components beside the surface, never
   drawn; the bet is copied into the scene's own fields when it starts and settled from those; the pocket a ball rests
   in is worked out in the wheel's frame, and a ball on a wheel is drawn at the wheel's angle plus its offset.
4. **Check.** The section is played before it is served (`playSurface(compiled, true, true)`): fingers on the surface
   first, and when they move nothing, each button on the screen pressed in turn with two more seconds of frames.

The renderer side, from the hand-written roulette (`tools/vera-harness/examples/surface-roulette.vera`): a surface
whose page is covered stops its loop (the router page observer), one scrolled out of view runs its frame handler but is
not drawn, a surface stands on the page with no card of its own, and a path string is drawn under the screen's density,
since ArkUI reads one in pixels.

Measured on the phone (Generate screen, deepseek, 2026-10-30, one run each):

| request | ready in | what came out |
|---|---|---|
| virtual casino roulette: bids, current bank, etc are forms, but they are accompanied with an animation of the roulette and ball | 29-30 s | three runs as the guide grew. 1: the number paid was worked out from the ball's angle alone, so the ball rested on another pocket. 2: the ball and the wheel snapped to the same angle on landing, the ball over pocket 0. 3: ball, number and bank agree (a $10 red bet on 25 took the bank from 500 to 510); the bet was locked in when the ball was thrown in all three |
| dice roller for board games: choose how many dice, roll them with a tumbling animation, and keep a history of the totals | 28.5 s | the dice tumble and settle, the total matches the faces, a row is added to the history; the total follows the faces while they tumble |
| delivery receipt: recipient name, number of parcels, and a signature pad where the recipient signs with a finger, then save the receipt to a list | 20.7 / not built / 32.1 s | 1: a list part with a "Signature" text field beside the pad; 2: not built, the plan asked for the signature "captured as an image" and Jev read every try as not doing it; 3: name, parcels, the pad, Save receipt and the list of receipts, saved as a row |

Host check: `tools/vera-harness/scene-hole-check.js` (mocked model).

A scene is only for a request that asks for something drawn, animated, moving or touched in its own words. The
classifier says so, and when it was asked and said `none` the plan's scenes are built as ordinary needs
(`sceneAllowed`, `plainScenes`): before that, "coin flip to decide who goes first, with a count of heads and tails" came
back from the classifier as `part` and from the plan as a tumbling coin, and took 48 s. Ordinary requests on the phone
(2026-10-30, one run each):

| request | classifier | scene | served in |
|---|---|---|---|
| a sign-up form for a yoga class with name, email and a level choice | asked ("sign"), none | no | 6.3 s |
| spinning class schedule for the week with times and instructors | asked ("spinning"), none | no | 9.4 s |
| tip calculator: bill amount, tip percent and number of people | not asked | no | 2.8 s |
| water reminder every 2 hours with a log of glasses drunk today | not asked | no | 18.3 s |
| coin flip to decide who goes first, with a count of heads and tails | none (was part) | built as an ordinary need | 22.1 s (was 48.3 s) |
| a breathing exercise timer with an animated circle that grows and shrinks | part | yes, beside the countdown | 13.7-50.6 s |

A gate word costs one classifier call of about 1.6 s. The breathing circle reads the countdown's phase but its label said
"Done" while it ran.

### Changing a game or a scene

A change typed under a program that draws on a `ui.Surface` (the Generate screen's refine, `editSurface` in
`GeneratePage.ets`) does not go to the general refine, which rewrote the whole program from a prompt that knows neither
guide and served it after one run. `agent/AgentSurfaceEdit.ets` shows the model the program, what it was made for and the
change, with the game guide (a surface that fills the screen) or the scene guide (one among sections, told that the
section's `__PASSTHROUGH__` is written out and that a new setting the scene settles from is copied in when it starts); the
model answers with SEARCH/REPLACE edits (a whole program only when most of it changes). The result is played as a new one
is -- fingers, and for a scene each button pressed -- and repaired by edits against that, at most twice; then asked once
more with thinking on. A change that does not pass leaves the program on the screen as it was and says why.
The change is traced (`surface-edit`).

Measured (deepseek-flash, host, 2026-10-30, one run each):

| program | change | before (general refine, phone) | now |
|---|---|---|---|
| neon arkanoid, 470 lines | make the paddle wider and every tenth brick drops a power-up that splits the ball into three balls | 72 s, rewritten to 571 lines, not played | 29 s: 12 edits, one repair round after the play, 573 lines; played for 90 s on the host: wider paddle, the ball splits into up to four |
| examples/surface-roulette.vera, 377 lines | add a bet on a dozen that pays 2 to 1, and highlight the winning pocket | -- | 9-10 s, 10-12 edits, no repair; the new bet and the highlight work, but both runs settle the dozen wrongly: the first from the form while the ball runs, the second (with the rule about copying it in) from the previous spin's copy. Played, it passes; only a rule of the game itself catches that |

Host check: `tools/vera-harness/surface-edit-check.js` (mocked model).

## Terms

| term | what it is | where |
|---|---|---|
| **plan of needs** | what DeepSeek (no thinking) writes: a JSON object of inputs, constants and a list of *needs*, each of a type that says what the person sees -- `figure` (with its formula over neutral names, `entries.total`, `clock.remaining`; `shown: false` when it only feeds another), `countdown`, `stopwatch`, `entries`, `content` (written for the request), `action` (what the phone does, with its trigger) -- and at most two questions. It is told nothing of the parts or the catalogue. Content and action needs quote the request's own words; one whose quote is not in the request is not built | `NeedsPlan.ets` (`NEEDS_PROMPT`, `parseNeedsPlan`) |
| **sketch** | the plan as the composer reads it, which `sketchFrom` makes from the plan of needs: inputs, constants, values, a countdown or stopwatch, a list, events, *ready* needs (content a section does whole), other items. The composer's internal model; nobody writes it any more | `VeraCompose.ets` (`Sketch`, `parseSketch`) |
| **Jev's choices** | one Jev call over the sketch: a formula for each value, a widget for each input, an effect and a moment for each event, a catalogue section for each ready need, what is covered or left out | `buildComposeRequest`, `readComposition` |
| **block** | one piece of a program in the one format (`FragmentSpec`): state fields, handlers, a view, and tokens for content, ports and holes. The catalogue's **sections** (checklist, itinerary, timeline, charts, timer, reminders, ...) and the composer's **parts** (inputs, figures, clock, list, effects) are both blocks | `VeraTemplates.ets`, `compositionParts` |
| **ScreenPlan** | the one plan format both paths give: the screen's *state* (named values), its *slots* (each thing it does, with what it reads and writes, and whether it is a phone action) and the *components* that fill them. A slot is *open* until something fills it; a plan with an open slot is not served | `ScreenPlan.ets` |
| **effect** | one of six phone actions the composer wires itself: vibrate, beep, add to calendar, navigate, clear calendar, open calendar | `EFFECTS` in `VeraCompose.ets` |
| **hole** | what the model writes for slots nothing ready fills. A *catalogue hole* is one function body inside a section; a **section hole** is a whole section for the open slots; the **whole-screen hole** is the screen as one section | `VeraHoles.ets`, `agent/AgentHole.ets`, `agent/AgentCustom.ets` |
| ~~blocks~~ (removed) | Jev's pick of a layout and sections straight from the request, without a sketch; `VeraTemplatePipeline.ets` and the request rewrite it used (`VeraRequestExpand.ets`) are deleted, and so is the pick itself (`selectSections`, `readSectionPick` in `VeraSectionCompose.ets`) | |
| **notice** | a warning banner in place of what could not be built: "Not available on this phone" with the writer's own sentence, or "Part of this app could not be built" | `noticeBlock` in `agent/AgentHole.ets` |

## The algorithm

1. **Plan.** DeepSeek writes the plan of needs (`drawPlan` in `NeedsChoose.ets`). One that is missing or does not parse is asked
   for again with what was wrong, then once with thinking on. A content or action need whose quote is not in the request is
   dropped before anything is built (`dropUnasked`; the note says what was not built and why), and a request that names one
   length of time ("a 10 minute timer") starts the one input that holds a length on it (`startOnRequested`).
2. **Questions.** Jev keeps only the sketch's questions a default cannot stand in for; the person answers on a card,
   and an answer other than the default has the plan drawn again.
3. **Choices.** One more Jev call (asked twice if it does not answer) decides how each remaining item is built. What the plan leaves
   open is settled, not refused:
   - a countdown nothing sets the length of, or a figure the parts read that no formula works out, becomes an input
     the person sets, starting from the plan's own number, and the person is told;
   - an event no effect does as asked, the person's own records, a figure nothing works out, an item of "other",
     a ready need with no section: a slot for the written section;
   - an input nothing uses is left out, with a note.
   The composer keeps the planned field names and types. It offers compatible list operations together with
   the other choices. Specialized renderers still supply independent content, timers, live figures and actions.

4. **Fill.** The catalogue sections' content is written (from a web search when it must be real) and their holes
   filled, by the one fill both the agent and the blocks use (`SectionFill.ets`): a trend chart is always grounded in a
   search whatever the plan said (with the longer results), and with no search the sections are refused. A current figure
   of the real world is a `live` need of the plan: Jev says yes or no to each (`live.N`), and the yeses are one
   `live_figure` section whose call the host writes from a source it finds now; the plan's formulas read its figures
   through its ports (`docs/live-sources.md`).
   **Claims.** The agent checks claimed and outstanding prose needs together against the assembled screen.
   Missing or negative answers leave the work with the writer. It never uses a second catalogue search.
5. **Section hole.** One section is written for the open slots (`writeHole`, `writeSection`):
   - for every need the app's own lookups run first (in parallel; the plan's `phone` flag no longer decides whether to look) (`find_sdk_function`, then
     `find_intent_function`, both by embeddings; `lookupText` in `agent/AgentHost.ets` fits whole records of each), and the section may call only targets they returned -- every `sdk.call` target is
     checked before serving;
   - it is compiled and run once with every handler tapped; failures are quoted back for a repair, at most twice;
   - Jev reads it against each need; a need it reads as not done is asked for again;
   - after the quick tries, one more with thinking on;
   - still failing: the best try that works and does part of it is served with a notice for what it misses; none, a
     notice in its place; `<cannot>` (nothing on this phone does it) is reported as the writer says and not retried;
   - needs are decided one by one: the writer may decline a need with `<cannot need="...">` and write the section for the
     rest (the declined need gets its own notice, in the writer's words); a bare `<cannot>` for a hole of several needs
     is not taken for the answer to each -- every need is then written on its own with only the functions found for it.
6. **Check.** The assembled program is compiled, started, drawn and run with every handler tapped (`VeraSmoke.ets`); one
   that fails, or draws an empty screen, is repaired with SEARCH/REPLACE edits, at most twice (`settleProgram`). Every
   program served goes through it, whoever assembled it: the agent, the blocks, a written section or the whole screen.
   **Record.** A served screen that rebuilds exactly from its plan gets a record (`VeraComposition.ets`, `AgentResult.record`):
   the plan's components in order, the catalogue's blocks with their values and hole bodies, everything else (the composer's
   parts, a written section, a notice) as it is. Version 3 also stores the resolved plan for eligible record lists.
   No record is kept when a repair changed the generated program. A chat widget is not edited this way.

   **Changing a list.** For example, a person who has logged workouts can ask for total minutes by activity.
   `LayoutEditChoices.ets` offers sums for pairs of text and numeric fields. One cloud TypeSafe request asks which
   change to make and whether that choice covers the whole request. Neither question sees the saved rows. Both
   answers must agree and meet the confidence threshold. The host chooses the operands from the offered pair.
   It does not interpret the reply as code. A new field needs a quoted label. No choice deletes a data field.

   `LayoutEdit.ets` first checks that the saved parts still match the plan and the current source. It rebuilds the
   parts that share state, leaves written sections alone, saves and reloads the candidate record in memory, compiles
   the program and runs it. `LayoutState.ets` checks the existing rows, drafts and pending undo and runs the new
   view with the migrated data. If migration fails, the edit stops. Unsupported edits and old records without a
   plan go to ordinary source refinement instead. This replaces the old add, remove, replace and move selector.

   Generate loads saved data even when a retired kind prevents reconstruction. It checks the types of stored
   fields before accepting a source edit. Save captures the current preview and commits its state before
   publishing the new version. Replacing a request never installs the earlier program while the change is
   pending. If data has changed since that request, send a new change instead of replacing it.
7. **Whole screen**, when the agent did not build it: the sketch as one hole, with the same lookups and checks.
8. **Not built**, with what the agent said.

A request's holes share what they learned: a phone need one hole found nothing can do is reported by the next as it
said, and each lookup is made once. A refusal of several needs together is not remembered for any of them.

## What a screen says about itself

- A notice (something could not be built, or is not available on this phone) removes the screen's subtitle: the plan wrote it
  before anything was built, and a subtitle that promises what the notice denies contradicts it (`quietSubtitle`,
  `AgentHole.ets`).
- The plan may say how many digits a plain number is shown with (`decimals`, 0 to 6; list fields and values), because one digit
  rounds a measurement into nonsense; money, percent and counts keep their own.
- The section writer is told that a need worded as something to do inside the app that the app cannot do (it has no such
  component) is not refused when a function found does the nearest useful thing in the app made for it, and to say on the screen
  what it does instead (`phoneRule`, `AgentCustom.ets`).
- The time the person takes to answer a question of the plan is measured apart (`Asked.waitedMs`) and said apart ("Composed in
  5.6 s (and 6.6 s waiting for your answer)"): it is theirs, not the app's.
- The detailed Metrics cards show the latest request: stage timings (`RunStages.ets`), model tokens, speed and cost,
  tool lookups (`ToolLog.ets`) and which of Jev, Exa and DeepSeek answered (`ServiceHealth.ets`). The session history
  is separate from the run log on disk.

## Results

Host runs (`tools/vera-harness/agent-run.js -r`, the 121 prompts of `compose-fresh.tsv`, `compose-prompts.tsv` and
`tools/vera-bench/prompts.tsv`), 2026-10-22. The host has no phone lookups, so a phone action there always ends in
a notice; on the phone the same prompts call the phone.

| how it was built | prompts | median | p90 |
|---|---|---|---|
| agent, composer parts only | 88 | 2.0 s | 2.5 s |
| agent + written section | 17 | 6.7 s | 14.4 s |
| agent + notice (phone actions, live data) | 13 | 5.8 s | 9.5 s |
| agent + catalogue sections | 3 | 5.6 s | 7.1 s |
| blocks, whole screen, not built | 0 | | |

Eight game-like requests (tic-tac-toe, hangman, memory, flashcards, ...): all written by the agent, 5-13 s.

On the phone: Shanghai layover 10-23 s, soft-egg timer 2.5 s, to-do list 14 s, hangman 20 s, contacts 6-9 s,
melody with the flashlight 22.6 s; "set an alarm" and "share my location" 6-7 s with a notice (the phone exposes no
target that does either). Generation from scratch, which these replace, took over 30 s for requests like Shanghai and
the melody.

## The merge, measured (host, 2026-10-26, short prompts)

The six prompts of `docs/prompts/block-composition.md` that the removed blocks stage built without a model, before and after the parts and
the sections were chosen together (same run, same Jev and DeepSeek; the host has no web search):

| prompt | before | after |
|---|---|---|
| shared costs between friends, who owes whom | 8.7 s, one section written by the model | 8.6 s, `record_log` + `number_strip` + `breakdown_table` + `settle_up`, one section written |
| roommates split groceries and rent | 8.6 s, written | 4.9 s, `record_log` + `settle_up`, no model |
| log workout minutes, bar chart | 15.5 s, four sections written | 4.0 s, `record_log` + `series_chart` + `number_strip`, no model |
| budget tracker with category charts | refused (a chart section with invented data) | 10.1 s, `record_log` + `series_chart` + `number_strip` + `progress_goal` |
| hours worked per team member | refused | 7.5 s, `record_log` + `breakdown_table` |
| points per player in a board game | 7.0 s, written | 3.9 s, `data_table` (the entries are the person's: see the known problems) |

Fixed after that table, one by one (host runs of the same prompts, then the phone):
- A section that writes content of its own (a checklist's items, a table's rows) is not given a need about the person's own data -- what they
  entered, what is worked out from it, marks on their own entries (`whose.N` in Align's request, read by the probability of "own", as the
  composer's own `whose` question is; the two cases were `checklist` for "mark a settlement as paid" and `data_table` for the people's scores).
  Readers, the sections that keep entries and the phone ones are not refused.
- A need left to write is read against the screen the chosen sections make (`claimsDone`, `AgentClaims.ets`): a detail the log already
  settles in its own way ("a category picker") is not written again; with no answer from Jev nothing is taken for done.
- A total or the entries' own numbers of minutes or seconds are shown as "150 min", not as 2:30:00 or 0:00 (`showEntryTotalsAsNumbers`,
  `entryAmountText`); a countdown is still a clock.
- The run-to-run differences seen between the host and the phone came from the sketch DeepSeek writes: the same prompt gave the same
  choice 10 times of 10 on the host (`workout` and `budget`, `record_log` at 0.55 to 0.92), and on the phone after the fixes.

Still open: a stopwatch is always the part (the `timer` section only counts down), and what to do with a detail Jev is unsure the log does.

## The plan of needs, measured (phone, 2026-10-27)

The old path (the model writes the sketch, knowing the parts and the catalogue; Jev and the composer choose between a part and a section
afterwards) against the plan of needs, on 25 fixed short prompts (`docs/prompts/needs-plan-25.md`, one run each on the same build, the top
of each screen read): the plan of needs was not worse on any prompt after two fixes, and better on nine. What it found, and what was done:

- A length of time the plan wrote as `"kind": "time", "measure": "seconds"` was read as a time of day, so no formula could use it: an
  interval timer showed a length of five minutes of its own, a study timer 0:00. A `time` input with a measure of seconds or minutes is a
  number now, and a figure a countdown's length is made of does not read the clock it sets (`lengthFeeders`; `length-feeders-check.js`).
- Better than before the switch: a plank timer starts at 1:00 and has no unasked progress bar, "every 2 hours" is 2:00:00 (the old path
  gave 1:00:00), a stopwatch has a list of laps, a shopping list or a workout log has no unasked totals, notes have the search field.
- Not tried: the buttons and formulas after a person types, the ~121 prompts of the table above, a second run (the model's plan varies:
  one run had a "Total minutes" figure for the study timer and the next did not).

`--ps veraNeeds` and `--ps veraUnified` are gone: the plan of needs is the only way to build a screen, and the old sketch prompt, its `ready`
paragraph and `composeWith` with it. What carries out Jev's choice is the composer's, and stays. Recorded sketches stand in for the
model's plan in the host checks (`tools/vera-harness/needs-lib.js`: `needsOf`, `asPlan`).

## Switches and tools

- `--ps veraCustom 0` turns written sections off;
  `--ps veraWhole 0` turns off the whole screen fallback.
- Host checks run under node with `VERA_TYPESCRIPT_PATH` naming a `typescript` package (the kit's is under
  `~/agent-kit-sdk/command_line_tools/ohpm/node_modules/typescript`).
- `tools/vera-harness/agent-run.js [-r] [-w]` runs the agent (or the whole route: the agent, then the whole screen) live on the host: DeepSeek
  (`$ARKESTR_API_KEY`), Jev (`$TYPESAFE_API_KEY`), Exa (`$EXA_API_KEY`, optional).
- Every written hole is recorded: a `hole` event in the app's trace, `holes.jsonl` beside each host run.
  `tools/vera-harness/hole-report.py` groups the needs that recur -- the blocks the catalogue lacks.
  Host checks include `unified-route-check.js`, `layout-edit-check.js` and `layout-state-check.js`.
  fixtures in `tools/vera-harness/compose/` (recorded sketches, read as plans of needs through `needs-lib.js`) and `tools/vera-harness/needs-plans/`.

## Known limits

- This phone has no target that creates a Clock alarm, texts a phone number (MeeTime's `SendTextMessage` takes a
  MeeTime contact id) or shares the live location; such requests end with a notice.
- `contacts/AddContact` wants a vCard in `contactInfo`; the intent index does not say so, and the call is declined.
- Jev reads code, not behaviour: a melody section whose beats all fired at once was read as doing its job.
- Each live run of the 121 prompts makes several hundred Jev calls.

## Screen shortcomings found in a 20-prompt phone run, and what was done (2026-10-27)

Twenty short prompts were run on the phone before and after; every one was served, none fell to a generation. Fixed:
the notice for a part that could not be built is one plain sentence (`agent/AgentHole.ets`, no plan wording on screen); `checklist` rows no
longer say "not done" and use a list icon, and it is not offered for a deck of cards; the header has no icon unless there is a clock or a list;
the itinerary row has no coordinates; a number field names its unit when the label does not (`labelWithUnit`); choice options "25 minutes"
whose values are 1500 are seconds, not minutes; a fraction shows four digits; a section the model writes is told what the parts already hold
(`partsContract`, `PartsContract` in `VeraCompose.ets`) and is asked again, at most twice, when it makes its own clock or list
(`repeats` in `agent/AgentCustom.ets`); a need for a progress bar is not given to `progress_goal` when a fraction value is already drawn as one
(`alignCandidates`); Align is told what the screen already shows; `claimsDone` also reads screens made of parts alone.

Not fixed: the dice roller gets a log with a Result field (left as it is); two blocks for laps still appear in some runs (a list of laps and a
"Lap splits" view of the same entries) because the writer sometimes keeps its own; "Average mood 0.0" with no entries; a BMI category;
an empty chart plate when a chart has no data yet.
