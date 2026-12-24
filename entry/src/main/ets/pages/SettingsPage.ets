import { settings, SELECTOR_TYPESAFE, SELECTOR_LLM, SELECTOR_LOCAL } from '../vera/SettingsStore'
import { localJev } from '../vera/harness/model/decision/LocalJev'
import { modelSupportNote } from '../vera/VeraEmbeddings'
import { localModelRuntime } from '../vera/harness/model/local/LocalModel'
import { localModelConfig } from '../vera/harness/model/local/LocalModelConfig'
import { startUsbNet, stopUsbNet, readUsbNetStatus, usbNetIsOn } from '../vera/UsbNet'
import { AppRouteParams } from '../vera/AppNavigation'
import { app, TonalButton, QuietButton } from '../components/AppStyle'

/**
 * Settings, from any screen's gear (SettingsEntry.ets), in the order a screen is made: 1 Plan (always the cloud model),
 * 2 Blocks (who answers Jev's picks), 3 Writer (the cloud, or the model on the phone); then the USB network. Everything here is kept in SettingsStore or asked of the system, so a screen under it reads it again when it
 * is shown; nothing is handed back.
 */
const SWITCH_USB: string = 'usb'
const PLAN_CLOUD: string = 'plan-cloud'
const WRITER_CLOUD: string = 'writer-cloud'
const WRITER_LOCAL: string = 'writer-local'
const KEY_CLOUD: string = 'cloud'
const KEY_TYPESAFE: string = 'typesafe'
const KEY_EXA: string = 'exa'

@Component
export struct SettingsPage {
  params: AppRouteParams = new AppRouteParams()
  @Consume('navPathStack') pathStack: NavPathStack

  @State model: string = ''
  @State selector: string = SELECTOR_TYPESAFE
  @State localSelectorNote: string = ''
  @State usbNetStatus: string = 'off'
  @State localOn: boolean = false
  @State localStatus: string = ''
  @State railHeight: number = 0
  /** The info popup open now ('steps'), or ''. */
  @State info: string = ''
  private filesDir: string = ''
  private usbNetTimer: number = -1

  aboutToAppear(): void {
    let context = this.getUIContext().getHostContext()
    if (context === undefined) { throw new Error('Settings host context is unavailable') }
    this.filesDir = context.filesDir
    settings.init(this.filesDir)
    this.reload()
  }

  aboutToDisappear(): void { this.stopPoll() }

  private reload(): void {
    this.model = settings.getCloudModel()
    this.selector = settings.getSelectorMode()
    this.localSelectorNote = settings.useLocalSelector() ? localJev.statusNote() : ''
    this.usbNetStatus = readUsbNetStatus(this.filesDir)
    this.localOn = settings.useLocalModel()
    this.localStatus = localModelRuntime.status()
  }

  /** The VPN's state is read once a second while the page is in view: it changes in another process. */
  private startPoll(): void {
    if (this.usbNetTimer >= 0) { return }
    this.usbNetStatus = readUsbNetStatus(this.filesDir)
    this.usbNetTimer = setInterval(() => {
      this.usbNetStatus = readUsbNetStatus(this.filesDir)
      this.localSelectorNote = settings.useLocalSelector() ? localJev.statusNote() : ''
      this.localStatus = localModelRuntime.status()
    }, 1000)
  }

  private stopPoll(): void {
    if (this.usbNetTimer < 0) { return }
    clearInterval(this.usbNetTimer)
    this.usbNetTimer = -1
  }

  private pickModel(index: number): void {
    settings.applyModelCandidate(index)
    this.model = settings.getCloudModel()
  }

  private pickSelector(mode: string): void {
    settings.setSelectorMode(mode)
    this.selector = settings.getSelectorMode()
    if (mode === SELECTOR_LOCAL) { localJev.prepare() }
    this.localSelectorNote = settings.useLocalSelector() ? localJev.statusNote() : ''
  }

  /** A Blocks option's title: the model that answers. The one on the phone says its name only once it has loaded. */
  private selectorTitle(mode: string): string {
    if (mode === SELECTOR_TYPESAFE) { return 'jev-latest' }
    if (mode === SELECTOR_LLM) { return settings.getCloudModel() }
    let model = localJev.modelName()
    return model.length > 0 ? model : 'Local Jev model'
  }

