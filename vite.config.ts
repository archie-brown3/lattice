import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { createApi } from './src/node/api.ts'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    // The app's local HTTP API (ADR 0002). No launcher yet: start, stop and prompt answer 501 until Task E passes one.
    { name: 'gw-api', configureServer: (server) => { server.middlewares.use(createApi()) } },
  ],
})
