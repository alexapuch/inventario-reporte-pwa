import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import http from 'node:http'

function checkPort(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/`, () => {
      req.destroy()
      resolve(true)
    })
    req.setTimeout(1500, () => {
      req.destroy()
      resolve(false)
    })
    req.on('error', () => resolve(false))
  })
}

function emulatorHealthPlugin() {
  return {
    name: 'emulator-health-check',
    configureServer(server) {
      server.middlewares.use('/__emu-health', async (_req, res) => {
        const checks = [
          { name: 'Auth (9099)', port: 9099 },
          { name: 'Firestore (8080)', port: 8080 },
          { name: 'Storage (9199)', port: 9199 }
        ]
        for (const c of checks) {
          const ok = await checkPort(c.port)
          if (!ok) {
            res.statusCode = 503
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({
              ok: false,
              error: `No se pudo conectar con el emulador de ${c.name}. Inicia los emuladores con "npm run emulators" en la PC.`
            }))
            return
          }
        }
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ ok: true }))
      })
    }
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    emulatorHealthPlugin(),
    // VitePWA({
    //   registerType: 'autoUpdate',
    //   includeAssets: ['favicon.ico', 'apple-touch-icon.png'],
    //   manifest: {
    //     name: 'StockMaster - Inventario',
    //     short_name: 'StockMaster',
    //     description: 'Gestión de inventario y reportes fotográficos',
    //     theme_color: '#ffffff',
    //     icons: [
    //       {
    //         src: 'pwa-192x192.png',
    //         sizes: '192x192',
    //         type: 'image/png'
    //       },
    //       {
    //         src: 'pwa-512x512.png',
    //         sizes: '512x512',
    //         type: 'image/png'
    //       }
    //     ]
    //   },
    //   // workbox: {
    //   //   globPatterns: ['**/*.{js,css,html,ico,png,svg}']
    //   // }
    // })
  ],
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: ['.ts.net', 'localhost', '127.0.0.1'],
    proxy: {
      '/identitytoolkit.googleapis.com': { target: 'http://127.0.0.1:9099', changeOrigin: true },
      '/securetoken.googleapis.com': { target: 'http://127.0.0.1:9099', changeOrigin: true },
      '/emulator': { target: 'http://127.0.0.1:9099', changeOrigin: true },
      '/google.firestore.v1.Firestore': { target: 'http://127.0.0.1:8080', changeOrigin: true, ws: true },
      '/v1/projects': { target: 'http://127.0.0.1:8080', changeOrigin: true },
      '/v0/b': { target: 'http://127.0.0.1:9199', changeOrigin: true },
      '/storage/v1': { target: 'http://127.0.0.1:9199', changeOrigin: true },
      '/demo-proteccioncivil-local': { target: 'http://127.0.0.1:5001', changeOrigin: true }
    }
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          firebase: ['firebase/app', 'firebase/auth', 'firebase/firestore', 'firebase/storage', 'firebase/functions'],
          pdf: ['jspdf', 'html2canvas', 'html2pdf.js'],
          excel: ['exceljs', 'file-saver'],
          heic: ['heic2any']
        },
        entryFileNames: `assets/[name].[hash].js`,
        chunkFileNames: `assets/[name].[hash].js`,
        assetFileNames: `assets/[name].[hash].[ext]`
      }
    }
  }
})
