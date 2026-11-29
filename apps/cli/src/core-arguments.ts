import { resolve } from 'node:path'

export const CORE_COMMANDS = [
  'tools',
  'theme',
  'deck',
  'assets',
  'icons',
  'skills',
  'preview',
  'session',
  'render',
] as const

export const TOOL_COMMANDS: Record<string, string> = {
  'theme list': 'list_themes',
  'theme manifest': 'get_theme_manifest',
  'theme rules': 'get_theme_rules',
  'theme skill': 'get_theme_skill',
  'theme custom-search': 'search_theme_custom',
  'theme custom-read': 'read_theme_custom',
  'theme import': 'import_theme_from_pptx',
  'theme create': 'create_theme',
  'theme design': 'design_theme_system',
  'theme layouts': 'design_theme_layouts',
  'theme samples': 'create_theme_design_samples',
  'theme review': 'review_theme_design_samples',
  'deck read': 'read_slides',
  'deck write': 'write_slides',
  'deck format': 'format_slides',
  'deck validate': 'validate_slides',
  'deck inspect': 'inspect_slide',
  'deck overflow': 'inspect_overflow',
  'deck quality': 'inspect_quality',
  'deck report': 'get_quality_report',
  'deck export': 'export_editable_pptx',
  'assets list': 'list_assets',
  'assets svg': 'inspect_svg_asset',
  'icons list': 'list_icon_collections',
  'icons search': 'search_icons',
  'preview status': 'get_preview_status',
}
const OTHER_COMMANDS = new Set([
  'tools list',
  'tools call',
  'theme rescan',
  'skills install',
  'skills status',
  'deck list',
  'deck create',
  'deck generate',
  'preview start',
  'preview stop',
  'preview restart',
  'session status',
  'session wait',
  'preview render',
  'render install',
  'render status',
  'deck export-status',
  'deck export-review',
])

export interface CoreArguments {
  command: string
  tool?: string
  workspaceRoot: string
  input?: string
  inputFile?: string
  contentFile?: string
  parameters: Record<string, unknown>
  json: boolean
  help: boolean
  timeoutMs: number
  human: boolean
  cwd: string
  startedAt: number
}

export function isCoreCommand(argv: readonly string[]): boolean {
  return CORE_COMMANDS.some((name) => name === argv[0])
}

export function parseCoreArguments(
  argv: readonly string[],
  cwd: string,
): CoreArguments {
  const command = `${argv[0]} ${argv[1] ?? ''}`.trim()
  const result: CoreArguments = {
    command,
    workspaceRoot: cwd,
    parameters: {},
    json: false,
    help: argv.includes('--help') || argv.includes('-h'),
    timeoutMs: 900_000,
    human: false,
    cwd,
    startedAt: Date.now(),
  }
  if (result.help) return result
  if (!(command in TOOL_COMMANDS) && !OTHER_COMMANDS.has(command))
    throw new Error(`Unknown core command: ${command}`)
  let index = 2
  if (command === 'tools call') {
    const tool = argv[index++]
    if (!tool || tool.startsWith('-'))
      throw new Error('tools call requires a tool name.')
    result.tool = tool
  }
  const fields: Record<string, string> = {
    '--path': 'path',
    '--theme': 'themeId',
    '--harness': 'harness',
    '--output-name': 'outputName',
    '--revision': 'expectedRevision',
    '--file': 'filePath',
    '--name': 'name',
    '--query': 'query',
    '--id': 'id',
    '--session': 'sessionId',
    '--prompt': 'prompt',
    '--output': 'output',
    '--runtime': 'runtime',
    '--capture': 'capture',
    '--slides': 'slides',
    '--preview': 'preview',
    '--engine': 'engine',
    '--browser-path': 'browserPath',
    '--display': 'display',
    '--format': 'format',
    '--job': 'jobId',
    '--decision': 'decision',
    '--result-version': 'resultVersion',
  }
  for (; index < argv.length; index++) {
    const raw = argv[index]!
    const separator = raw.indexOf('=')
    const option = separator < 0 ? raw : raw.slice(0, separator)
    if (
      separator >= 0 &&
      [
        '--json',
        '--human',
        '--all',
        '--overwrite',
        '--watch',
        '--open',
        '--review',
        '--dry-run',
      ].includes(option)
    )
      throw new Error(`${option} does not accept a value.`)
    if (option === '--json') {
      result.json = true
      continue
    }
    if (option === '--human') {
      result.human = true
      continue
    }
    if (
      ['--all', '--overwrite', '--watch', '--open', '--review'].includes(option)
    ) {
      result.parameters[option.slice(2)] = true
      continue
    }
    if (option === '--dry-run') {
      result.parameters.dryRun = true
      continue
    }
    if (
      ![
        '--dir',
        '--workspace',
        '--input',
        '--input-file',
        '--content-file',
        '--slide',
        '--timeout',
        ...Object.keys(fields),
      ].includes(option)
    )
      throw new Error(`Unknown option: ${option}`)
    const value = separator < 0 ? argv[++index] : raw.slice(separator + 1)
    if (!value || (separator < 0 && value.startsWith('--')))
      throw new Error(`${option} requires a value.`)
    if (option === '--dir' || option === '--workspace')
      result.workspaceRoot = resolve(cwd, value)
    else if (option === '--input') result.input = value
    else if (option === '--input-file') result.inputFile = resolve(cwd, value)
    else if (option === '--content-file')
      result.contentFile = resolve(cwd, value)
    else if (option === '--slide' || option === '--timeout') {
      const number = Number(value)
      if (
        !Number.isSafeInteger(number) ||
        number < 1 ||
        (option === '--timeout' && number > 900_000)
      )
        throw new Error(
          `${option} requires a positive integer${option === '--timeout' ? ' up to 900000' : ''}.`,
        )
      if (option === '--timeout') result.timeoutMs = number
      else result.parameters.slide = number
    } else result.parameters[fields[option]!] = value
  }
  if (result.input && result.inputFile)
    throw new Error('Use either --input or --input-file.')
  validateRenderParameters(result.parameters)
  return result
}

