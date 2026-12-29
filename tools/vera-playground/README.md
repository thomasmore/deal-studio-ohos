# Cloud Jev and Local Rust playground

Run the same mini-app request with Cloud Jev and the local mmBERT shared-state Q8 selector. The configured
writer (DeepSeek by default) makes one plan that both paths verify and use. It also writes section
content and, unless a local code writer is configured, code. The host runs the app's compiler and VM
to draw each preview.

## Start from a fresh checkout

Use Node.js 22 or later and Rust 1.93.1 or later. Run these commands from
the repository root.

```sh
npm install --no-save --package-lock=false typescript@5.9.3
cargo build --locked --release --manifest-path native/local-jev/Cargo.toml \
  --bin local-jev-shared
```

The repository supplies the shared-state Q8 bundle in `tools/vera-playground/models`.
[Bundle provenance and license notices](models/mmbert-shared-state-q8/README.md)

[Rebuild and benchmark the shared-state Q8 selector from public mmBERT-small](../../docs/local-jev-shared-q8-reproduction.md)

### Start the playground

Set `DEEPSEEK_API_KEY` and `TYPESAFE_API_KEY` in your environment or
`~/.env`. Search in section fill also uses `EXA_API_KEY` when set in the
environment.

```sh
node tools/vera-playground/server.js
```