  /** Where it runs, then what is wrong or what it is doing: 'Cloud · TypeSafe', 'On the phone · Experimental · loading'. */
  private selectorDetail(mode: string): string {
    if (mode === SELECTOR_TYPESAFE) { return 'Cloud \u00B7 TypeSafe' + (settings.hasSelectorKey() ? '' : ' \u00B7 needs the TypeSafe key') }
    if (mode === SELECTOR_LLM) { return this.cloudLine() }
    return 'On the phone \u00B7 Experimental \u00B7 ' + (this.localSelectorNote.length > 0 ? this.localSelectorNote : localJev.statusNote())
  }

  /** 'Cloud · DeepSeek', for any option the cloud model answers. */
  private cloudLine(): string {
    return 'Cloud \u00B7 ' + settings.providerLabel(false) + (settings.hasCloudKey() ? '' : ' \u00B7 needs the cloud key')
  }

  /** The chosen picker cannot answer: its key is missing. */
  private selectorBlocked(mode: string): boolean {
    if (mode === SELECTOR_TYPESAFE) { return !settings.hasSelectorKey() }
    return mode === SELECTOR_LLM && !settings.hasCloudKey()
  }

  /** On: every model request but a new screen's plan is answered on the phone; the first time, the model is downloaded. Off: its memory is let go. */
  private toggleLocalModel(): void {
    settings.setLocalModel(!this.localOn)
    this.reload()
    if (!this.localOn) { localModelRuntime.release((): boolean => settings.useLocalModel()) }
    if (this.localOn && !localModelRuntime.present()) {
      let context = this.getUIContext().getHostContext()
      if (context !== undefined) {
        localModelRuntime.download(context, (status: string): void => { this.localStatus = status })
      }
    }
  }

  /**
   * Where the writer's local model runs, then what it is doing: before the first use, the download that choosing it starts;
   * then the download or the load.
   */
  private localLine(): string {
    if (localModelConfig.release.name.length === 0) { return 'No local model: ' + localModelConfig.error() }
    let present = localModelRuntime.present()
    if (!this.localOn) { return 'On the phone' + (present ? '' : ' \u00B7 ' + localModelRuntime.size() + ' download') }
    let status = this.localStatus.length > 0 ? this.localStatus : (present ? '' : 'Not downloaded yet')
    return 'On the phone' + (status.length > 0 ? ' \u00B7 ' + status : '')
  }

  private async toggleUsbNet(): Promise<void> {
    try {
      if (usbNetIsOn(this.usbNetStatus)) {
        await stopUsbNet(this.filesDir)
      } else {
        await startUsbNet(this.filesDir)
      }
      this.usbNetStatus = readUsbNetStatus(this.filesDir)
    } catch (e) {
      this.usbNetStatus = 'failed: ' + (e as Error).message
    }
  }

  /** '…abcd', the end of a masked key (SettingsStore.maskKey): the only part of a key shown here. */
  private keyEnd(masked: string): string {
    let dots = masked.lastIndexOf('...')
    return '\u2026' + (dots >= 0 ? masked.substring(dots + 3) : masked)
  }

  private modelLabels(): string[] {
    let labels: string[] = []
    for (let i = 0; i < settings.modelCandidateCount(); i++) { labels.push(settings.modelCandidateLabel(i)) }
    return labels
  }

  build() {
    NavDestination() {
      Scroll() {
        Column({ space: 16 }) {
          if (!settings.hasCloudKey()) { this.noKeyBanner() }

          // In the order a screen is made: the plan, the blocks for it, the code. Each step says who does it now.
          this.section('How an app is made', 'steps')
          Column() {
            // The rail joining the numbers, behind all three steps: as tall as steps 1 and 2, measured, so it runs from
            // step 1's number to step 3's and no further. A height in percent would take the scroll's, not theirs.
            Stack({ alignContent: Alignment.TopStart }) {
              Column().width(1.5).height(this.railHeight).margin({ left: 11.25, top: 14 }).backgroundColor(app.lineSoft)
              Column() {
                Column() {
                  this.step(1)
                  this.step(2)
                }
                .width('100%')
                .onAreaChange((_old: Area, now: Area) => { this.railHeight = Number(now.height) })
                this.step(3)
              }
              .width('100%')
            }
            .width('100%')
          }
          .width('100%')

          // Every key on the phone, once: the steps above only say when one they need is missing.
          this.section('Keys', '')
          Column() {
            ForEach([KEY_CLOUD, KEY_TYPESAFE, KEY_EXA], (which: string, index: number) => {
              if (index > 0) { Divider().color(app.secondaryFill) }
              this.keyRow(which)
            }, (which: string) => which)
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 5, bottom: 5 })
          .backgroundColor(app.surface)
          .borderRadius(14)

          this.section('Developer', '')
          Column() {
            this.switchRow(SWITCH_USB)
          }
          .width('100%')
          .padding(14)
          .backgroundColor(app.surface)
          .borderRadius(14)

          if (settings.hasApiKey() && modelSupportNote().length > 0) {
            Text(modelSupportNote()).fontSize(12).fontColor(app.inkMuted).width('100%')
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 8, bottom: 24 })
      }
      .width('100%')
      .height('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
    }
    .title('Settings')
    .backgroundColor(app.background)
    .onShown(() => { this.reload(); this.startPoll() })
    .onHidden(() => { this.stopPoll() })
  }

