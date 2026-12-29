/** Reads a bundled rawfile as UTF-8 text. */
import { resourceManager } from '@kit.LocalizationKit'
import { util } from '@kit.ArkTS'

export async function loadRawfileText(mgr: resourceManager.ResourceManager, name: string): Promise<string> {
  try {
    let data = await mgr.getRawFileContent(name)
    return util.TextDecoder.create('utf-8').decodeToString(data)
  } catch (e) {
    throw e as Error
  }
}
