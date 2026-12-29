import { languageWith } from '../CatalogueLanguage'
import { repairPrompt } from '../../../VeraRepair'
import { PASSTHROUGH_RULE } from '../../../LocalPassthrough'
import { SCENE_GUIDE } from '../../../agent/AgentScene'
import type {
  ProgramEditRequest, ProgramRepairRequest, ProgramRewriteRequest, SurfaceRequest
} from '../../routing/CodeRequestRouter'

/** The components a full-canvas program is shown: the surface, the frame around it, and a few controls for outside it. */
const SURFACE_COMPONENTS: string[] = ['AppTheme', 'Surface', 'Column', 'Row', 'Text', 'Header', 'Button', 'ActionBar']

/** The components a 3D program is shown: the world, the frame around it, and the few controls and texts beside it. */
export const WORLD_COMPONENTS: string[] = ['AppTheme', 'World', 'Column', 'Row', 'Text', 'Header', 'Button', 'ActionBar']

/**
 * The language for writing a full-canvas program: the generation prompt with its catalogue replaced by the surface's
 * components and std/gfx, and its advice on composing screens of sections replaced by the surface guide and example.
 * `language` is the generation prompt as a host holds it, with the catalogue spliced in or not.
 */
export function surfaceLanguage(language: string, guide: string): string {
  return languageWith(language, SURFACE_COMPONENTS, guide)
}

/** The language for writing a 3D program: the World's components and std/scene, with the world guide and its example. */
export function worldLanguage(language: string, guide: string): string {
  return languageWith(language, WORLD_COMPONENTS, guide)
}

/** For a scene: in a whole program the section's __PASSTHROUGH__ has been written out, so the guide is read with that. */
export const SCENE_IN_PROGRAM: string = '\nThe scene below is already part of a whole program: where the guide says to return only ' +
  'the fields a handler changes with __PASSTHROUGH__, this program writes every field out; keep doing that. A setting the ' +
  'change adds that the scene settles from (a new kind of bet, a choice) is copied into the scene\'s own fields when the ' +
  'motion starts, beside the ones already copied there, and settled from that copy: the form may change while it moves.\n'

export function usesOnly(source: string, kinds: string[]): boolean {
  let found = source.match(new RegExp('ui\\.([A-Z][A-Za-z]*)\\(', 'g'))
  if (found === null) { return true }
  for (let call of found) {
    if (kinds.indexOf(call.substring(3, call.length - 1)) < 0) { return false }
  }
  return true
}

const PROGRAM_EDIT_RULES: string = 'Make the change asked for, and nothing else: keep every other behaviour, the look, and the ' +
  'names and types of the state fields that stay. Answer with edits, not the whole program. Write one block per change:\n' +
  '<<<<<<< SEARCH\n' +
  'lines copied exactly from the program\n' +
  '=======\n' +
  'the lines that replace them\n' +
  '>>>>>>> REPLACE\n' +
  'Each SEARCH part must match exactly one place in the program: copy whole lines, with enough of them to be unique. ' +
  'A new field of AppState is added to the class, to init() and to every object literal that builds an AppState. ' +
  'Write nothing outside the blocks. Only when most of the program has to change, answer with the whole program instead. ' +
  'If the change cannot be made on this phone at all -- it needs a live camera picture, the person\'s location, a sound or ' +
  'notification while the app is closed, data the phone does not give the app -- answer only <cannot>one short sentence for ' +
  'the person, in plain words about their phone and its apps: what this app cannot do, and why, and what it does instead if ' +
  'anything; never mention the language, the program or code</cannot>, and change nothing. Never fake it.'

export function programEditSystem(request: ProgramEditRequest): string {
  return request.plain ? request.language :
    (request.world ? (usesOnly(request.source, WORLD_COMPONENTS) ? worldLanguage(request.language, request.worldGuide) : request.language + '\n\n' + request.worldGuide) :
    (request.game ? surfaceLanguage(request.language, request.guide) : request.language + SCENE_GUIDE + SCENE_IN_PROGRAM))
}

export function programEditUser(source: string, prompt: string, change: string, collapse: boolean = false): string {
  let user = 'The program:\n' + source + '\n\nIt was made for: ' + prompt + '\n\nThe change asked for now: ' + change +
    '\n\n' + PROGRAM_EDIT_RULES
  if (collapse) {
    user = user.replace('A new field of AppState is added to the class, to init() and to every object literal that builds an AppState.', PASSTHROUGH_RULE)
  }
  return user
}

export function programRepairSystem(request: ProgramRepairRequest): string {
  let editContext = request.editContext
  if (request.languageStyle === 'edit' && editContext !== null) {
    return editContext.plain ? editContext.language :
      (editContext.world ? (usesOnly(editContext.source, WORLD_COMPONENTS) ? worldLanguage(editContext.language, editContext.worldGuide) :
        editContext.language + '\n\n' + editContext.worldGuide) :
      (editContext.game ? surfaceLanguage(editContext.language, editContext.guide) : editContext.language + SCENE_GUIDE + SCENE_IN_PROGRAM))
  }
  return request.languageStyle === 'surface' ? surfaceLanguage(request.language, request.guide) :
    (request.languageStyle === 'scene' ? request.language + SCENE_GUIDE + SCENE_IN_PROGRAM : request.language)
}

export function programRepairUser(source: string, prompt: string, problem: string): string {
  return 'The program:\n' + source + '\n\n' + repairPrompt('Request: ' + prompt, problem, true, source)
}

export function programRewriteUser(source: string, prompt: string, change: string, phone: string): string {
  return 'The program:\n' + source + '\n\nIt was made for: ' + prompt + '\n\nThe change asked for now: ' + change +
    (phone.length > 0 ? '\n\nPhone functions found (the only targets the program may call besides those it calls):\n' + phone : '') +
    '\n\nEdits of this program could not make the change. Write the whole program again with the change made, and ' +
    'nothing else changed: keep every other behaviour, the look, and the names and types of the state fields that stay. Call ' +
    'only phone targets the program already calls or that are among the phone functions found. Answer with the whole program ' +
    'and nothing before or after it.'
}

export function surfaceUser(request: SurfaceRequest): string {
  let design = request.design.length > 0 ? request.design : 'None given: design the scene yourself from the request.'
  let moves = !request.world || request.travel === 'none' ? '' : request.travel === 'self' ? '\nSomething in it travels by itself (scene.path or scene.wander).' :
    request.travel === 'steered' ? '\nThe person steers something in it (scene.player).' :
    '\nSomething in it travels by itself (scene.path or scene.wander), and the person steers something (scene.player).'
  return 'Request: ' + request.prompt + '\n\nDesign (' + request.title + '):\n' + design + moves +
    '\n\nWrite the complete program for it on one ' + (request.world ? 'ui.World' : 'ui.Surface') + '. Output the source only.'
}
