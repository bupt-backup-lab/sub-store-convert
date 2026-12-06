import fs from 'node:fs'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { convertSubscription } from './converter-service.js'
import { HttpError } from './targets.js'

function readAppVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    return pkg.version || '1.0.0'
  } catch {
    return '1.0.0'
  }
}

const APP_VERSION = readAppVersion()

export function createApp(options = {}) {
  const app = new Hono()

  app.use(
    '*',
    cors({
      origin: '*',
      allowMethods: ['GET', 'HEAD', 'OPTIONS'],
      exposeHeaders: [
        'Content-Disposition',
        'Subscription-Userinfo',
        'Profile-Update-Interval',
        'Profile-Web-Page-Url',
        'X-Sub-Parsed-Count',
        'X-Sub-Filtered-Count',
        'X-Sub-Produced-Count',
      ],
    })
  )

  app.get('/', (c) => {
    return c.json({
      name: 'sub-store-convert',
      version: APP_VERSION,
      endpoints: ['/sub', '/version', '/health'],
    })
  })

  app.get('/health', (c) => {
    return c.json({ status: 'ok', version: APP_VERSION })
  })

  app.get('/version', (c) => {
    return c.text(`sub-store-convert v${APP_VERSION}\n`, 200)
  })

  async function handleSub(c, headOnly = false) {
    try {
      const result = await convertSubscription(c.req.query(), {
        core: options.core,
        fetchImpl: options.fetchImpl,
        userAgent: c.req.header('user-agent') || '',
      })

      for (const [k, v] of Object.entries(result.headers)) {
        c.header(k, v)
      }
      c.header('Content-Type', result.contentType)

      if (headOnly) {
        return c.body(null, 200)
      }
      return c.body(result.content, 200)
    } catch (err) {
      if (err instanceof HttpError) {
        return c.text(err.message, err.status)
      }
      const msg = err instanceof Error ? err.message : String(err)
      return c.text(msg, 500)
    }
  }

  app.get('/sub', (c) => handleSub(c, false))
  app.on('HEAD', '/sub', (c) => handleSub(c, true))

  return app
}

const app = createApp()

export default app
