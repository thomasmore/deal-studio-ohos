// Process-local. EntryAbility sets this only for trusted native launches.
let arm: string = ''

export const RECORD_BENCH_PROMPT_FILE: string = 'record-bench-needs-only.txt'

export function setRecordBench(value: string): void {
  arm = value === 'B' || value === 'C' ? value : ''
}

export function recordBenchArm(): string { return arm }

export function recordLayoutsEnabled(): boolean { return arm === 'C' }
