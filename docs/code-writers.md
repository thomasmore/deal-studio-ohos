# Codewriter architecture

The codewriter separates application operations, writing strategies and inference.
The application workflow owns planning, Jev selection, state, tools, assembly,
validation, repair attempts and cancellation.

```text
Application workflow
    → CodeRequest<R>
    → router configured with typed pipeline slots
    → operation-specific pipeline
    → InferenceServer
    ← generated suffix
    ← R
    → workflow acceptance / repair
```

## Application integration

`AgentHost.handleCodeRequest` and `BlockCalls.handleCodeRequest` are the injected
writing boundary. The public `CodeRequestRouter` contract owns the request and paired response
types for sections, function bodies, widgets, program editing/repair
and conversation turns. Pipeline interfaces consume these types; callers need
not import any pipeline implementation. Each pipeline lives under the path of
its expected contract (for example, `pipelines/section/initial/Default.ets`) and
constructs its own model messages, controls and response.
`CodeGenHarness.run` uses the shared `ToolLoop` for tool execution and
round policy. The loop sends each generation turn directly to `ModelGateway`
without going through the codewriter router.

The router validates semantic request controls; application factories preserve the caller's
execution-error policy. Capability, input and cancellation
errors remain explicit. The application chooses its configured writer once per
operation and retains it through repairs.

## Router implementations and inference

- **Default:** existing prompt, parser and editing policies.
- **Trained model:** upstream VERA-trained prompt preparation, signature context,
  call hints, fixed non-thinking template and explicit LoRA adapter intent.
  Plain program editing and eligible repair collapse state only inside the
  pipeline and restore canonical source before returning.

The application's on-device model setting selects the trained composition with
the queued llama.cpp chat executor. The cloud uses the default composition.

The task-agnostic model layer under `entry/src/main/ets/vera/harness/model/` owns the
wire: `cloud/ChatCompletionsTransport` is the single always-streamed HTTP/SSE
executor, `local/LocalInferenceServer` is the always-streamed llama.cpp executor,
`harness/model/DecisionModel.ets` owns selector decisions and `harness/model/decision/JevProxy.ets`
routes the cloud-model selector over `ModelGateway`; `ModelGateway` injects settings and
returns one `ModelCallSpend` per operation, which call sites accumulate.
`InferencePrompt` and `InferenceOptions` are the whole request; execution consumes logical messages
and returns suffixes, tool calls and measurements. A provider does not choose
workflow operations, execute tools or rewrite the pipeline's logical messages.
Unsupported controls reject explicitly.

See [codewriter implementation guide](../entry/src/main/ets/vera/codewriter/README.md)
for the routing, pipeline and inference contracts and extension points.

## Benchmarks and host tools

[Codewriter benchmarks](../tools/codewriter-benchmarks/README.md) freeze planner
and Jev preparation decisions. A replay reconstructs the production workflow,
which creates current requests and runs the chosen composition. The host and
OHOS adapters use the same ETS runner. Actual code requests and inference are
journaled as data snapshots with diagnostic operation names, not persisted in build checkpoints as expected inputs or reconstructed at the relay.

The existing host workflow harness supports changing only the inference server:

```sh
node tools/vera-harness/agent-run.js --coder local \
  --coder-base http://127.0.0.1:PORT/v1 --coder-model MODEL_ALIAS
```

For the upstream trained-model strategy, the host harness also supports
`--local` with its trained pipelines; use the benchmark writer profiles
for explicit release, adapter and context configuration. Planning and other
dependencies may still invoke cloud services; local writer execution does not
imply a fully offline workflow.

See [host harness](../tools/vera-harness/README.md) for offline checks.
Historical parity traces are evidence only for their tested revisions and do
not establish current model quality, build compatibility or physical device behavior.
