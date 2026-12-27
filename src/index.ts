import { Hono } from 'hono'
import { cors } from 'hono/cors'

type Bindings = {
  DB: D1Database
  OWNER_SECRET: string
}

type Variables = {
  isOwner: boolean
  project: {
    id: number
    slug: string
    name: string
    api_key: string
    features: string
  } | null
}

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>()

// ==========================================
// 1. CORS (Dinamis biar aman & anti Failed to fetch)
// ==========================================
const ALLOWED_ORIGINS = [
  'https://admin.sorelabs.com',
  'http://localhost:4321',
]

app.use('/api/leads/*', cors({ origin: '*' }))
app.use('/api/content/*', cors({ origin: '*' }))

app.use(
  '/api/admin/*',
  cors({
    origin: (origin) => {
      if (!origin) return ALLOWED_ORIGINS[0]
      if (ALLOWED_ORIGINS.includes(origin) || origin.endsWith('.pages.dev')) {
        return origin
      }
      return ALLOWED_ORIGINS[0]
    },
    allowHeaders: ['Content-Type', 'x-owner-key', 'x-api-key'],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  })
)

// Pastikan preflight OPTIONS selalu lolos
app.options('/api/*', (c) => c.body(null, 204))

// ==========================================
// 2. MIDDLEWARE AUTH
// ==========================================
const requireOwner = async (c: any, next: any) => {
  const ownerKey = (c.req.header('x-owner-key') || '').trim()
  const secret = (c.env.OWNER_SECRET || '').trim()
  if (!ownerKey || !secret || ownerKey !== secret) {
    return c.json({ error: 'Unauthorized: invalid x-owner-key' }, 401)
  }
  c.set('isOwner', true)
  c.set('project', null)
  return next()
}

const requireProjectOrOwner = async (c: any, next: any) => {
  const ownerKey = (c.req.header('x-owner-key') || '').trim()
  const secret = (c.env.OWNER_SECRET || '').trim()
  if (ownerKey && secret && ownerKey === secret) {
    c.set('isOwner', true)
    c.set('project', null)
    return next()
  }

  const apiKey = (c.req.header('x-api-key') || '').trim()
  if (!apiKey) return c.json({ error: 'Missing x-api-key or x-owner-key' }, 401)

  const project = await c.env.DB.prepare(
    'SELECT * FROM projects WHERE api_key = ?'
  )
    .bind(apiKey)
    .first()

  if (!project) return c.json({ error: 'Invalid x-api-key' }, 403)

  c.set('isOwner', false)
  c.set('project', project)
  return next()
}

// Health check
app.get('/', (c) => c.json({ ok: true, service: 'sore-api' }))

// ==========================================
// 3. PUBLIC: LEADS
// ==========================================
app.post('/api/leads/:slug', async (c) => {
  const slug = c.req.param('slug')
  const body = await c.req.json().catch(() => null)
  if (!body || !body.contact) {
    return c.json({ error: 'contact is required' }, 400)
  }

  const project = await c.env.DB.prepare(
    'SELECT id FROM projects WHERE slug = ?'
  )
    .bind(slug)
    .first<{ id: number }>()

  if (!project) {
    return c.json({ error: `Project '${slug}' not found` }, 404)
  }

  await c.env.DB.prepare(
    'INSERT INTO leads (project_id, name, contact, message) VALUES (?, ?, ?, ?)'
  )
    .bind(project.id, body.name || '', body.contact, body.message || '')
    .run()

  return c.json({ ok: true, message: 'Lead saved' })
})

// ==========================================
// 4. PUBLIC: CONTENT / BLOG
// ==========================================
app.get('/api/content/:slug', async (c) => {
  const slug = c.req.param('slug')

  const project = await c.env.DB.prepare(
    'SELECT id, name FROM projects WHERE slug = ?'
  )
    .bind(slug)
    .first<{ id: number; name: string }>()

  if (!project) {
    return c.json({ error: `Project '${slug}' not found` }, 404)
  }

  const { results } = await c.env.DB.prepare(
    `SELECT id, slug, title, body, created_at
     FROM posts
     WHERE project_id = ? AND status = 'published'
     ORDER BY created_at DESC`
  )
    .bind(project.id)
    .all()

  return c.json({ site: slug, posts: results })
})

app.get('/api/content/:slug/:postSlug', async (c) => {
  const { slug, postSlug } = c.req.param()

  const post = await c.env.DB.prepare(
    `SELECT po.id, po.slug, po.title, po.body, po.created_at
     FROM posts po
     JOIN projects pr ON pr.id = po.project_id
     WHERE pr.slug = ? AND po.slug = ? AND po.status = 'published'`
  )
    .bind(slug, postSlug)
    .first()

  if (!post) return c.json({ error: 'Post not found' }, 404)
  return c.json({ post })
})

