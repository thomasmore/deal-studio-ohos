// Process-local. EntryAbility sets this only for trusted native launches.
let arm: string = ''

export const RECORD_BENCH_PROMPT_FILE: string = 'record-bench-needs-only.txt'

export function setRecordBench(value: string): void {
  arm = value === 'B' || value === 'C' || value === 'D' ? value : ''
}

export function recordBenchArm(): string { return arm }

/** Normal generation and D share the same route. Only the comparison arms run legacy selectors. */
export function unifiedLayouts(): boolean { return arm !== 'B' && arm !== 'C' }

export function recordLayoutsEnabled(): boolean { return arm === 'C' || unifiedLayouts() }
