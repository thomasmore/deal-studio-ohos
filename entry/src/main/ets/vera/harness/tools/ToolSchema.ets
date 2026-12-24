/** Reusable pieces for declaring chat-completions function tools without repeating their JSON shape. */

export function stringProperty(description: string, enumValues: string[] | null = null): Record<string, Object> {
  let property: Record<string, Object> = {}
  property['type'] = 'string'
  property['description'] = description
  if (enumValues !== null) { property['enum'] = enumValues }
  return property
}

export function integerProperty(description: string): Record<string, Object> {
  let property: Record<string, Object> = {}
  property['type'] = 'integer'
  property['description'] = description
  return property
}

export function toolParameters(properties: Record<string, Object>, required: string[]): Record<string, Object> {
  let parameters: Record<string, Object> = {}
  parameters['type'] = 'object'
  parameters['properties'] = properties
  parameters['required'] = required
  return parameters
}

export function functionTool(name: string, description: string, parameters: Record<string, Object>): Record<string, Object> {
  let fn: Record<string, Object> = {}
  fn['name'] = name
  fn['description'] = description
  fn['parameters'] = parameters
  let tool: Record<string, Object> = {}
  tool['type'] = 'function'
  tool['function'] = fn
  return tool
}
