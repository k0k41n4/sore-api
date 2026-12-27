import { bindings, defineConfig } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'sore-api',
    compatibilityDate: '2026-12-17',
    entrypoint,
    env: {
      // Database D1 terpusat untuk projects, posts, dan leads
      DB: bindings.d1(),

      // Secret buat akses Owner / Admin API
      // Set value aslinya di Cloudflare Dashboard / secret (jangan di-hardcode di Git!)
      OWNER_SECRET: bindings.secret(),

      // Opsional: aktifin kalau nanti mau kirim notif lead ke Telegram
      // TELEGRAM_BOT_TOKEN: bindings.secret(),
      // TELEGRAM_CHAT_ID: bindings.text(''),
    }
  }
})
