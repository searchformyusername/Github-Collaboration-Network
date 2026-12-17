import { defineConfig, loadEnv } from 'vite'
import type { Connect } from 'vite'
import react from '@vitejs/plugin-react'
import network from './api/network.ts'

const handler: Connect.NextHandleFunction = async (req, res, next) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  if (url.pathname !== '/api/network') return next()
  const response = await network.fetch(new Request(url, { method: req.method }))
  res.writeHead(response.status, Object.fromEntries(response.headers))
  res.end(await response.text())
}
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'GITHUB_TOKEN')
  process.env.GITHUB_TOKEN ||= env.GITHUB_TOKEN || ''
  return {
    plugins: [
      react(),
      {
        name: 'local-api',
        configureServer(server) {
          server.middlewares.use(handler)
        },
        configurePreviewServer(server) {
          server.middlewares.use(handler)
        },
      },
    ],
  }
})
