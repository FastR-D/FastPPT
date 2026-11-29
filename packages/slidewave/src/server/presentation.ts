import { writeFile } from 'node:fs/promises'
import { Presentation } from '../core/presentation.js'
export { PresentationSlide as NodePresentationSlide } from '../core/presentation.js'
export type { PresentationTableCell, NativeDiagramDocument } from '../core/presentation.js'

export class NodePresentation extends Presentation {
  async save(outputPath: string): Promise<string> {
    await writeFile(outputPath, new Uint8Array(await this.toArrayBuffer()))
    return outputPath
  }
}
