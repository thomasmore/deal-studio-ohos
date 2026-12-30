import { app, QuietButton } from './AppStyle'
import { MetricCard, MetricTile, MetricLine } from './MetricCard'
import { RunLogRecord } from '../vera/VeraRunLog'
import { UsageGroup } from '../vera/RunBreakdown'

const TOUCH_HEIGHT: number = 44

function measured(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

function count(value: number): string {
  return measured(value) ? value.toString() : 'Unknown'
}

function duration(ms: number): string {
  if (!measured(ms)) { return 'Unknown' }
  if (ms < 1000) { return Math.round(ms) + ' ms' }
  if (ms < 60000) { return (ms / 1000).toFixed(1) + ' s' }
  const seconds = Math.round(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  if (minutes >= 60) { return Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' m' }
  return minutes + ' m ' + (seconds % 60) + ' s'
}

function dollars(usd: number): string {
  if (!measured(usd)) { return 'Unknown' }
  if (usd === 0) { return '$0' }
  if (usd < 0.00001) { return '<$0.00001' }
  if (usd < 0.001) { return '$' + usd.toFixed(5) }
  if (usd < 0.01) { return '$' + usd.toFixed(4) }
  return '$' + usd.toFixed(3)
}

/** Use the priced amounts from the breakdown, not both those amounts and the legacy aggregate. */
function runCost(run: RunLogRecord): number {
  let usd: number = -1
  for (const group of run.breakdown.groups) {
    if (measured(group.usd)) { usd = Math.max(0, usd) + group.usd }
  }
  return usd >= 0 ? usd : run.estimatedUsd
}

function costLabel(complete: boolean, usd: number): string {
  return !complete && measured(usd) ? 'Priced subtotal' : 'Est. cost'
}

function outcome(run: RunLogRecord): string {
  if (run.breakdown.route === 'Cancelled') { return 'Cancelled' }
  return run.compiled ? 'Built' : 'Not built'
}

function route(run: RunLogRecord): string {
  return run.breakdown.route.trim().length > 0 ? run.breakdown.route : 'Unknown'
}

function routeNote(run: RunLogRecord): string {
  const reason = run.breakdown.reason.trim()
  if (reason.length > 0) { return reason }
  if (!run.compiled) { return run.verdict.trim() }
  switch (run.breakdown.route) {
    case 'Assembled': return 'Vera built the screen from reusable parts.'
    case 'Structural edit': return 'Vera applied the change to the saved layout.'
    case 'Section edit': return 'Vera changed one section of the program.'
    case 'Source edit': return 'Vera applied targeted edits to the existing program.'
    case 'Rewrite': return 'Vera wrote a new version of the program.'
    case 'Written': return 'Vera wrote the program for this request.'
    default: return ''
  }
}

function isEdit(run: RunLogRecord): boolean {
  const name = run.breakdown.route
  return name === 'Structural edit' || name === 'Section edit' || name === 'Source edit' || name === 'Rewrite'
}

function requestName(run: RunLogRecord): string {
  const prompt = run.prompt.trim()
  return prompt.length > 0 ? prompt : 'Prompt not recorded'
}

function usageCalls(group: UsageGroup): string {
  const noun = group.label === 'Tools' || group.label === 'Selector' ? 'call' : 'request'
  return count(group.calls) + ' ' + noun + (group.calls === 1 ? '' : 's')
}

function hasModelUsage(group: UsageGroup): boolean {
  return (group.label !== 'Tools' && group.label !== 'On device') || group.model.trim().length > 0 ||
    measured(group.input) || measured(group.cached) || measured(group.output)
}

/** Read-only insights for the completed runs in the current Generate session. */
@Component
export struct RunInsights {
  /** Chronological and immutable; replace the array when the session gains a run. */
  @Prop history: RunLogRecord[] = []
  /** -1 follows the latest run. Other values are chronological indices. */
  @Prop selected: number = -1
  /** Receives a chronological index, including when the latest row is tapped. */
  onSelect: (index: number) => void = (_index: number): void => {}
  @Prop historyOnly: boolean = false
  @Prop showWallTime: boolean = false
  @Prop sourceDelta: string = ''
  @Prop usageOpen: boolean = false
  onToggleUsage: () => void = (): void => {}
  @State historyOpen: boolean = false

  private currentIndex(): number {
    if (Number.isInteger(this.selected) && this.selected >= 0 && this.selected < this.history.length) {
      return this.selected
    }
    return this.history.length - 1
  }

  private currentRun(): RunLogRecord {
    return this.history[this.currentIndex()]
  }

  private historyIndices(): number[] {
    const indices: number[] = []
    for (let i: number = this.history.length - 1; i >= 0; i--) { indices.push(i) }
    return indices
  }

  private sessionTime(): number {
    let ms: number = 0
    for (const run of this.history) {
      if (!measured(run.elapsedMs)) { return -1 }
      ms += run.elapsedMs
    }
    return ms
  }

  private sessionCost(): number {
    let usd: number = -1
    for (const run of this.history) {
      const price = runCost(run)
      if (measured(price)) { usd = Math.max(0, usd) + price }
    }
    return usd
  }

  private missingCosts(): number {
    let incomplete: number = 0
    for (const run of this.history) {
      if (!run.breakdown.costKnown || !measured(runCost(run))) { incomplete++ }
    }
    return incomplete
  }

  @LocalBuilder
  summary() {
    MetricCard({ title: 'How Vera built it', value: route(this.currentRun()),
      valueColor: !this.currentRun().compiled && outcome(this.currentRun()) !== 'Cancelled' ? app.dangerInk : app.inkStrong }) {
      Text((this.currentIndex() === this.history.length - 1 ? 'Latest request' : 'Request ' + (this.currentIndex() + 1)) +
        ' · ' + outcome(this.currentRun()))
        .fontSize(11).fontColor(app.inkMuted).width('100%')
      Text(requestName(this.currentRun())).fontSize(12).fontColor(app.inkStrong).width('100%')
        .maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
      if (routeNote(this.currentRun()).length > 0) {
        Text(routeNote(this.currentRun())).fontSize(12).fontColor(app.inkSoft).width('100%')
      }
      if (this.showWallTime) {
        MetricLine({ title: 'Wall elapsed', right: duration(this.currentRun().elapsedMs), detail: 'Excludes time waiting for your answers.' })
      }
      if (isEdit(this.currentRun()) && this.currentRun().verdict.length > 0 && this.currentRun().verdict !== routeNote(this.currentRun())) {
        Text(this.currentRun().verdict).fontSize(11).fontColor(app.inkMuted).width('100%')
      }
      if (this.currentRun().breakdown.features.length > 0) {
        Column({ space: 4 }) {
          Text(isEdit(this.currentRun()) ? 'Verified changes' : 'Verified features').fontSize(11).fontColor(app.inkMuted)
          ForEach(this.currentRun().breakdown.features, (feature: string) => {
            Text(feature).fontSize(12).fontColor(app.inkStrong).width('100%')
          }, (feature: string, index: number): string => this.currentIndex() + ':' + index + ':' + feature)
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
      if (this.sourceDelta.length > 0) {
        MetricLine({ title: 'Source changes', detail: this.sourceDelta })
      }
      if (this.currentRun().breakdown.preserved) {
        MetricLine({ title: 'Existing state validated' })
      }
      MetricLine({ title: 'Model calls', right: count(this.currentRun().modelCalls),
        detail: this.currentRun().writerCalls === 0 ? 'No code writer used' :
          count(this.currentRun().writerCalls) + (this.currentRun().writerCalls === 1 ? ' code request' : ' code requests') +
          ' including repairs' })
      MetricLine({ title: costLabel(this.currentRun().breakdown.costKnown, runCost(this.currentRun())),
        right: dollars(runCost(this.currentRun())), detail: !this.currentRun().breakdown.costKnown && measured(runCost(this.currentRun())) ?
          'Some costs were not captured in this estimate.' : '' })
      this.disclosure(false, this.onToggleUsage)
      if (this.usageOpen) { this.usageDetails() }
    }
  }

  @LocalBuilder
  usageRow(group: UsageGroup) {
    Column({ space: 4 }) {
      MetricLine({ title: group.label, right: duration(group.ms),
        detail: group.label !== 'On device' || group.calls !== 0 || group.failed !== 0 ?
          usageCalls(group) + ' · ' + count(group.failed) +
          (group.label === 'Selector' ? ' failed invocations' : ' recorded errors') : '', bad: group.failed > 0 })
      if (hasModelUsage(group)) {
        Text('Model: ' + (group.model.trim().length > 0 ? group.model : 'Unknown'))
          .fontSize(11).fontColor(app.inkMuted).width('100%').wordBreak(WordBreak.BREAK_ALL)
        Row({ space: 8 }) {
          MetricTile({ label: 'Input', value: count(group.input) }).layoutWeight(1)
          MetricTile({ label: 'Cached', value: count(group.cached) }).layoutWeight(1)
          MetricTile({ label: 'Output', value: count(group.output) }).layoutWeight(1)
        }.width('100%')
      }
      if (hasModelUsage(group) || measured(group.usd)) {
        MetricLine({ title: 'Est. cost', right: dollars(group.usd) })
      } else if (group.label === 'Tools') {
        Text('No separate model token charge measured.').fontSize(11).fontColor(app.inkMuted).width('100%')
      }
      if (group.partial) {
        Text('Partial usage · recorded values only').fontSize(11).fontColor(app.inkMuted).width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @LocalBuilder
  usageDetails() {
    MetricLine({ title: 'Code output tokens', right: count(this.currentRun().breakdown.writerOutput) })
    if (this.currentRun().breakdown.groups.length === 0) {
      Text('No category usage recorded.').fontSize(11).fontColor(app.inkMuted).width('100%')
    } else {
      Text('Category times can overlap. Cached tokens are part of input, not extra tokens.')
        .fontSize(11).fontColor(app.inkMuted).width('100%')
      ForEach(this.currentRun().breakdown.groups, (group: UsageGroup, index: number) => {
        this.usageRow(group)
      }, (group: UsageGroup, index: number): string => this.currentIndex() + ':' + this.currentRun().ts + ':' + index)
    }
  }

  private disclosureOpen(history: boolean): boolean {
    return history ? this.historyOpen : this.usageOpen
  }

  private disclosureLabel(history: boolean): string {
    return (this.disclosureOpen(history) ? 'Hide' : 'Show') + (history ? ' request history' : ' usage details')
  }

  @LocalBuilder
  disclosure(history: boolean, toggle: () => void) {
    // Read observed state during each widget update, not as a snapshot passed to the builder.
    Button({ type: ButtonType.Normal }) {
      Row({ space: 8 }) {
        Text(this.disclosureLabel(history)).fontSize(12).fontWeight(FontWeight.Medium).fontColor(app.inkStrong).layoutWeight(1)
        Text(this.disclosureOpen(history) ? '▲' : '▼').fontSize(11).fontColor(app.inkMuted).accessibilityLevel('no')
      }.width('100%').padding({ top: 8, bottom: 8 })
    }.width('100%').constraintSize({ minHeight: TOUCH_HEIGHT }).backgroundColor(app.surface)
      .padding(0).accessibilityText(this.disclosureLabel(history)).onClick(toggle)
  }

  @LocalBuilder
  historyRow(index: number) {
    Button({ type: ButtonType.Normal }) {
      Column({ space: 4 }) {
        Text('Request ' + (index + 1) + (index === this.history.length - 1 ? ' · Latest' : '') +
          (index === this.currentIndex() ? ' · Selected' : ''))
          .fontSize(11).fontWeight(FontWeight.Medium).fontColor(app.inkMuted).width('100%')
        Text(requestName(this.history[index])).fontSize(12).fontColor(app.inkStrong).width('100%')
          .wordBreak(WordBreak.BREAK_ALL).maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(outcome(this.history[index]) + ' · ' + route(this.history[index]) + ' · ' + duration(this.history[index].elapsedMs))
          .fontSize(11).fontColor(this.history[index].compiled ? app.inkMuted : app.inkSoft).width('100%')
        Text(costLabel(this.history[index].breakdown.costKnown, runCost(this.history[index])) + ': ' + dollars(runCost(this.history[index])))
          .fontSize(11).fontColor(app.inkMuted).width('100%')
      }.width('92%').alignItems(HorizontalAlign.Start).padding({ top: 8, bottom: 8 })
    }.width('100%').constraintSize({ minHeight: TOUCH_HEIGHT }).padding(0).borderRadius(8)
      .backgroundColor(app.background)
      .border({ width: index === this.currentIndex() ? 1 : 0, color: app.line })
      .accessibilityText('Request ' + (index + 1) + (index === this.history.length - 1 ? ', latest' : '') +
        (index === this.currentIndex() ? ', selected' : '') + ', ' + outcome(this.history[index]) + '. ' + requestName(this.history[index]))
      .onClick(() => { this.onSelect(index) })
  }

  @LocalBuilder
  historyCard() {
    MetricCard({ title: 'Request history', value: this.history.length + (this.history.length === 1 ? ' request' : ' requests') }) {
      MetricLine({ title: 'Total wall time', right: duration(this.sessionTime()) })
      MetricLine({ title: costLabel(this.missingCosts() === 0, this.sessionCost()), right: dollars(this.sessionCost()),
        detail: this.missingCosts() > 0 ? 'Full cost not available for ' + this.missingCosts() +
          (this.missingCosts() === 1 ? ' request.' : ' requests.') : '' })
      this.disclosure(true, () => { this.historyOpen = !this.historyOpen })
      if (this.historyOpen) {
        ForEach(this.historyIndices(), (index: number) => {
          this.historyRow(index)
        }, (index: number): string => index + ':' + this.history[index].ts + ':' + this.currentIndex())
      }
    }
  }

  build() {
    Column() {
      if (this.history.length > 0) {
        if (this.historyOnly) {
          this.historyCard()
        } else {
          this.summary()
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Center)
  }
}
