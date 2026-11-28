import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Порти не перетинаються з «Географією» (5173 dev, 4173 e2e)
export default defineConfig({
  plugins: [react()],
  server: { port: 5174, strictPort: true },
  preview: { port: 4174, strictPort: true, host: '127.0.0.1' },
})
