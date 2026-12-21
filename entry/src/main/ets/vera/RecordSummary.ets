/** Vera view source. The group index and balances are scratch arrays, never stored alongside the rows. */
import { RecordLayout } from './RecordLayout'

// Distinct names require a linear lookup per row. Bound the worst case well below
// the VM's five million steps, including the rest of the generated screen.
export const SUMMARY_ROWS: number = 500

export function recordSummary(layout: RecordLayout, title: string, formatted: string): string[] {
  let value = layout.amount ? 'recItem.' + layout.amount : '1'
  if (layout.settle) { value = 'math.round(' + value + ' * 100)' }
  let lines = [
    'if (entryCount > ' + SUMMARY_ROWS.toString() + ') {',
    '  sections.push(ui.Section("content", "Summary unavailable", "", [ui.Text("body", "Summary supports up to ' +
      SUMMARY_ROWS.toString() + ' records. All records are still available below.")]));',
    '} else if (entryCount > 0) {',
    '  let recKeys: string[] = [];',
    '  let recSums: number[] = [];',
    '  let recTotal: number = 0;',
    '  for (let recItem: LogEntry of state.entries) {',
    '    let recKey: string = recItem.' + layout.group + ';',
    '    let recIndex: number = 0;',
    '    while (recIndex < recKeys.length() && recKeys[recIndex] !== recKey) { recIndex = recIndex + 1; }',
    '    if (recIndex === recKeys.length()) { recKeys.push(recKey); recSums.push(0); }',
    '    let recValue: number = ' + value + ';',
    '    recSums[recIndex] = recSums[recIndex] + recValue;',
    '    recTotal = recTotal + recValue;',
    '  }',
    '  let recOutput: ui.View[] = [];',
    '  let recStart: number = state.recPage;',
    '  let recEnd: number = recStart + 7;',
    '  let recCount: number = recKeys.length();',
    '  recOutput.push(ui.SectionHeader("default", ' + title + ', "", ui.numberToString(recCount)));'
  ]
  if (layout.settle) {
    // Charge a spare cent to each of the first remainder participants. Each transfer
    // clears at least one balance; both cursors advance monotonically.
    if (layout.roster) {
      lines.push('  if (' + layout.roster + ' !== recCount) {',
        '    recOutput.push(ui.Text("body", "Names entered: " + ui.numberToString(recCount) + ". Match the participant count of " + ui.numberToString(' +
          layout.roster + ') + " before settling. Enter zero for anyone who paid nothing."));',
        '  } else {')
    }
    lines.push(
      '  recOutput.push(ui.Text("body", "Include everyone, even with zero paid. Extra cents go to the first names listed."));',
      '  let recShare: number = math.floor(recTotal / recCount);',
      '  let recExtra: number = recTotal - recCount * recShare;',
      '  let recAt: number = 0;',
      '  while (recAt < recCount) {',
      '    let recDue: number = recShare;',
      '    if (recAt < recExtra) { recDue = recDue + 1; }',
      '    recSums[recAt] = recSums[recAt] - recDue;',
      '    if (recAt >= recStart && recAt < recEnd) {',
      '      recOutput.push(ui.Text("body", recKeys[recAt] + " · share " + ui.formatNumber(recDue / 100, 2) + " · balance " + ui.formatNumber(recSums[recAt] / 100, 2)));',
      '    }',
      '    recAt = recAt + 1;',
      '  }',
      '  let recFrom: number = 0;',
      '  let recTo: number = 0;',
      '  let recPayments: number = 0;',
      '  while (recFrom < recCount && recTo < recCount) {',
      '    if (recSums[recFrom] >= 0) { recFrom = recFrom + 1; } else {',
      '      if (recSums[recTo] <= 0) { recTo = recTo + 1; } else {',
      '        let recPay: number = math.min(-recSums[recFrom], recSums[recTo]);',
      '        recSums[recFrom] = recSums[recFrom] + recPay;',
      '        recSums[recTo] = recSums[recTo] - recPay;',
      '        if (recPayments >= recStart && recPayments < recEnd) {',
      '          recOutput.push(ui.Text("body", recKeys[recFrom] + " pays " + recKeys[recTo] + " " + ui.formatNumber(recPay / 100, 2)));',
      '        }',
      '        recPayments = recPayments + 1;',
      '      }',
      '    }',
      '  }',
      '  if (recPayments === 0) { recOutput.push(ui.Text("body", "Settled")); }')
    if (layout.roster) { lines.push('  }') }
  } else {
    lines.push(
      '  let recMax: number = 0;',
      '  for (let recSum: number of recSums) { recMax = math.max(recMax, math.abs(recSum)); }',
      '  if (recMax === 0) { recMax = 1; }',
      '  while (recStart < recCount && recStart < recEnd) {',
      '    let recAmount: number = recSums[recStart];',
      '    recOutput.push(ui.Progress("default", recKeys[recStart] + " · " + ' + formatted + ', math.abs(recAmount), recMax));',
      '    recStart = recStart + 1;',
      '  }')
  }
  lines.push(
    '  if (recCount > 7) { recOutput.push(ui.ActionBar("end", [ui.Button("secondary", "Previous", "summaryPage", state.recPage - 7, state.recPage > 0), ui.Button("secondary", "Next", "summaryPage", recEnd, recEnd < recCount)])); }',
    '  sections.push(ui.Section("content", "", "", recOutput));',
    '}')
  return lines
}
