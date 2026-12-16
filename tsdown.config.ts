import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: 'src/index.ts',
  outDir: 'dist',
  platform: 'node',
  target: 'node24',
  format: 'esm',
  dts: false,
  clean: true,
  deps: { alwaysBundle: [/./], onlyBundle: false },
})
