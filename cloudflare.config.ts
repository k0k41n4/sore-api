import { bindings, defineConfig } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'sore-api',
    compatibilityDate: '2026-12-27',
    entrypoint,
    env: {
      DB: bindings.d1(),
      OWNER_SECRET: bindings.secret(),
    }
  }
})
