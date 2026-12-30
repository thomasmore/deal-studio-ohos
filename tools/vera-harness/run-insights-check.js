'use strict'
// Exercise the real session selection and pricing helpers without loading ArkUI on the host.
const assert = require('node:assert/strict')
const {test} = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require(process.env.VERA_TYPESCRIPT_PATH || 'typescript')
const ets = path.join(__dirname,'../../entry/src/main/ets')
const source = fs.readFileSync(path.join(ets,'components/RunInsights.ets'),'utf8')
const page = fs.readFileSync(path.join(ets,'pages/GeneratePage.ets'),'utf8')
const helpers = source.slice(source.indexOf('function measured('),source.indexOf('@Component'))
const fields = source.slice(source.indexOf('export struct RunInsights'),source.indexOf('@LocalBuilder'))
  .replace('export struct','class').replace(/@(Prop|State) /g,'')
const selection = page.slice(page.indexOf('  private selectMetricRequest('),page.indexOf('  @Builder\n  requestInsights('))
const elapsed = page.slice(page.indexOf('  private stageElapsedLabel('),page.indexOf('  /** The header is measured wall time'))
const js = ts.transpileModule(helpers + fields + '\n}\nclass Page {\n' + selection + elapsed + '\n}',
  {compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText
const {RunInsights,Page,runCost,costLabel,dollars,outcome,routeNote} = new Function('Edge',
  js+'\nreturn {RunInsights,Page,runCost,costLabel,dollars,outcome,routeNote}')({Top:'top'})
const run = (route,elapsedMs,estimatedUsd,costKnown,...prices) => ({
  elapsedMs,estimatedUsd,compiled:route!=='Failed' && route!=='Cancelled',
  verdict:'Run ended.',breakdown:{route,reason:'',costKnown,groups:prices.map(usd=>({usd}))}
})

test('AI usage is included once, not again via the legacy cost field',()=>{
  const ui = new RunInsights()
  const first = run('Assembled',3000,0.3,true,0.2,0.1,-1)
  const second = run('Structural edit',450,0.04,true,0.04,-1)
  const failed = run('Failed',210,-1,false,-1)
  ui.history=[first,second,failed]
  assert.equal(ui.sessionTime(),3660)
  assert.equal(dollars(ui.sessionCost()),'$0.340')
  assert.equal(ui.missingCosts(),1)
  assert.equal(costLabel(false,ui.sessionCost()),'Priced subtotal')
  assert.equal(dollars(runCost(failed)),'Unknown')
  assert.equal(dollars(0),'$0')
  assert.equal(dollars(0.0000001),'<$0.00001')
  assert.equal(outcome(failed),'Not built')
  assert.equal(outcome(run('Cancelled',40,-1,false)),'Cancelled')
})

test('latest is the default; selecting a past request opens its own usage and returning resets it',()=>{
  const ui = new RunInsights()
  const controller = new Page()
  const scrolls = []
  ui.history=Object.freeze([run('Failed',2000,-1,false,-1),run('Source edit',500,0.01,true,0.01)])
  Object.assign(controller,{metricHistory:ui.history,metricSelection:-1,metricUsageOpen:false,hasResult:()=>true,
    metricScroll:{scrollEdge:edge=>scrolls.push(edge)}})
  const pick = i => {
    controller.selectMetricRequest(i)
    ui.selected = controller.metricSelection
    ui.usageOpen = controller.metricUsageOpen
  }
  assert.deepEqual(ui.historyIndices(),[1,0])
  assert.equal(ui.currentRun(),ui.history[1])
  pick(0)
  assert.equal(ui.currentRun(),ui.history[0])
  assert.equal(ui.currentRun().breakdown.groups[0].usd,-1)
  assert.equal(ui.usageOpen,true)
  assert.equal(ui.sessionTime(),2500)
  assert.equal(outcome(ui.currentRun()),'Not built')
  pick(ui.history.length-1)
  assert.equal(ui.selected,-1)
  assert.equal(ui.usageOpen,false)
  assert.equal(ui.currentRun(),ui.history[1])
  assert.deepEqual(scrolls,['top','top'])
})

test('no-result history uses the thread scroller and retains the cancelled outcome',()=>{
  const controller = new Page()
  const scrolls = []
  Object.assign(controller,{metricHistory:[run('Failed',100,-1,false),run('Cancelled',40,-1,false)],metricSelection:-1,
    hasResult:()=>false,scroller:{scrollEdge:edge=>scrolls.push(edge)}})
  controller.selectMetricRequest(0)
  assert.equal(controller.metricUsageOpen,true)
  controller.selectMetricRequest(1)
  assert.equal(controller.metricSelection,-1)
  assert.equal(controller.metricUsageOpen,false)
  assert.equal(outcome(controller.metricHistory[1]),'Cancelled')
  assert.deepEqual(scrolls,['top','top'])
})

test('the partial preview is not conditional on the selected history entry',()=>{
  const start = page.indexOf('  failedCard() {')
  assert.ok(start >= 0)
  const card = page.slice(start,page.indexOf('\n  }',start))
  assert.match(card,/\n      if \(this\.previewVbc2\.length > 0 && !this\.hasResult\(\)\) \{\n        Text\(this\.previewNote\)[^\n]*\n        VeraPreview\(\{ previewOnly: true, vbc2: this\.previewVbc2, embedded: true \}\)/)
})

test('timing headline only uses measured wall time for the matching completed request',()=>{
  const controller = new Page()
  Object.assign(controller,{metricHistory:[],metricHistoryAtStart:0,stages:[{ms:700},{ms:800}],formatMs:ms=>ms+'ms'})
  assert.equal(controller.stageElapsedLabel(),'')
  controller.metricHistory.push(run('Written',1250,0.02,true))
  assert.equal(controller.stageElapsedLabel(),'1250ms')
  controller.metricHistoryAtStart = 1
  assert.equal(controller.stageElapsedLabel(),'')
  controller.metricHistory.push(run('Cancelled',0,-1,false))
  assert.equal(controller.stageElapsedLabel(),'0ms')
})

test('recorded reasons take priority over route descriptions and failed verdicts remain available',()=>{
  const assembled = run('Assembled',100,-1,false)
  assert.match(routeNote(assembled),/reusable parts/)
  assembled.breakdown.reason = 'Used a matching layout.'
  assert.equal(routeNote(assembled),'Used a matching layout.')
  const failed = run('Failed',100,-1,false)
  assert.equal(routeNote(failed),failed.verdict)
})
