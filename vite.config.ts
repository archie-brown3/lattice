import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { createApi } from './src/node/api.ts'
import { launcher } from './src/node/launch.ts'

const token = process.env.LATTICE_TOKEN?.trim() || undefined
const allowHosts = (process.env.LATTICE_ALLOW_HOSTS ?? '').split(',').map((s) => s.trim()).filter(Boolean)

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    // The app's local HTTP API (ADR 0002), with the launcher that starts and stops runs and runs the prompt agent.
    { name: 'lattice-api', configureServer: (server) => { server.middlewares.use(createApi({ launcher, token, allowHosts })) } },
  ],
})