  /** Nothing new can be made without the cloud key, so this comes first, with the command that gives it. */
  @Builder
  noKeyBanner() {
    Column({ space: 8 }) {
      Text('No cloud key').fontSize(15).fontWeight(FontWeight.Bold).fontColor(app.warningInk)
      Text('Without it no new app can be made. Start the app once from the computer with:')
        .fontSize(13).fontColor(app.inkStrong)
      Text('hdc shell aa start -a EntryAbility -b com.vera.probe.dyn --ps deepseekKey <key>')
        .fontSize(12).fontFamily('monospace').fontColor(app.inkStrong).width('100%')
        .padding(10).backgroundColor(app.surface).borderRadius(10).copyOption(CopyOptions.LocalDevice)
      Text('Another provider: --ps cloudKey <key> --ps apiBase <url> --ps apiModel <model>')
        .fontSize(12).fontColor(app.inkMuted).copyOption(CopyOptions.LocalDevice)
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding(14)
    .backgroundColor(app.warningFill)
    .borderRadius(14)
  }

  private stepTitle(n: number): string { return n === 1 ? 'Plan' : (n === 2 ? 'Blocks' : 'Writer') }

  /** Step n cannot run: a key it needs is missing, or the phone's model it is given to is (local-model.json refused). */
  private stepBlocked(n: number): boolean {
    if (n === 1) { return !settings.hasCloudKey() }
    if (n === 2) { return this.selectorBlocked(this.selector) }
    return this.localOn ? localModelConfig.release.name.length === 0 : !settings.hasCloudKey()
  }

  /** A fixed dot: its colour never changes while it is shown. */
  @Builder
  dot(color: string) {
    Column().width(8).height(8).borderRadius(4).backgroundColor(color)
  }

  /**
   * One numbered step: its number, and a card with what it does and who does it: a line for the plan, a choice for the
   * blocks and the writer. It is given its number only and reads the rest here: a builder's arguments are copied when it
   * is built (see switchRow).
   */
  @Builder
  step(n: number) {
    Row({ space: 10 }) {
      Text(n.toString()).fontSize(13).fontWeight(FontWeight.Medium)
        .fontColor(this.stepBlocked(n) ? app.warningInk : app.inkSoft)
        .width(24).height(24).borderRadius(12).textAlign(TextAlign.Center).margin({ top: 14 })
        .backgroundColor(this.stepBlocked(n) ? app.warningFill : app.secondaryFill)

      // The rows carry 9 of padding each side, so the card adds less below and under the title: the same space all round.
      Column({ space: 2 }) {
        Text(this.stepTitle(n)).fontSize(17).fontWeight(FontWeight.Bold).fontColor(app.inkStrong)
        if (n === 1) { this.planBody() }
        if (n === 2) { this.blocksBody() }
        if (n === 3) { this.writerBody() }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 14, right: 14, top: 14, bottom: 5 })
      .backgroundColor(app.surface)
      .borderRadius(14)
      .margin({ bottom: n < 3 ? 12 : 0 })
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
  }

  private hasKey(which: string): boolean {
    if (which === KEY_CLOUD) { return settings.hasCloudKey() }
    return which === KEY_TYPESAFE ? settings.hasSelectorKey() : settings.hasExaKey()
  }

  private maskedKey(which: string): string {
    if (which === KEY_CLOUD) { return settings.maskedKey() }
    return which === KEY_TYPESAFE ? settings.maskedSelectorKey() : settings.maskedExaKey()
  }

  private keyTitle(which: string): string {
    if (which === KEY_CLOUD) { return settings.providerLabel(false) }
    return which === KEY_TYPESAFE ? 'TypeSafe' : 'Exa'
  }

  /** Without the key, the launch parameter that gives it; what each key is for is in the Keys info. */
  private keyLine(which: string): string {
    if (which === KEY_CLOUD) { return '--ps deepseekKey <key>' }
    return which === KEY_TYPESAFE ? '--ps typesafeKey <key>' : '--ps exaKey <key>'
  }

  /**
   * One key: whose, what uses it, and a dot with the end of it ('…abcd') or 'No key'. The keys are listed here once; the
   * steps above say only when one they need is missing.
   */
  @Builder
  keyRow(which: string) {
    Row({ space: 12 }) {
      Column({ space: 2 }) {
        Text(this.keyTitle(which)).fontSize(15).fontColor(app.inkStrong)
        if (!this.hasKey(which)) { Text(this.keyLine(which)).fontSize(12).fontColor(app.warningInk) }
      }
      .alignItems(HorizontalAlign.Start).layoutWeight(1)
      Row({ space: 6 }) {
        this.dot(this.hasKey(which) ? app.success : app.warning)
        // One width for every tail, so that the dots stand in a column.
        Text(this.hasKey(which) ? this.keyEnd(this.maskedKey(which)) : 'No key').fontSize(13).width(50)
          .fontWeight(this.hasKey(which) ? FontWeight.Normal : FontWeight.Medium)
          .fontColor(this.hasKey(which) ? app.inkMuted : app.warningInk)
      }
    }
    .width('100%').padding({ top: 9, bottom: 9 })
  }

  @Builder
  planBody() {
    // A choice of one, drawn like the others so that the three steps read alike: the plan is always the cloud's.
    Column() {
      this.choiceRow(PLAN_CLOUD)
    }
    .width('100%')
    // The dashscope models share one key and base URL, so the choice is the model name alone.
    if (settings.isDashscopeProvider() && settings.hasCloudKey()) {
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(this.modelLabels(), (label: string, index: number) => {
          Button(label)
            .attributeModifier(settings.modelCandidateModel(index) === this.model ? new TonalButton() : new QuietButton())
            .fontSize(13).height(32).margin({ right: 8, bottom: 8 })
            .onClick(() => { this.pickModel(index) })
        }, (label: string, index: number) => label + index.toString())
      }
      .width('100%')
    }
  }

