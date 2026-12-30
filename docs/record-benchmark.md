# Phone record benchmark

Use the existing cloud generation model and TypeSafe key, with the Jev proxy off and composition on. The benchmark does not change those settings or accept credentials on its launch command. For the paired records runner, the configured model must be `deepseek-flash`.

1. Start at the Vera App creation home with an empty prompt. Do not start over a draft, preview, or generation in progress.
2. Enable the unsaved benchmark with this command. The launch does not send a prompt or navigate away from the current page.

   ```sh
   hdc shell aa start -a EntryAbility -b com.vera.probe.dyn --ps recordBench D
   ```

3. Submit the prompt as a new app. Verify that `gen-start` shows the exact prompt, `refining: false`, `cloudJev: true`, and the selected `recordBench` arm. Wait for its `gen-end` before leaving. Do not tap controls inside the generated app during measurement.
4. Use Back. If the native `Save this app?` dialog says `It is not saved yet. Leaving now discards it.`, choose **Discard**. Stop if anything else is open or if you cannot confirm the run completed. Return to the empty App creation home before selecting the next arm.

The benchmark uses the compact planner, accepts up to six record fields and supports two extra formula quantities.
With exactly two numeric fields, `entries.secondTotal` sums the second and `entries.productTotal` sums the
products of the two numbers in each row. `entries.total` still sums only the first numeric field.
For historical arms B and C use the runner and app from `d3b2b9f`. Current builds reject those flags.
D uses the normal unified layout route, without a separate block selection or alignment pass.
The agent checks outstanding prose needs against the assembled program before skipping the writer.
See [the three arm comparison](../tools/vera-bench/records-paired/unified.md) for results and limitations.

The arm stays in memory until the ability is destroyed or a trusted launch at the creation home passes
`--ps recordBench off`. No benchmark project can be saved through Generate.
The [fixed plan comparison](../tools/vera-bench/records-paired/fixed-plans.md) covers the revised protocol.
The earlier phone results used the previous prompt and a separate layout request.

The benchmark uses the same needs prompt as normal generation in `entry/src/main/ets/vera/NeedsPlan.ets`.
The [paired runner](../tools/vera-bench/records-paired/run.py) uses the 40 development prompts in
`cases.json` beside it, in their original order. Only `--arms D` is supported. Run it with `--help` for options. Use a new private
output directory outside the repository. Do not resume a journal from a different runner or build.
See the [phone results and offline checks](../tools/vera-bench/records-paired/results.md).
