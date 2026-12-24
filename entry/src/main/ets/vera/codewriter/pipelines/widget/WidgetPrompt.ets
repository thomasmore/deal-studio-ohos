import { languageWith } from '../CatalogueLanguage'
import { CARD_KINDS, widgetRefinementPrompt, widgetRepairNote } from '../../../VeraWidgetRefine'

export function widgetSystem(language: string): string {
  return languageWith(language, CARD_KINDS, widgetRefinementPrompt(false))
}

export function widgetInitialUser(source: string, prompt: string, change: string): string {
  return 'The program:\n' + source + '\n\nIt was made for: ' + prompt + '\n\nThe home-screen widget should show: ' + change
}

export function widgetRepairUser(source: string, prompt: string, change: string, previous: string, problem: string): string {
  return widgetInitialUser(source, prompt, change) +
    '\n\nYour previous answer:\n' + previous + '\n\nIt does not work: ' + widgetRepairNote(problem) + '\nWrite the widget again.'
}