  @Builder
  blocksBody() {
    Column() {
      ForEach([SELECTOR_TYPESAFE, SELECTOR_LLM, SELECTOR_LOCAL], (mode: string, index: number) => {
        if (index > 0) { Divider().color(app.secondaryFill) }
        this.choiceRow(mode)
      }, (mode: string) => mode)
    }
    .width('100%')
  }

  @Builder
  writerBody() {
    Column() {
      ForEach([WRITER_CLOUD, WRITER_LOCAL], (id: string, index: number) => {
        if (index > 0) { Divider().color(app.secondaryFill) }
        this.choiceRow(id)
      }, (id: string) => id)
    }
    .width('100%')
  }

  private usbNetLine(): string {
    if (this.usbNetStatus === 'off') { return '' }
    if (this.usbNetStatus === 'starting') { return 'Starting; allow the VPN if the phone asks' }
    return this.usbNetStatus
  }

  /** A section's label, with its info when it has one. */
  @Builder
  section(text: string, info: string) {
    Row({ space: 6 }) {
      Text(text).fontSize(13).fontWeight(FontWeight.Medium).fontColor(app.inkMuted)
      if (info.length > 0) { this.infoButton(info) }
    }
    .width('100%').padding({ left: 4 })
  }

  /** One line of the steps' info: the step in bold, then what it does. */
  @Builder
  infoLine(head: string, body: string) {
    Text() {
      Span(head).fontWeight(FontWeight.Bold)
      Span(body)
    }
    .fontSize(14).fontColor(app.inkStrong).width('100%')
  }

  /** What the three steps are for, kept out of the page so that it reads at a glance; one line each. */
  @Builder
  stepsInfo() {
    Column({ space: 8 }) {
      this.infoLine('1 Plan: ', 'decides what a new app needs. Always the cloud; edits skip it.')
      this.infoLine('2 Blocks: ', 'Jev picks ready-made parts. Local is experimental. If the chosen one fails, nothing else is tried.')
      this.infoLine('3 Writer: ', 'writes and edits the code, answers Chat. Local needs a one-time download.')
      Text('Choices are kept after a restart.').fontSize(13).fontColor(app.inkMuted).width('100%')
    }
    .width(300)
    .padding(16)
  }

