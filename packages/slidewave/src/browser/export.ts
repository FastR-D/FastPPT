import { htmlDeckToPresentation } from '../slidev/render.js'
import type { HtmlDeckSnapshot } from '../snapshot-types.js'
import type { HtmlDeckRenderOptions } from '../slidev/render-types.js'

/** Portable object encoding. Run in a module Worker and transfer the buffer.
 * SVG fallback previews require Image/Canvas on the browser main thread.
 * Font embedding and advanced template/animation post-processing remain server features.
 */
export async function createBrowserPptx(snapshot: HtmlDeckSnapshot, options: HtmlDeckRenderOptions = {}) {
  const { presentation, warnings, objects, elementCount } = htmlDeckToPresentation(snapshot, options)
  return { buffer: await presentation.toArrayBuffer(), warnings, objects, elementCount }
}
