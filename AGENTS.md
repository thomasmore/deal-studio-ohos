# Working on this repo

A HarmonyOS app that generates small programs from a plain-English prompt,
compiles them on the phone and renders them as native ArkUI. `entry/src/main/
ets/vera/` is the language: compiler, VM, the `std/ui` catalogue and the theme.
`entry/src/main/ets/components/VeraPreview.ets` is the renderer.

## Pre-commit hooks

Install the repository's pre-commit Git hooks when setting up a checkout, and run
them before committing. `pre-commit` must be installed (`pipx install pre-commit`
or your package manager); the Gitleaks and actionlint hooks require Go 1.25 or newer.

```bash
pre-commit install
pre-commit run --all-files
```

The local Gitleaks hook checks only staged changes, even with `--all-files`.
Pre-merge CI scans the pull request's commits and checks the size of newly added
files instead. To scan the checked-out files locally, install the standalone
`gitleaks` CLI and run `gitleaks dir --redact .` from the repository root.

The hooks check JSON/TOML/YAML syntax, merge conflicts, executable shebangs,
private keys and secrets (gitleaks), trailing whitespace and final newlines,
large files (assets already over the limit are excluded), and shell scripts (ShellCheck).

## Before you build: find out what is missing, then ask

For a rebuild and in-place update, run `./update-phone.sh` directly: it checks
the tools and the installed app before building. Do not repeat the checks below
or reread the build scripts on routine update requests unless the command fails.

For other build workflows, the build needs three things that are not in this
repo. Run this first — it prints what it found and what it did not:

```bash
bash -c 'source ./tool-paths.sh
for t in arkui-hvigor arkui-sign arkui-device-cli; do
  printf "%-18s %s\n" "$t" "$(vera_kit_bin $t 2>&1 | tail -1)"; done
printf "%-18s %s\n" hdc "$(vera_hdc_dir 2>&1 | tail -1)"
printf "%-18s %s\n" hapsigner "$(vera_hapsigner 2>&1 | tail -1)"'
```

| what | used for | how the scripts find it |
|---|---|---|
| **ArkTS Agent Kit** | `arkui-hvigor` builds, `arkui-sign` debug-signs, `arkui-device-cli` dumps the screen | `$KIT_ROOT`, else a few known locations; the binaries live in `tools/` in an unpacked kit and `.venv/bin` in a pip install, and both are searched |
| **hdc** | everything that talks to the phone | `$HDC_DIR`, else `~/Desktop/hdc`, `~/hdc`, else `PATH` |
| **hapsigner** | `sign-system.sh` calls `dist/hap-sign-tool.jar`; needs a JRE | `$HAPSIGNER`, else `~/agent-kit-sdk/hapsigner` |

One more thing is not in this repo and is not checked by that command:
**llama.cpp**, under `entry/src/main/cpp/llama.cpp` (git-ignored). Fetch the commit
pinned in `entry/src/main/cpp/native-dependency-pins.cmake`; the fetch commands
are in `entry/src/main/cpp/CMakeLists.txt`. Without it the build still succeeds
but produces a stub with no model support: the phone's functions (SDK and
intents) cannot be searched -- there is no keyword search to fall back on --
and the Generate and Chat screens say so in their status line. A search that
cannot answer (this, a model download that failed, an index not read) does not
stop a generation: the tool tells the
model why, and the Metrics tab shows the call and the "Phone search" service as
failed, with the reason; the next search tries again. A build that is not system-signed
cannot read the phone's intents: `find_intent_function` says so, `find_sdk_function` still
searches. After
fetching it, delete `entry/.cxx` once so CMake sees it.

Physics is the same kind of thing: **Jolt** (v5.6.0) under `entry/src/main/cpp/JoltPhysics` (git-ignored),
commands in the comment near the end of `entry/src/main/cpp/CMakeLists.txt`; without it `libphys.so` is a
stub and `physInit()` returns 0. Host test, no phone: `cmake -S tools/phys-world-test -B /tmp/phys-world-test-build
&& cmake --build /tmp/phys-world-test-build -j && /tmp/phys-world-test-build/phys_world_test`. The step runs on a
thread of its own (`phys_stepper.h`: `physStepBegin` in one frame, `physStepEnd` in the next; every other NAPI call
waits for it first); its host test, with the ThreadSanitizer line at its top, is `tools/phys-stepper-test.cpp`.