Open the playground. Set `VERA_PLAYGROUND_PORT` if port 4173 is in use.
[Playground](http://127.0.0.1:4173/)

### Play a VERA app in the browser

Open [the interactive player](http://127.0.0.1:4173/runner). Pick an example, open a local `.vera` file
(up to 256 KiB), or use **Play interactively** on any result that produced a runnable program.
**Back to the lab** returns to the saved run you opened, even if a newer one has finished.
A Cloud Jev / Local Rust comparison can open both results in separate player sessions. The player
works with or without Cortex. Running an existing program needs Node.js and TypeScript, but no
model keys, Rust build, phone, or OpenHarmony SDK.

Buttons, form inputs, timers, and 2D surfaces work with the running program. The player and the
lab's preview use the same light VERA palette and a phone frame with a 360 × 640 screen at full size.
Long screens scroll inside the frame. Browser layout is approximate; phone SDK calls, camera access,
and 3D worlds are not available in the player.
The open player keeps its in-memory state even while you are reading or editing a form.
Stopping, restarting or closing the program discards it. If the browser disconnects or suspends
the tab for more than five minutes, the server can reclaim the session.
Text fields update the program after a 400 ms pause or when you leave the field.
After a server restart, **Reset** starts a fresh session without reloading the page.

Run these host checks without Chromium or model keys:

```sh
node tools/vera-playground/player-check.js
node tools/vera-harness/run-all.js --filter=browser-catalog
```

The first checks the player VM and HTTP API. The second runs the browser renderer's
catalogue coverage check, which the host harness discovers automatically.

For the optional Chromium checks, install `playwright-core` alongside TypeScript.
Set `CHROMIUM_PATH` to your Chromium executable, or omit it to use the Chromium
installed by `npx playwright-core install chromium`.

```sh
node tools/vera-playground/browser-smoke.js
node tools/vera-playground/browser-check.js
```

The smoke check opens `/runner`, checks renderer coverage against the catalogue,
and uploads, clicks, edits, and resets a small VERA program. The deep check runs
the same smoke check first, then covers history, Auto, input races, timers, and
gestures. Both start and stop their own local server and need no model keys.

### Use Cortex Light for generation and selection

Both Playground and `agent-run.js` read the following settings from `~/.env` in your home directory.
Use the HTTPS API base (ending in `/v1`) and API key provided by your DevAgent service.
Put one setting per line, without trailing backslashes:

```dotenv
VERA_WRITER=cortex
VERA_SELECTOR=cortex
VERA_DEVAGENT_MODEL=cortex-light
DEVAGENT_BASE_URL=https://your-devagent-host.example/v1
DEVAGENT_API_KEY=your-devagent-api-key
```

You can also export any of these variables in your shell. Nonempty environment values override
the file, and the CLI's `-s` overrides `VERA_SELECTOR`. Restart Playground after changing modes or
models. With the settings above, run either command:

```sh
node tools/vera-playground/server.js
node tools/vera-harness/agent-run.js -r -o /tmp/vera-cortex tip
```

The key and URL alone do not enable Cortex. `VERA_WRITER=cortex` selects it for planning and section
content, and by default for code and repairs. `VERA_SELECTOR=cortex` independently selects it for picking
blocks and checking requirements.
`VERA_DEVAGENT_MODEL` accepts `cortex-light` (the default) or `cortex`.
With both enabled, no TypeSafe key or Rust build is needed. **Generate program** builds a single
result instead of comparing two selectors.
The selector maps discrete decisions to the existing format; the resulting scores are not calibrated probabilities.
Remove `VERA_WRITER` and `VERA_SELECTOR` from both the shell and `~/.env` to restore the DeepSeek writer
and Playground's Cloud Jev vs. Local Rust comparison.

To use a separate local model for code and repairs, export `VERA_CODER_PROVIDER=local`,
`VERA_CODER_BASE` (a loopback HTTP API base) and `VERA_CODER_MODEL` (the model ID accepted by that API)
before starting Playground. Cortex still handles planning, section content and random requests when selected
as the writer. Playground shows both writer models and retains the split on the saved run. Older runs
keep their original metadata; they are not labeled with the current local model. Unset
`VERA_CODER_PROVIDER` to have the configured writer handle code again.

Invalid generation settings do not block the player or saved runs. Generation reports the setting to
fix rather than switching models or retrying a configuration error. Random prompt uses only the
configured planning writer and does not require the selector or local code writer.

In `agent-run.js`, `VERA_SELECTOR` accepts `cloud` (Cloud Jev), `local` (Local Rust),
or `cortex` (DevAgent). An explicit `-s` takes precedence. An unknown selector stops the CLI
before it sends any generation requests. With neither setting, the CLI keeps its legacy Cloud Jev
behavior. Explicit `cloud` uses the comparison transport and records `selector-events.jsonl`.

The CLI's `--local URL` sends code, repairs, and **section content** to `llama-server`,
independently of the selector. With `VERA_WRITER=cortex`, planning and change suggestions still
use Cortex. In contrast, `VERA_CODER_PROVIDER=local` sends only code and repairs to the local
model and leaves section content with Cortex.
Cortex does not support the CLI temperature flag `-t`. Omit it when Cortex writes code;
it remains available for DeepSeek and `--local URL`.

## Select a Laya Q4 bundle

Build the runners first. Set `VERA_LAYA_MANIFEST` to select an existing
Q4 bundle. Set `VERA_LAYA_CLI` to select an alternate Laya runner.
If you set only `VERA_LAYA_CLI`, the server reads the manifest from
`.local-jev/bundle-q4/laya-manifest.json`. Restart the server after a change.

```sh
cargo build --locked --release --manifest-path native/local-jev/Cargo.toml \
  --bin local-laya --bin laya-quantize
```

### Use the 49 MB Cycle 2 bundle

If you have `mmbert-small-cycle2-q4.tar.gz`, extract it into a new directory.
Replace `/path/to` with the archive location.

```sh
mkdir -p .local-jev
mkdir .local-jev/mmbert-small-cycle2-q4 &&
  tar -xzf /path/to/mmbert-small-cycle2-q4.tar.gz -C .local-jev/mmbert-small-cycle2-q4
export VERA_LAYA_MANIFEST="$PWD/.local-jev/mmbert-small-cycle2-q4/laya-manifest.json"
```

The archive provides `laya-config.json`, `laya-manifest.json`, `model.gguf`,
and `tokenizer.json`. Keep the four files together. If you have the unpacked
bundle, set `VERA_LAYA_MANIFEST` to its absolute manifest path. The same
directory works for the [embedded app build](../../native/local-jev/README.md).

### Export the public Laya Multilingual Q4 bundle

Use Python 3.11 or later to export this model. The download uses about 678 MB.
This model uses mmBERT-base.
[Pinned Apache-2.0 checkpoint](https://huggingface.co/convaiinnovations/laya-multilingual/tree/1720e3e3357cfe1e281542e223f8273b0890ca34)

```sh
python3 -m venv .local-jev/venv
. .local-jev/venv/bin/activate
python -m pip install 'huggingface_hub==2.4.0' 'transformers==5.22.0'
revision=1720e3e3357cfe1e281542e223f8273b0890ca34
hf download convaiinnovations/laya-multilingual --revision "$revision" \
  --local-dir .local-jev/laya-base --include model.safetensors --include rl_agent_config.json \
  --include encoder/config.json --include 'tokenizer/*'
python tools/local-jev/laya-export.py .local-jev/laya-base .local-jev/bundle-q4 \
  --base-revision "$revision" --q4-embeddings
export VERA_LAYA_MANIFEST="$PWD/.local-jev/bundle-q4/laya-manifest.json"
```

## Run a comparison

1. Enter `A tip calculator with a bill amount, tip percent, and split per person.`
   Select **Run comparison**. The two panels show the generated screens.
2. Open **Notes** and check that both paths consumed the same plan hash.
   **Selector time** covers decision calls. **Total generation time** includes
   writing and compiling the path. Shared planning time and Rust startup
   appear separately. The server keeps the Rust model loaded across runs.
3. Open **Matched selector requests** to compare both selectors on identical
   decision inputs. The generated paths can ask different questions after their
   first decision. The match rate measures agreement with Jev.
4. Use **Random prompt** for a new draft, or **Start auto** to generate and run
   requests in sequence. The server checks exact matches and asks the configured writer
   to compare new requests with saved prompts. **Stop** ends automatic runs.

The local model supplies uncalibrated scores for this experiment. The previews
use approximate host SVG layout. Wide requests with the public Laya model can
take tens of seconds on a CPU. Use the same bundle and machine when comparing
results.

Reports, decision logs, and plan hashes are saved under `.local-jev/playground/`.
A custom port uses `.local-jev/playground-<port>/`.
These records can contain prompt text and generated code.

## Verify without API keys

Run the HTTP and Auto checks first. The last two checks also use the selected
bundle and compiled Rust worker. All four use fixtures for cloud replies.

```sh
node tools/vera-playground/check.js
node tools/vera-playground/prompt-check.js
node tools/vera-playground/laya-check.js
node tools/vera-playground/pipeline-check.js
```

By default the checks remove their temporary artifact directory after the run.
Pass `--keep` to retain that unique directory with its report, decision logs,
and generated artifacts for inspection; the retained report records the
shared-plan hash and Rust worker identity. The pipeline check also
covers restart, request matching, uncertainty, and failed providers. Run the
same checks with `VERA_LAYA_MANIFEST` set to test the explicit Laya path.

For standalone generation and structural editing on host and phone, see
[experimental selector integration](../../docs/local-selector-integration.md).
The Laya worker uses Rust's `--experimental-decisions`. Both workers convert
logits to experimental decisions in Rust.

See [OpenHarmony integration](../../native/local-jev/README.md) for the
embedded build, C ABI verification, and the app call sites.

## Run the shared Qwen prototype on a Mac

The [19.7 MB archive](models/vera-qwen-shared-q8-macos-arm64.zip) includes the
Apple Silicon CLI, the Qwen tokenizer, the compressed embedding table, and a
sample request. The CLI uses the same table for UI selection and Vera formula
generation.

Run these commands from the repository root.

```sh
unzip tools/vera-playground/models/vera-qwen-shared-q8-macos-arm64.zip -d .local-jev
cd .local-jev/vera-qwen-shared-q8-macos-arm64
./local-jev-shared bundle < example.jsonl
```

The example returns `(billAmount * (tipPercent / 100))`. On an M4 Pro, the
median warm formula call took 0.30 ms. In the replay, 513 of 603 formulas passed
the Vera VM numeric checks, including one of three formulas from a saved app plan.
The UI scorer reproduced 45 of 45 decisions from the earlier Qwen scorer.

The archive includes a standalone CLI that accepts framed Jev-shaped requests.
The playground uses the mmBERT shared-state Q8 bundle described above.
The OpenHarmony build uses Laya-compatible bundles.
