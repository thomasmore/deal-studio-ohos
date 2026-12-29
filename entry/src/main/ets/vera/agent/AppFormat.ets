/**
 * The form a whole app's contribution is answered in (APP_CONTRACT in AgentAppContract.ets), the text the cloud's writer
 * and the on-device model's system prompt (LocalPrompt.ets) share, as SectionFormat.ets holds a section's.
 *
 * It is kept apart from AgentAppContract.ets for the same reason: that file imports NeedsPlan and VeraInterpreter, and
 * NeedsPlan reaches the model layer through VeraCompose and so back to LocalPrompt. Importing it from LocalPrompt.ets
 * would close that ring. This file imports only the catalogue, which reaches neither.
 */

import { describeComponents } from '../VeraUiCatalog'

/** The form the whole app's contribution is answered in: shared by the cloud's contract and the on-device model's (LocalPrompt.ets). */
export const APP_FORMAT: string = 'Write ONE shared contribution implementing the whole planned app, not a program per screen. ' +
  'The host supplies AppState, init(), view() and exactly one AppTheme. Answer only in this existing section format:\n' +
  '<classes>\nany @jsonable record classes, named C_...\n</classes>\n' +
  '<fields>\none shared state field per line: c_name: type = initial value\n</fields>\n' +
  '<functions>\nnamed screen views, shared handlers and helpers\n</functions>\n' +
  '<view>\nif/else choosing only the active c_view_<screenId>(state), then sections.push(active);\n</view>\n'

/** How the app's contribution names what it adds and its screens: shared by the cloud's contract and the on-device model's. */
export const APP_NAMES_RULE: string = '- Every field and function starts with c_; every class with C_. Reserve c_view_ for declared screens. Each declared screen has function c_view_<screenId>(state: AppState): ui.View. ' +
  'It returns ui.Screen("<screenId>", children); for an editor of a selected record the identity may be "<screenId>:" + the stable record id. ' +
  'These functions contain no AppTheme; the host wraps only the active Screen in one AppTheme. Start on startScreen.\n'

/** How a handler keeps the shared fields it does not change: shared by the cloud's contract and the on-device model's. */
export const APP_PASSTHROUGH_RULE: string = '- A handler returns only changed fields followed by __PASSTHROUGH__ just before its closing brace: return {c_screen: "home"__PASSTHROUGH__}; ' +
  'This placeholder preserves EVERY other shared field. A helper view is pure and all screen views take the SAME AppState.\n'

/** The components a contribution may use without looking them up. */
export const APP_COMPONENTS: string = '\nScreen and BackHandler are available without discovery:\n' + describeComponents(['Screen', 'BackHandler'])

/** Same app writer for either entry point; presentation changes the shell, not state ownership. */
export const APP_COMPACT: string = '\nThis is a compact Chat widget: no header of its own; keep each active view short. '
export const APP_PAGES: string = '\nUse page navigation: push only the active named Screen. Do not add Tabs.\n'
export const APP_TABS: string = '\nUse one ui.Tabs for the planned peer views. Its labels follow screens order; its numeric selection handler maps the index to c_screen. ' +
  'Build a children array with the active c_view_<id>(state) at its index and ui.Column("default", []) at every inactive index. ' +
  'Only the selected Screen is constructed; never eagerly call inactive views. Keep one AppTheme and one active Screen. ' +
  'Use startScreen as the initial selected tab. Record-specific detail/editor flows should use pages, not peer tabs.\n' + describeComponents(['Tabs'])
