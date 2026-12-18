# Phone record benchmark

Use the existing cloud generation model and TypeSafe key, with the Jev proxy off and composition on. The benchmark does not change those settings or accept credentials on its launch command. For the paired records runner, the configured model must be `deepseek-flash`.

1. Start at the Vera App creation home with an empty prompt. Do not start over a draft, preview, or generation in progress.
2. Select an arm with one of these commands. The launch does not send a prompt or navigate away from the current page.

   ```sh
   hdc shell aa start -a EntryAbility -b com.vera.probe.dyn --ps recordBench B
   hdc shell aa start -a EntryAbility -b com.vera.probe.dyn --ps recordBench C
   ```

3. Submit the prompt as a new app. Verify that `gen-start` shows the exact prompt, `refining: false`, `cloudJev: true`, and the selected `recordBench` arm. Wait for its `gen-end` before leaving. Do not tap controls inside the generated app during measurement.
4. Use Back. If the native `Save this app?` dialog says `It is not saved yet. Leaving now discards it.`, choose **Discard**. Stop if anything else is open or if you cannot confirm the run completed. Return to the empty App creation home before selecting the next arm.

B replaces only the needs planner's system prompt. C uses the same prompt and enables the layout hook, `recordLayoutsEnabled()` in `vera/RecordBench.ets`. The arm stays in memory until the ability is destroyed or a trusted launch at the creation home passes `--ps recordBench off`. No benchmark project can be saved through Generate.

The planner prompt lives in `entry/src/main/resources/rawfile/record-bench-needs-only.txt`.
The [paired runner](../tools/vera-bench/records-paired/run.py) uses the 40 development prompts in
`cases.json` beside it, in their original order. Run it with `--help` for options. Use a new private
output directory outside the repository. Do not resume a journal from a different runner or build.
See the [phone results and offline checks](../tools/vera-bench/records-paired/results.md).