`.github/Dockerfile` bakes the same pinned llama.cpp and Jolt checkouts for the
OHOS build image. Its `LLAMA_PIN` and `JOLT_PIN` build arguments must match
`LLAMA_PINNED_COMMIT` and `PHYSICS_PINNED_COMMIT` in
`entry/src/main/cpp/native-dependency-pins.cmake`; when bumping either
dependency, update both files together.

**If any of them prints an ERROR line, stop and ask the person working with you
— do not guess a path and do not install anything.** Ask exactly this:

> This repo needs the ArkTS Agent Kit, hdc and hapsigner, and I cannot find
> *(name the ones that failed)*. Where are they on this machine? I will use them
> through `KIT_ROOT` / `HDC_DIR` / `HAPSIGNER` — or I can add the location to
> `tool-paths.sh` if it should be found automatically from now on.

An explicitly set variable is an instruction, not a hint: if the thing is not
where it says, the script fails and names the variable rather than quietly using
another copy.

## Building, signing, installing

For routine updates:

```bash
./update-phone.sh
```

This requires exactly one connected phone and an existing system installation
with the same bundle name. It builds incrementally, skips debug signing, signs
once with the system profile, installs without deleting anything, and verifies
that the app ID, UID and first install time did not change while update time
advanced. On any error, stop: never uninstall, clear app data, or change the
bundle name to work around an update failure. The script prints elapsed time.

For separate build/sign steps:

```bash
./build-hap.sh --unsigned
./sign-system.sh
hdc install /tmp/vera-probe-dyn-hap/vera-probe-dyn-system-signed.hap
./measure.sh 3
```

Without `--unsigned`, `build-hap.sh` keeps its original debug-signing behaviour
and finds the UDID itself. It cannot produce a system app: `arkui-sign` takes no
profile argument and reads the kit's own template. A program that calls
`std/intent` needs system signing because `insightIntentDriver` is a system API.

For shell-only changes, run:

```bash
for script in build-hap.sh sign-system.sh update-phone.sh tool-paths.sh; do
  bash -n "$script" || exit
done
git diff --check
```

ShellCheck runs through pre-commit; see "Pre-commit hooks" above.

## Three traps that cost real time

**Never `hdc uninstall`.** It destroys `{filesDir}/vera`: every saved project,
every program's state and the DeepSeek API key. There is no backup route. If an
install is refused, work out why instead — and note that a normal app cannot be
updated into a system app in place (`9568294 apptype not same`), so a bundle that
has ever been installed normally has to be built under a throwaway `bundleName`
to test a system profile.

**The API key is a launch parameter**, never compiled in, and it survives
restarts once stored:

```bash
hdc shell aa start -a EntryAbility -b com.vera.probe.dyn --ps deepseekKey sk-...
```

`deepseekKey` is the historical name (DeepSeek is the default provider);
`cloudKey` is the provider-neutral alias for any other OpenAI-compatible
chat-completions endpoint, and it carries its own base URL and model:

```bash
hdc shell aa start -a EntryAbility -b com.vera.probe.dyn \
  --ps cloudKey sk-... --ps apiBase https://api.openai.com/v1 --ps apiModel gpt-4o
```

`apiBase` is the prefix up to `/chat/completions` (the engine appends that path
itself); `apiModel` is the `model` field. Both default to DeepSeek's, both
persist across restarts, and the DeepSeek-only `thinking` / `reasoning_effort`
request fields are sent only when the configured endpoint or model is DeepSeek's
(`SettingsStore.isDeepSeek`). `--ps jevProxy 1` is a flag, not a URL: it routes
the composer's selector calls through the in-process proxy (`harness/model/decision/JevProxy.ets`) so
they are answered by the configured cloud model instead of TypeSafe, reusing the
same `apiBase` / `apiModel` / `cloudKey`.

