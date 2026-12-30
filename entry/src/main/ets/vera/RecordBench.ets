// Process-local. EntryAbility sets this only for trusted native launches.
let arm: string = ''

export function setRecordBench(value: string): void {
  arm = value === 'D' ? value : ''
}

export function recordBenchArm(): string { return arm }
