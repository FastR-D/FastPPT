import application from '../../../apps/web/vite.config.js'

// Only the E2E server redirects to the authenticated project fixture.
const config: typeof application = {
  ...application,
  plugins: [...(application.plugins ?? []), {
    name: 'product-project-fixture',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === '/') {
          res.writeHead(302, { Location: '/workspace?project=e2e' })
          res.end()
        } else next()
      })
    },
  }],
  server: {
    ...application.server,
    proxy: {
      '/api/projects/e2e/gateway': {
        target: 'http://127.0.0.1:4317', ws: true,
        rewrite: (path: string) => path.replace('/api/projects/e2e/gateway', ''),
      },
      '/api': { target: 'http://127.0.0.1:4317', ws: true },
      '/__slidev': { target: 'http://127.0.0.1:4317', ws: true },
      '/@server-reactive': { target: 'http://127.0.0.1:4317', ws: true },
    },
  },
}

export default config