`--ps localModel 1` answers every one of those requests on the phone instead (`--ps localModel 0` goes back; also
the gear > Writer > the option marked **On the phone**): the model `rawfile/local-model.json` describes, run by llama.cpp on the CPU, now
VERA v4, Qwen3.5-2B fully fine-tuned on vera-tuning's data/v4 -- one set, `language`, so one file and no LoRA adapter:
the phone writes and answers, it does not edit or repair (Hugging Face `egavrin/vera-v2-qwen3.5-0.8b-base`, branch
`v4-full-epoch-2`, pinned to one revision; 1.27 GB, downloaded once into `{filesDir}/models` and checked against its SHA-256;
epoch 2 is the checkpoint kept, its validation loss 0.3950 against epoch 3's 0.4706). A new model, or
one published elsewhere, is a change of that file only: name, label, chat
template, `nCtx`, `requestsV2` with the `requestIndex` it was trained with, `formOnly`, `rewrites`, and `files` (`base`, and
`refine` and `repair` for a model that has them: https URL, bytes, sha256). It ships in the HAP and is never fetched, because its hashes are what vouch for the
download. `LocalModelConfig.ets` reads it and refuses it whole, naming the field, for a template or adapter the code does
not know or any value missing or malformed; the phone then has no on-device model and says why. Three in four
of Qwen3.5's layers are recurrent, so a shared prompt beginning is kept only up to a checkpoint of their state, taken
every 512 tokens (`llama_chat.h`, at most 12 of ~19 MB). The plan of needs stays with the cloud model. The pipeline does not change, only the transport: `LocalInferenceServer`
renders the logical messages in the model's chat template (`QwenTemplate.ets`: Qwen2.5's and Qwen3.5's), runs
`harness/model/local/LocalModel.ets` and streams pieces to the request observer. `ChatCompletionsTransport` is the one cloud/SSE executor
and `ModelGateway` is the task-agnostic request entry; each operation returns its `ModelCallSpend`, and callers accumulate it (no global ledger). A new screen still needs
the cloud key for its plan; JevProxy still asks the cloud (it reads logprobs), Jev and Exa are not model calls.
`VERA-LOCAL` in hilog.

What the local model is sent differs from the cloud's on the way out, and only there (the cloud's requests do not change):
for a model with `formOnly` (which needs `requestsV2`; a model without it gets the cloud's system prompt, rules kept), a
system prompt of the answer's form alone (`codewriter/local/LocalPrompt.ets`: `LOCAL_SECTION_SYSTEM`, the app's form, `LOCAL_WIDGET_SYSTEM`; the
rules are learned from the cloud's answers, and a widget's card constructors go in its request);
the signatures it may need, by past requests like this one (`codewriter/local/LocalSignatures.ets`, `rawfile/local-requests.json`, the same
index as vera-tuning's `data/v4/request-index.json`); programs to edit or repair collapsed, with `__PASSTHROUGH__` for the fields a handler keeps
(`LocalPassthrough.ets`, filled out before they are checked or kept). vera-tuning's examples are rendered by this same code,
for the model trained on `data/v4`: they apply only to a model with `requestsV2` (`codewriter/local/LocalPrompt.ets`), which VERA v2, v3 and v4
have and the earlier epoch2, trained on the requests without them, did not; `local-model-check.js` holds its `requestIndex` to
`local-requests.json`'s version. LoRA adapters are still read for a model whose `files` name them (`adapterFor`): `refine`
answers a change, `repair` a quoted failure, the model alone the rest; `adapter=` in the `VERA-LOCAL` line says which.
Changing the adapter drops the kept prompt. VERA v4 has none, so every request goes to the one model. The whole
program written again after failed edits is offered only by a model with `rewrites` (none yet). Checks:
`local-signatures-check.js`, `local-passthrough-check.js`,
`tools/vera-harness/qwen-template-check.js` (with `VERA_TUNING_DIR=~/work/vera/vera-tuning` it renders the held-out
splits through transformers too and needs the same bytes), `local-model-check.js`, and the native side on the host
against a real GGUF: `cmake -S tools/llama-chat-test -B /tmp/llama-chat-test-build && cmake --build
/tmp/llama-chat-test-build -j && /tmp/llama-chat-test-build/llama_chat_test MODEL.gguf` (with `REFINE=A.gguf REPAIR=B.gguf`, adapters of that model too).

Development launch parameters are ignored when another app starts the ability; only native callers such as `hdc shell aa start` are honoured (see `LaunchTrust.ets`).

**Prompts typed into the Generate screen are written in English**, even when the
conversation is not.

## Internet through the computer (USB network)

When the phone's Wi-Fi is poor, its whole traffic can go over the USB cable:
run `./usb-net.sh` on the computer (needs java; leave it running) and switch
on the gear (Settings, on every screen) > **USB network** on the phone. Off by
default; the first start asks the person to allow the VPN.

- The computer side is the relay from gnirehtet (`tools/gnirehtet/`), on
  127.0.0.1:31416. The phone side is ours: `UsbNetAbility.ets` (a
  VpnExtensionAbility) and `libusbnet.so`: `usbnet_tunnel.h` copies IPv4
  packets between the tun and the relay and reconnects by itself,
  `usbnet_packets.h` splits the relay's stream into packets, and
  `napi_usbnet.cpp` is only the NAPI glue.
- Host tests, no phone needed (run both after touching the C++):
  `g++ -std=c++17 -Wall -Wextra -Werror -I entry/src/main/cpp tools/usbnet-packets-test.cpp -o /tmp/t && /tmp/t`,
  and `tools/usbnet-tunnel-test.cpp` (fake tun and relay; the build line for
  ThreadSanitizer and AddressSanitizer is at its top; TSan needs
  `setarch "$(uname -m)" -R` on recent kernels).
- The phone reaches the relay as its own 127.0.0.1:28416 (`hdc rport`), not
  31416: the phone reserves 31150-31950 and hdc cannot listen there.
- Because the app is system-signed, `startVpnExtensionAbility` must carry
  `callingUid`/`callingPid` (`UsbNet.ets`), or every start after the consent
  dialog fails with 2200003.
- Give the VPN no `routes`: netmanager adds the default route itself, and a
  route with an unreachable gateway leaves nothing routed into the tun.
- IPv4 only. Apps go through the VPN; the shell (`hdc shell`) and system
  services running under system UIDs (HMS, for one) do not.
- After `./update-phone.sh` the VPN is gone; switch it on again.
- With several devices attached, run `VERA_PHONE=<serial> ./usb-net.sh`.
- The page and the VPN (separate processes) share two files in filesDir:
  `usbnet-want.txt` (what the person asked for; the VPN stops itself when it
  reads 'off', which settles a stop that raced a start or the consent dialog)
  and `usbnet-status.txt` (written on change). Whether the VPN is up is asked
  of the system, not inferred from the file.

What it exposes, and what it does not:

- Both ends listen on loopback only (127.0.0.1:28416 on the phone,
  127.0.0.1:31416 on the computer); nothing on the Wi-Fi or LAN can reach them.
- While it is on, the phone's apps reach the internet *as the computer*, so
  they also reach whatever the computer's network reaches (its LAN, a VPN it
  is on). They do not reach the computer's own localhost: gnirehtet's relay
  maps 10.0.2.2 there, and `napi_usbnet.cpp` drops every packet to 10.0.2.2.
