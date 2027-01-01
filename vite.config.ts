import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { files } from './shared/languages.ts'
import { packageBytes } from './shared/packages.ts'
export default defineConfig({
  base: './',
  plugins: [
    react(),
    {
      name: 'local-npm-assets',
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          const asset = Object.values(files).find((a) => '/' + a.file === request.url)
          if (!asset) return next()
          if (asset.file.endsWith('.js')) response.setHeader('Content-Type', 'text/javascript')
          if (asset.file.endsWith('.wasm')) response.setHeader('Content-Type', 'application/wasm')
          packageBytes(asset)
            .then((b) => response.end(b))
            .catch(next)
        })
      },
    },
  ],
  worker: { format: 'es' },
  build: { target: 'es2022' },
})
