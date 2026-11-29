export interface WordBox {
  text: string
  x: number
  y: number
  width: number
  height: number
}
const normalize = (value: string) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}%]/gu, '')
/** PDF and DOM boxes use fractions of their own page dimensions. */
export function compareWordGeometry(
  source: WordBox[] = [],
  application: WordBox[] = [],
) {
  const shifts: {
    text: string
    distance: number
    source: WordBox
    application: WordBox
  }[] = []
  let matched = 0
  for (const word of source) {
    const key = normalize(word.text)
    if (key.length < 2) continue
    const candidates = application.filter(
      (candidate) => normalize(candidate.text) === key,
    )
    const closest = candidates
      .map((candidate) => ({
        candidate,
        distance: Math.hypot(candidate.x - word.x, candidate.y - word.y),
      }))
      .sort((a, b) => a.distance - b.distance)[0]
    if (!closest) continue
    matched++
    if (closest.distance > 0.05)
      shifts.push({
        text: word.text,
        distance: closest.distance,
        source: word,
        application: closest.candidate,
      })
  }
  const outside = application.filter(
    (word) =>
      word.x < -0.01 ||
      word.y < -0.01 ||
      word.x + word.width > 1.01 ||
      word.y + word.height > 1.01,
  )
  return {
    status: source.length && application.length ? 'measured' : 'unverified',
    matchedWords: matched,
    positionTolerance: 0.05,
    shiftedWords: shifts.slice(0, 40),
    outsidePage: outside.slice(0, 40),
  }
}
export function parsePdfWordBoxes(xml: string): WordBox[] {
  const page = /<page\b[^>]*\bwidth="([\d.]+)"[^>]*\bheight="([\d.]+)"/.exec(
    xml,
  )
  if (!page) return []
  const width = Number(page[1]),
    height = Number(page[2])
  if (!(width > 0 && height > 0)) return []
  const decode = (value: string) =>
    value.replace(
      /&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
      (_, entity: string) =>
        entity.startsWith('#x')
          ? String.fromCodePoint(Number.parseInt(entity.slice(2), 16))
          : entity.startsWith('#')
            ? String.fromCodePoint(Number(entity.slice(1)))
            : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[entity] ??
              ''),
    )
  return [
    ...xml.matchAll(
      /<word\s+xMin="([\d.-]+)"\s+yMin="([\d.-]+)"\s+xMax="([\d.-]+)"\s+yMax="([\d.-]+)"[^>]*>([\s\S]*?)<\/word>/g,
    ),
  ]
    .slice(0, 2000)
    .map((match) => ({
      text: decode(match[5]!),
      x: Number(match[1]) / width,
      y: Number(match[2]) / height,
      width: (Number(match[3]) - Number(match[1])) / width,
      height: (Number(match[4]) - Number(match[2])) / height,
    }))
}
export function fontComparison(declared: string[], pdfFonts: string) {
  const requested = [
    ...new Set(
      declared.map((family) =>
        family.split(',')[0]!.replace(/["']/g, '').trim(),
      ),
    ),
  ]
  const rendered = pdfFonts
    .split('\n')
    .slice(2)
    .map(
      (line) =>
        line
          .trim()
          .split(/\s+/)[0]
          ?.replace(/^[A-Z]{6}\+/, '') ?? '',
    )
    .filter(Boolean)
  const unmatched = requested.filter(
    (family) =>
      !rendered.some((value) => normalize(value).includes(normalize(family))),
  )
  return {
    browserDeclaredFamilies: declared,
    applicationPdfFonts: pdfFonts,
    requestedPrimaryFamilies: requested,
    renderedFamilies: rendered,
    possibleSubstitutions: unmatched,
    substitutionStatus: 'requires-review',
  }
}