- Traffic between the phone and the relay is plain IP over the cable; HTTPS
  stays encrypted end to end. Any local program on the computer could also use
  the relay as a way out, which gives it nothing it did not already have.
- `tools/gnirehtet/gnirehtet.jar` is checked against the release's
  SHA256SUMS.txt (see the README beside it). Replace it only the same way.

## Checking things without a device

The ArkTS build leaves plain TypeScript in
`entry/build/default/cache/default/default@CompileArkTS/esmodule/release/entry/src/main/ets/vera/`,
so the compiler, the VM, the UI decoder and the theme all run under node on the
host. That is the fast way to check a change: seconds, no install, no
generation. Two things to know — imports come out as
`"@normalized:N&&&entry/src/main/ets/vera/X&"` and must be rewritten to
`"./X.js"`, and `compileVeraSource` **throws** `CompileError` carrying
`.diagnostics` rather than returning them.

For anything visual, render a proof sheet rather than waiting on a generated app
to happen to contain the thing you changed: a hand-built node tree in the
renderer, or an SVG rasterised on the host. Chasing a layout bug through
minute-long generations does not converge — that mistake has been made here.

## Where the pieces are

| file | what it is |
|---|---|
| `entry/src/main/ets/vera/harness/` | the task/harness layer: `ChatHarness.ets` (chat reply harness), `CodeGenHarness.ets` (application generation), `ToolLoop.ets` (shared generic tool loop), `ToolContract.ets` (tool/request interfaces), `Tools.ets` (SDK, intent, UI and web-search tool implementations), `Discovery.ets` (capability discovery tool results), `model/DecisionModel.ets` + `model/decision/` (selector decision models: TypeSafe, local Jev and the Jev-to-cloud proxy over `ModelGateway`); `model/` holds the task-agnostic model request path: `Inference.ets` contract (`InferencePrompt`/`InferenceOptions`/`InferenceSuffix`, `TokenUsage`), `ModelGateway.ets` (injected settings, preferred/cloud routing, returned spend), `ModelCallSpend` (per-operation spending summary); `model/cloud/` holds `ChatEndpoint.ets` + `ChatCompletionsTransport.ets` (one always-streamed HTTP/SSE wire); `model/local/` holds `LocalInferenceServer.ets` (streamed llama.cpp), `LocalModel.ets` (`LocalModelRuntime`), `LocalModelConfig.ets`, `QwenTemplate.ets`. `vera/codewriter/local/` holds `LocalPrompt.ets` and `LocalSignatures.ets` (task prompt/signature adaptation for local trained requests); `vera/codewriter/routing/CodeWriter.ets` composes the codewriter over `ModelGateway`. `vera/LlamaEngine.ets` is the shared `libllama.so` native bridge and `vera/RawfileText.ets` decodes bundled rawfiles. Host checks `deepseek-guard-check.js`, `local-model-check.js` |
| `entry/src/main/ets/vera/VeraUiCatalog.ets` | the one description of `std/ui`: components, styles, icons, composition rules. The compiler interface, the validator and the model's prompt are all generated from it |
| `entry/src/main/ets/vera/VeraTheme.ets` | six presets, light and dark, and every colour and size the renderer uses |
| `entry/src/main/ets/vera/VeraGfx.ets` | `std/gfx`, what a `ui.Surface` draws frame by frame: the function table the compiler and the prompt are generated from, the shapes, colours through the theme, fitting, and `paintGfx`, the one painter both the phone's `Canvas` and the host SVG proofs (`tools/vera-harness/gfx-run.js`, `gfx-check.js`) use |
| `entry/src/main/ets/vera/VeraLocomotion.ets` | moving through a 3D world, the host's side: the player driven by the stick (`PlayerDrive`, Jolt's `kCharacter` and `physDrive`), the follow camera, zones that tell `enter`, a part's swing. `scene.path` / `scene.wander` themselves are pure functions of time in `VeraScene.ets` (`pathPose`, `wanderPose`). Host check `tools/vera-harness/locomotion-check.js`; play codes P0011–P0014 in `VeraWorldPlay.ets` |
| `VeraScene.ets` (`from`, `shoot`, `aim`, `target`, `split`, `blast`), `VeraPhysics.ets` (`resolveFrom`, struck) | acting on a 3D world: shots (Jolt kinds 4/5, LinearCast, stopped by the bound, at most 16 kept), the `struck` event with strength and contact point, breaking decided by the program (`scene.split` pieces placed `from` the parent's live pose and velocity), `physExplode`. Host checks `interaction-check.js`, `world-check.js`; play codes P0015–P0016; examples `world-shoot.vera`, `world-break.vera` |
| `entry/src/main/ets/vera/VeraIcons.ets` | sixteen icons as path data, normalised to one optical size |
| `entry/src/main/resources/rawfile/vera-skill.txt` | the prompt, with `{{UI_CATALOG}}` spliced in |
| `docs/demo-prompts.md` | the prompts this is demonstrated with, and what to check in the output |
| `docs/prompts/intent-coverage.md` | 59 prompts that between them reach 596 of the 640 intents this phone has, each with the addresses it should pull in and a table to record what the phone actually did. Its notes on wording measure the keyword selection that has been removed; intents are found by embeddings now |
| `docs/prompts/block-composition.md` | prompts for the composed blocks (record_log and the readers that take their data from its ports), the layout and blocks each should give, and a column for what the phone did. Blocks, ports, layouts, holes and the composition record are in `VeraTemplates.ets`, `VeraLayouts.ets`, `VeraHoles.ets`, `VeraComposition.ets`; host checks are `tools/vera-harness/{ledger,itinerary,timer,reminders,composition,hole,port-bind}-check.js` |
| `docs/agent.md` | how a new screen is built now: the route (`vera/agent/VeraBuildRoute.ets`: the agent, then the whole screen as one hole), the agent (`vera/agent/VeraAgent.ets`, which draws the plan of needs the model writes knowing neither parts nor catalogue, `NeedsPlan.ets`, then chooses the composer's parts and the catalogue's sections for each need, `NeedsChoose.ets`, `chooseSections` in `VeraCompose.ets`, `agent/AgentAlign.ets`), the plan format (`vera/ScreenPlan.ets`), holes the model writes (`vera/agent/AgentHole.ets`, `AgentCustom.ets`), the terms, the measured results and the switches. Host checks `tools/vera-harness/{agent,plan,parts,compose,merge,needs-plan,needs-choose,length-feeders}-check.js` (they need `VERA_TYPESCRIPT_PATH`); live runs `tools/vera-harness/agent-run.js` |
| `docs/prompts/needs-plan-25.md` | 25 fixed short prompts and the first phone run of the old path against the plan of needs, with a verdict for each. The list is fixed: do not reword or add to it after a run, and do not tune a threshold on it |
| `docs/examples/shanghai-layover.vera` | a program the model actually wrote, kept verbatim |
| `usb-net.sh`, `entry/src/main/ets/usbnetability/UsbNetAbility.ets`, `entry/src/main/ets/vera/UsbNet.ets`, `entry/src/main/cpp/{napi_usbnet.cpp,usbnet_tunnel.h,usbnet_packets.h}`, `tools/usbnet-*-test.cpp` | USB network: the phone's whole traffic through the computer (see "Internet through the computer" above) |
| `docs/intent-call-contract.md` | `intent.call`'s signature and its four-shape answer contract (JSON / `"ok"` / `"declined code=N"` / `"error N: ..."`), with two confirmed device cases of generated code checking for `"ok"` or not checking at all — read before touching a handler that reports success or failure |
| `entry/src/main/ets/vera/LiveBlock.ets`, `liveFigureFragment` in `VeraTemplates.ets` | a figure of the real world as it is now (a price, a rate, the weather): the plan's `live` need, Jev's yes or no (`live.N`), one `live_figure` section whose call the host writes from a source found at generation (`VeraSourceFind.ets`: a keyless JSON API, else a search on each refresh), and ports the plan's formulas read. `docs/live-sources.md`; host check `tools/vera-harness/live-figure-check.js` |
| `entry/src/main/ets/vera/VeraLiveWidget.ets` | the home-screen card's side of a program: `WidgetSession` runs `widget(state)`, checks it is card-safe and within the card's budgets, turns it into the plain nodes the card draws, and runs a tap or `widgetRefresh` |
| `entry/src/main/ets/vera/LiveFormService.ets`, `FormBindings.ets`, `formability/VeraFormAbility.ets` | the card in the form extension: which card shows which project (`forms.json`), a tap or a periodic update run and committed only after a redraw, and when `widgetRefresh` last ran. `widget/pages/LiveCard.ets` draws it and `components/WidgetPreview.ets` shows it in the app, both through the one layout `widget/CardView.ets` |
| `entry/src/main/ets/vera/agent/AgentWidget.ets`, `VeraWidgetRefine.ets` | Make widget: the model writes only the widget for a saved program, `spliceWidget` (VeraCompiler) puts it in without changing the app, and the checks hold it to a glance. `docs/live-widget-proof.md` is how it works and what was measured |

Adding a component means editing the catalogue, adding a case in
`VeraUi.ets`, and adding a branch in `VeraPreview.ets` — the compiler, the
validator and the prompt follow from the catalogue on their own. The renderer
keeps a second hardcoded list of kinds it can draw and complains on startup if
it drifts from the catalogue.