// ==========================================
// 5. ADMIN / OWNER: Cek Role saat Login
// ==========================================
app.get('/api/admin/me', requireProjectOrOwner, (c) => {
  const isOwner = c.get('isOwner')
  const project = c.get('project')
  return c.json({
    ok: true,
    role: isOwner ? 'owner' : 'tenant',
    project: project
      ? { id: project.id, slug: project.slug, name: project.name, features: project.features }
      : null,
  })
})

// ==========================================
// 6. ADMIN / OWNER: Kelola Projects
// ==========================================
app.get('/api/admin/projects', requireOwner, async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT * FROM projects ORDER BY created_at DESC'
  ).all()
  return c.json({ projects: results })
})

app.post('/api/admin/projects', requireOwner, async (c) => {
  const { slug, name, features = 'leads' } = await c.req.json()
  if (!slug || !name) {
    return c.json({ error: 'slug and name are required' }, 400)
  }

  const apiKey = `sore_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`

  await c.env.DB.prepare(
    'INSERT INTO projects (slug, name, api_key, features) VALUES (?, ?, ?, ?)'
  )
    .bind(slug, name, apiKey, features)
    .run()

  return c.json({ ok: true, slug, name, api_key: apiKey, features }, 201)
})

app.delete('/api/admin/projects/:id', requireOwner, async (c) => {
  const id = c.req.param('id')
  await c.env.DB.prepare('DELETE FROM leads WHERE project_id = ?').bind(id).run()
  await c.env.DB.prepare('DELETE FROM posts WHERE project_id = ?').bind(id).run()
  await c.env.DB.prepare('DELETE FROM projects WHERE id = ?').bind(id).run()
  return c.json({ ok: true, deleted: id })
})

// ==========================================
// 7. ADMIN / TENANT: Baca, Balas & Hapus Leads
// ==========================================
app.get('/api/admin/leads', requireProjectOrOwner, async (c) => {
  const isOwner = c.get('isOwner')
  const project = c.get('project')
  const filterSlug = c.req.query('site')

  if (isOwner && !filterSlug) {
    const { results } = await c.env.DB.prepare(
      `SELECT l.*, p.slug as site
       FROM leads l
       JOIN projects p ON p.id = l.project_id
       ORDER BY l.created_at DESC`
    ).all()
    return c.json({ leads: results })
  }

  const targetSlug = isOwner ? filterSlug : project!.slug
  const { results } = await c.env.DB.prepare(
    `SELECT l.*, p.slug as site
     FROM leads l
     JOIN projects p ON p.id = l.project_id
     WHERE p.slug = ?
     ORDER BY l.created_at DESC`
  )
    .bind(targetSlug)
    .all()

  return c.json({ leads: results })
})

app.patch('/api/admin/leads/:id', requireProjectOrOwner, async (c) => {
  const id = c.req.param('id')
  const { status, reply_note } = await c.req.json()

  await c.env.DB.prepare(
    'UPDATE leads SET status = COALESCE(?, status), reply_note = COALESCE(?, reply_note) WHERE id = ?'
  )
    .bind(status ?? null, reply_note ?? null, id)
    .run()

  return c.json({ ok: true, id })
})

app.delete('/api/admin/leads/:id', requireProjectOrOwner, async (c) => {
  const id = c.req.param('id')
  const isOwner = c.get('isOwner')
  const project = c.get('project')

  if (isOwner) {
    await c.env.DB.prepare('DELETE FROM leads WHERE id = ?').bind(id).run()
  } else {
    await c.env.DB.prepare('DELETE FROM leads WHERE id = ? AND project_id = ?')
      .bind(id, project!.id)
      .run()
  }

  return c.json({ ok: true, deleted: id })
})

// ==========================================
// 8. ADMIN / TENANT: Kelola Blog / Content
// ==========================================
app.post('/api/admin/posts', requireProjectOrOwner, async (c) => {
  const { site, slug, title, body, status = 'published' } = await c.req.json()
  const isOwner = c.get('isOwner')
  const project = c.get('project')

  const targetSlug = isOwner ? site : project!.slug
  const targetProject = await c.env.DB.prepare(
    'SELECT id FROM projects WHERE slug = ?'
  )
    .bind(targetSlug)
    .first<{ id: number }>()

  if (!targetProject) {
    return c.json({ error: `Project '${targetSlug}' not found` }, 404)
  }

  await c.env.DB.prepare(
    `INSERT INTO posts (project_id, slug, title, body, status)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(project_id, slug) DO UPDATE SET
       title = excluded.title,
       body = excluded.body,
       status = excluded.status`
  )
    .bind(targetProject.id, slug, title, body, status)
    .run()

  return c.json({ ok: true, site: targetSlug, slug, status })
})

export default app