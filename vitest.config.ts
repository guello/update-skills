import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['__tests__/**/*.test.ts'],
    env: {
      DISABLE_TELEMETRY: '1',
      XDG_STATE_HOME: join(tmpdir(), 'update-skills-state'),
    },
  },
})
