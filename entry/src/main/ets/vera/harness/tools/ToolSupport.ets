import { toolSchemas } from '../../codewriter/tools/AppToolDeclarations'

export function argumentOf(argsJson: string, key: string, trim: boolean = false): string {
  try {
    let args = JSON.parse(argsJson) as Record<string, Object>
    let value = args[key]
    return typeof value === 'string' ? (trim ? (value as string).trim() : value as string) : ''
  } catch (_e) {
    return ''
  }
}

export function declarationFor(name: string, withUi: boolean): Record<string, Object> {
  let schemas = toolSchemas(withUi, false)
  for (let schema of schemas) {
    let fn = schema['function'] as Record<string, Object>
    if (fn !== undefined && fn !== null && fn['name'] === name) { return schema }
  }
  throw new Error('Missing tool declaration: ' + name)
}
