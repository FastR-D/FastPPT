import { defineConfig, presetIcons, presetWind3 } from 'unocss'

import { presetFastUI, fastUIContent } from '@fastrd/ui-foundation/uno'

export default defineConfig({
  content: fastUIContent,
  presets: [presetFastUI(), presetWind3(), presetIcons()],
  shortcuts: {
    'panel-surface':
      'min-h-0 bg-[var(--color-panel)] border-[var(--color-border)]',
    'status-dot': 'inline-block h-2 w-2 rounded-full',
  },
})
