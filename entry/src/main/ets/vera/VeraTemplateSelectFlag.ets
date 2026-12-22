/**
 * Enables the resolved layout edit path in Generate before ordinary source refinement. It does not
 * control new screens. The path requires the cloud TypeSafe selector, not local selection or the proxy.
 *
 * On by default. Launch with `--ps veraTemplateSelect 0` to disable it for the session, or
 * `--ps veraTemplateSelect 1` to enable it again.
 */

let enabled = true

export function enableTemplateSelect(): void { enabled = true }

export function disableTemplateSelect(): void { enabled = false }

export function templateSelectEnabled(): boolean { return enabled }