  /** A small 'i'; tapping it shows stepsInfo in a popup, and tapping again or elsewhere closes it. */
  @Builder
  infoButton(id: string) {
    Text('i').fontSize(12).fontWeight(FontWeight.Bold).fontColor(app.inkMuted).textAlign(TextAlign.Center)
      .width(18).height(18).borderRadius(9).border({ width: 1.5, color: app.inkDisabled })
      .hitTestBehavior(HitTestMode.Block)
      .responseRegion({ x: -10, y: -10, width: 38, height: 38 })
      .onClick(() => { this.info = this.info === id ? '' : id })
      .bindPopup(this.info === id, {
        builder: this.stepsInfo,
        onStateChange: (e) => { if (!e.isVisible && this.info === id) { this.info = '' } }
      })
  }

  /** A choice is the plan's one (PLAN_CLOUD), a Blocks picker (a SELECTOR_* mode) or a writer (WRITER_*). */
  private chosen(id: string): boolean {
    if (id === PLAN_CLOUD) { return true }
    if (id === WRITER_CLOUD) { return !this.localOn }
    if (id === WRITER_LOCAL) { return this.localOn }
    return this.selector === id
  }

  private choiceTitle(id: string): string {
    if (id === WRITER_CLOUD || id === PLAN_CLOUD) { return this.model }
    if (id === WRITER_LOCAL) { return localModelConfig.release.name.length > 0 ? localModelConfig.release.label : 'Local model' }
    return this.selectorTitle(id)
  }

  private choiceDetail(id: string): string {
    if (id === WRITER_CLOUD || id === PLAN_CLOUD) { return this.cloudLine() }
    if (id === WRITER_LOCAL) { return this.localLine() }
    return this.selectorDetail(id)
  }

  private choiceBlocked(id: string): boolean {
    if (id === WRITER_CLOUD || id === PLAN_CLOUD) { return !settings.hasCloudKey() }
    if (id === WRITER_LOCAL) { return localModelConfig.release.name.length === 0 }
    return this.selectorBlocked(id)
  }

  private choose(id: string): void {
    if (id === PLAN_CLOUD) { return }
    if (id === WRITER_CLOUD || id === WRITER_LOCAL) {
      // With no model to run (local-model.json refused), the phone cannot be made the writer; it can still be left.
      if (id === WRITER_LOCAL && localModelConfig.release.name.length === 0) { return }
      if ((id === WRITER_LOCAL) !== this.localOn) { this.toggleLocalModel() }
      return
    }
    this.pickSelector(id)
  }

  /** One row of a choice (Blocks or Writer): a ring with a dot, its name, and what it is and how it is. */
  @Builder
  choiceRow(id: string) {
    Row({ space: 12 }) {
      // A ring with a dot, not the system Radio's filled check: the check was the loudest mark on the page. The plan's
      // one option is grey: it is fixed, and blue would say it could be changed.
      Stack() {
        if (this.chosen(id)) {
          Column().width(10).height(10).borderRadius(5).backgroundColor(id === PLAN_CLOUD ? app.inkMuted : app.primary)
        }
      }
      .width(20).height(20).borderRadius(10)
      .border({ width: 2, color: this.chosen(id) && id !== PLAN_CLOUD ? app.primary : app.inkDisabled })
      Column({ space: 2 }) {
        Text(this.choiceTitle(id)).fontSize(15).fontColor(app.inkStrong)
        if (this.choiceDetail(id).length > 0) {
          Text(this.choiceDetail(id)).fontSize(12)
            .fontColor(this.choiceBlocked(id) ? app.warningInk : app.inkMuted)
        }
      }
      .alignItems(HorizontalAlign.Start).layoutWeight(1)
    }
    .width('100%').padding({ top: 9, bottom: 9 })
    .onClick(() => { this.choose(id) })
  }

  private switchOn(which: string): boolean {
    return usbNetIsOn(this.usbNetStatus)
  }

  private flip(which: string): void {
    this.toggleUsbNet()
  }

  private switchTitle(which: string): string { return 'USB network' }

  private switchLine(which: string): string {
    return this.usbNetLine()
  }

  /**
   * One switch. It is named, not given its state: a builder's arguments are copied when it is built, so a state passed in
   * would leave the switch where it was drawn first; read here, it follows the state.
   */
  @Builder
  switchRow(which: string) {
    Row({ space: 12 }) {
      Column({ space: 2 }) {
        Text(this.switchTitle(which)).fontSize(16).fontColor(app.inkStrong)
        if (this.switchLine(which).length > 0) {
          Text(this.switchLine(which)).fontSize(12).fontColor(app.inkMuted)
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
      Toggle({ type: ToggleType.Switch, isOn: this.switchOn(which) })
        .hitTestBehavior(HitTestMode.None)
    }
    .width('100%')
    .onClick(() => { this.flip(which) })
  }
}