export function parseSlides(value: string): number[] {
  if (!/^[1-9]\d*(?:-[1-9]\d*)?(?:,[1-9]\d*(?:-[1-9]\d*)?)*$/.test(value))
    throw new Error('--slides requires page numbers/ranges such as 1,3-5')
  const pages = new Set<number>()
  for (const part of value.split(',')) {
    const [first, last = first] = part.split('-').map(Number) as [
      number,
      number?,
    ]
    if (first > last || last > 1000)
      throw new Error('Invalid slide range (maximum 1000 pages)')
    for (let page = first; page <= last; page++) pages.add(page)
  }
  return [...pages].sort((a, b) => a - b)
}
export function validateRenderParameters(parameters: Record<string, unknown>) {
  for (const name of [
    'path',
    'filePath',
    'slides',
    'output',
    'outputName',
    'runtime',
    'capture',
    'preview',
    'engine',
    'browserPath',
    'display',
    'format',
    'decision',
    'jobId',
  ])
    if (
      parameters[name] !== undefined &&
      (typeof parameters[name] !== 'string' || !parameters[name])
    )
      throw new Error(`Invalid ${name}: expected a non-empty string`)
  if (
    parameters.slide !== undefined &&
    (!Number.isSafeInteger(parameters.slide) ||
      Number(parameters.slide) < 1 ||
      Number(parameters.slide) > 1000)
  )
    throw new Error('--slide requires a positive integer up to 1000')
  for (const name of ['all', 'overwrite', 'watch', 'open', 'review'])
    if (parameters[name] !== undefined && typeof parameters[name] !== 'boolean')
      throw new Error(`Invalid ${name}: expected a boolean`)
  if (
    [
      parameters.slide !== undefined,
      parameters.slides !== undefined,
      parameters.all === true,
    ].filter(Boolean).length > 1
  )
    throw new Error('--slide, --slides and --all are mutually exclusive')
  if (parameters.path !== undefined && parameters.filePath !== undefined)
    throw new Error('--path and --file are mutually exclusive')
  const enums: Record<string, string[]> = {
    runtime: ['auto', 'existing'],
    capture: ['headless', 'web'],
    preview: ['slidev', 'pptx', 'both'],
    engine: ['libreoffice'],
    display: ['auto', 'inline', 'none'],
    format: ['png', 'pdf', 'both'],
    decision: ['approve', 'reject'],
    resultVersion: ['1'],
  }
  for (const [name, values] of Object.entries(enums))
    if (
      parameters[name] !== undefined &&
      !values.includes(
        typeof parameters[name] === 'string'
          ? parameters[name]
          : parameters[name] === 1
            ? '1'
            : '',
      )
    )
      throw new Error(`Invalid --${name}`)
  if (typeof parameters.slides === 'string') parseSlides(parameters.slides)
  if (
    typeof parameters.outputName === 'string' &&
    typeof parameters.output === 'string' &&
    parameters.outputName !==
      parameters.output.replaceAll('\\', '/').split('/').at(-1)
  )
    throw new Error('--output-name must match the --output basename')
}

export const CORE_HELP = `Core commands:
  tools list / tools call <name>   discover schemas / invoke any core tool
  theme list|manifest|rules|skill  inspect registered themes and Skills
  theme custom-search|custom-read  find / read theme recommended compositions
  theme create|import|design|layouts  create / extract PPTX / compile / add layouts
  theme samples|review|rescan     create / inspect samples / reload Gateway themes
  deck list|create|generate       list / create / dispatch AI generation
  deck read|write|format|validate edit and validate Slidev Markdown
  deck inspect|overflow|quality|report  inspect structure and rendered quality
  deck export                    export editable PPTX and return its local path
  preview start|stop|restart|status  control a managed preview
  preview render                 render PNG pages/contact sheet; --file renders actual PPTX
  render install|status          install/probe the managed Chromium engine
  deck export-status|export-review  query / approve or reject an export
  session wait                   wait for completion, failure or required user input
  assets list|svg / icons list|search  discover and inspect visual resources
  skills install|status          reconcile / inspect managed Skills
  session status                 inspect a generation session and latest run

Options:
  --dir <path>                   workspace (alias: --workspace)
  --input <json>                 parameters as a JSON object
  --input-file <path>            read JSON parameters from a local file
  --content-file <path>          read Markdown for deck write
  --path <relative-path>         deck or asset path
  --theme <id> --harness <name>   theme / codex or claude
  --file <path.pptx>             source for theme import or actual PPTX preview
  --slide <number> --revision <revision> --output-name <name.pptx>
  --name <name> --query <text> --prompt <text> --session <id>
  --id <id>                     theme custom composition id
  --dry-run --json --timeout <ms> (max/default: 900000)
  --runtime auto|existing --capture headless|web --browser-path <executable>
  --slide N | --slides 1,3-5 | --all
  --output <file-or-directory> --overwrite --preview slidev|pptx|both
  --watch --display auto|inline|none --engine libreoffice --format png|pdf|both
  --human --result-version 1 --job <id> --decision approve|reject --review --open

Local file/theme tools work without a running Gateway. Generation, PNG preview,
rendered checks and export prepare/release their own runtime automatically.
Run render install once for headless capture; doctor --scope render probes it.
Interactive preview start/stop/restart still use a manually started Gateway.
Generation returns a session/run receipt; session wait observes its outcome.
JSON input uses the schemas returned by tools list; named options override it.
`
