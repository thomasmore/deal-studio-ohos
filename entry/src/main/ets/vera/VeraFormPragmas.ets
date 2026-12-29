/** Match pragmas before a handler, consuming strings and other VERA line comments as whole matches. */
function visitFormPragmas(source: string,
  visit: (action: string, mode: string, start: number) => void): void {
  if (!source.includes('//@form ')) { return }
  let pattern = /"(?:[^"\\]|\\[\s\S])*"|\/\/@form (independent|reset)[ \t]*\r?\n[ \t]*function[ \t]+([a-zA-Z_]\w*)[ \t]*\(|\/\/[^\n]*/g
  let match: RegExpExecArray | null = pattern.exec(source)
  while (match !== null) {
    if (match[2]) { visit(match[2], match[1], match.index) }
    match = pattern.exec(source)
  }
}

/** The browser's form modes, keyed by handler name. Later pragmas for the same handler win. */
export function formActionsOf(source: string): Map<string, string> | undefined {
  let actions: Map<string, string> | undefined = undefined
  visitFormPragmas(source, (action: string, mode: string, _start: number): void => {
    if (actions === undefined) { actions = new Map<string, string>() }
    actions.set(action, mode)
  })
  return actions
}

/** The selector reads the original text except for recognized pragma lines and their line endings. */
export function stripFormPragmas(source: string): string {
  let text = ''
  let keptFrom = 0
  visitFormPragmas(source, (_action: string, _mode: string, start: number): void => {
    let lineStart = source.lastIndexOf('\n', start - 1) + 1
    text += source.substring(keptFrom, lineStart)
    keptFrom = source.indexOf('\n', start) + 1
  })
  return keptFrom === 0 ? source : text + source.substring(keptFrom)
}
