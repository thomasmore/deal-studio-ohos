/**
 * The copyable sdk.call shown for an SDK function (find_sdk_function's results, harness/Discovery.ets), and whether it says
 * all its parameter list does. Pure: the agent's lookup lines (agent/AgentHost.ets) leave the list out only when the call
 * already shows every parameter and its type.
 */

/** The call and whether it carries every part of the parameter list unchanged. */
export class SdkCallShape {
  call: string = ''
  complete: boolean = true
}

/**
 * A copyable sdk.call for an SDK result: its required parameters as name and placeholder pairs. Shown so the model does
 * not have to reason out the call form -- whether a mode is needed, how values are passed -- from prose. A part it leaves
 * out (an optional `name?`, a name that is not one, a part without a type) or changes (a double quote in a type), or
 * brackets that do not pair up, make it incomplete. The `>` of a function type's `=>` closes nothing.
 */
export function sdkCallShape(target: string, params: string): SdkCallShape {
  let out = new SdkCallShape()
  let parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i <= params.length; i++) {
    let ch = i < params.length ? params.charAt(i) : ','
    if (ch === '{' || ch === '[' || ch === '(' || ch === '<') { depth++ }
    else if (ch === '>' && i > 0 && params.charAt(i - 1) === '=') { continue }  // the arrow of a function type
    else if (ch === '}' || ch === ']' || ch === ')' || ch === '>') { depth--; if (depth < 0) { out.complete = false } }
    else if (ch === ',' && depth <= 0) { parts.push(params.substring(start, i).trim()); start = i + 1 }
  }
  // Brackets that do not pair up leave the split in doubt: the call is still shown, the list beside it.
  if (depth !== 0) { out.complete = false }
  let pairs: string[] = []
  for (let part of parts) {
    if (part.length === 0) { continue }
    let colon = part.indexOf(':')
    if (colon <= 0) { out.complete = false; continue }
    let name = part.substring(0, colon).trim()
    if (name.endsWith('?') || !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) { out.complete = false; continue }
    let type = part.substring(colon + 1).trim()
    if (type.indexOf('"') >= 0) { out.complete = false }
    pairs.push('"' + name + '", "<' + type.replace(/"/g, "'") + '>"')
  }
  out.call = 'sdk.call("' + target + '", [' + pairs.join(', ') + '], "onAnswer")'
  return out
}

export function sdkCallExample(target: string, params: string): string {
  return sdkCallShape(target, params).call
}

/** Whether `call` is the example made from `params` and says everything they do, so the list need not be shown too. */
export function callShowsParams(target: string, params: string, call: string): boolean {
  let shape = sdkCallShape(target, params)
  return shape.complete && shape.call === call
}
