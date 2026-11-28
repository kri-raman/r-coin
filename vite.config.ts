import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), cloudflare()],
  // Media query range syntax (`width <= 560px`) needs Safari 16.4; the
  // tablet/phone rules must also reach iPads still on iPadOS 15 and 16.
  build: { cssTarget: ['safari15'] },
})
