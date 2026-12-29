'use strict'
// Metadata for run-all.js. Checks are discovered from disk; this file only records
// what cannot be inferred: extra arguments, required environment, platform skips,
// and which family a check belongs to (matched by name prefix, first rule wins).

const path = require('node:path')

const root = path.resolve(__dirname, '../..')

const families = [
  ['in-process-host-', 'runtime'],
  ['preview-host-', 'runtime'],
  ['caller-snapshot-', 'runtime'],
  ['host-effects-', 'runtime'],
  ['app-actor-', 'runtime'],
  ['runtime-', 'runtime'],
  ['stage-trace-', 'runtime'],
  ['offline-baseline-', 'runtime'],
  ['state-carry-', 'runtime'],
  ['visual-', 'visual'],
  ['gfx-', 'visual'],
  ['proof-', 'visual'],
  ['surface-', 'visual'],
  ['scene-', 'visual'],
  ['motion-', 'visual'],
  ['world-', 'visual'],
  ['locomotion-', 'visual'],
  ['shapes-', 'visual'],
  ['interaction-', 'visual'],
  ['models-', 'visual'],
  ['particles-', 'visual'],
  ['texture-', 'visual'],
  ['live-widget-', 'widget'],
  ['live-form-', 'widget'],
  ['widget-', 'widget'],
  ['prompt-', 'prompt'],
  ['chat-', 'prompt'],
  ['deepseek-guard-', 'prompt'],
  ['agent-', 'agent'],
  ['align-', 'agent'],
  ['needs-', 'agent'],
  ['plan-', 'agent'],
  ['dead-', 'agent'],
  ['deadline-', 'agent'],
  ['length-feeders-', 'agent'],
  ['request-seed-', 'agent'],
  ['screen-order-', 'agent'],
  ['merge-', 'agent'],
  ['compose-', 'composition'],
  ['composition-', 'composition'],
  ['template-', 'composition'],
  ['parts-', 'composition'],
  ['section-', 'composition'],
  ['hole-', 'composition'],
  ['port-bind-', 'composition'],
  ['intent-', 'composition'],
  ['idea-deck-', 'composition'],
  ['record-', 'composition'],
  ['live-', 'live'],
  ['source-', 'live'],
  ['date-field-', 'ui'],
  ['decimals-', 'ui'],
  ['project-text-', 'ui'],
  ['ask-notify-', 'ui'],
  ['metrics-', 'ui'],
  ['calendar-sdk-', 'ui'],
  ['handler-signature-', 'compiler'],
  ['validation-', 'compiler'],
  ['smoke-', 'compiler'],
  ['stage-legacy-', 'compiler'],
]

const overrides = {
  // Report paths come from VERA_REPORT_DIR inside the per-check temp directory
  // that run-all.js creates; standalone invocations take an explicit path or
  // print the report to stdout.
  'prompt-check.js': {
    args: [root],
    family: 'prompt',
    timeout: 600000,
  },
  'chat-handoff-check.js': {
    args: [root],
    family: 'prompt',
    timeout: 600000,
  },
  'capability-check.js': {
    family: 'runtime',
  },
  'visual-check.js': {
    family: 'visual',
  },
}

module.exports = {families, overrides}
