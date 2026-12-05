// Secure server-side proxy for all Zion Shop Gemini AI requests ($0/month free tier).
// Keeps GEMINI_API_KEY strictly on the server and enforces per-user/IP rate limits.
//
// Secrets:
//   supabase secrets set GEMINI_API_KEY=your_free_google_ai_studio_key
// Deploy:
//   supabase functions deploy ai-proxy --no-verify-jwt
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models'

const FLASH_MODELS = [
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-flash-latest',
]

const EMBEDDING_MODELS = ['gemini-embedding-001']

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  })

function decodeJwtSub(authHeader: string | null): string | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null
  const token = authHeader.slice(7).trim()
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const payload = JSON.parse(atob(base64))
    return typeof payload?.sub === 'string' && payload.sub.length > 0 ? payload.sub : null
  } catch {
    return null
  }
}

function isSafePublicImageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl)
    if (u.protocol !== 'https:') return false
    const host = u.hostname.toLowerCase()
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      host.startsWith('169.254.')
    ) {
      return false
    }
    return true
  } catch {
    return false
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })

  try {
    const apiKey = Deno.env.get('GEMINI_API_KEY')
    if (!apiKey) {
      return json({ error: 'GEMINI_API_KEY is not configured on the server.' }, 503)
    }

    const body = await req.json()
    const action = String(body?.action || 'generate')
    const feature = String(body?.feature || action).slice(0, 64)

    // Determine caller identity from JWT `sub` or client IP for rate limiting
    const jwtSub = decodeJwtSub(req.headers.get('Authorization'))
    const forwardedFor = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    const callerKey = jwtSub || (forwardedFor ? `guest:${forwardedFor}` : 'guest')

    // Server-side rate limiting via Supabase service role (protects 15 RPM free quota)
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (supabaseUrl && serviceKey) {
      try {
        const admin = createClient(supabaseUrl, serviceKey)
        const oneMinuteAgo = new Date(Date.now() - 60 * 1000).toISOString()
        const maxPerMin = action === 'embed' ? 40 : 14

        const { count, error } = await admin
          .from('ai_api_logs')
          .select('*', { count: 'exact', head: true })
          .eq('clerk_user_id', callerKey)
          .gte('created_at', oneMinuteAgo)

        if (!error && typeof count === 'number' && count >= maxPerMin) {
          return json(
            { error: 'You are making AI requests too quickly. Please wait a few seconds.' },
            429
          )
        }

        await admin.from('ai_api_logs').insert([{ clerk_user_id: callerKey, feature }])
      } catch (rlErr) {
        console.warn('[ai-proxy] Rate-limit log skipped:', rlErr)
      }
    }

    // ACTION 1: Safe image fetch -> inlineData for Vision (used by Admin URL Auto-Fill)
    if (action === 'fetch_image_b64') {
      const imageUrl = String(body?.imageUrl || '')
      if (!isSafePublicImageUrl(imageUrl)) {
        return json({ error: 'Only public HTTPS image URLs are allowed.' }, 400)
      }
      const imgRes = await fetch(imageUrl)
      if (!imgRes.ok) return json({ error: 'Could not fetch remote image.' }, 400)
      const contentType = imgRes.headers.get('content-type') || 'image/jpeg'
      if (!contentType.startsWith('image/')) {
        return json({ error: 'URL did not return an image.' }, 400)
      }
      const bytes = new Uint8Array(await imgRes.arrayBuffer())
      if (bytes.byteLength > 5 * 1024 * 1024) {
        return json({ error: 'Image exceeds 5MB limit.' }, 413)
      }
      let binary = ''
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i])
      }
      return json({
        inlineData: {
          data: btoa(binary),
          mimeType: contentType.split(';')[0],
        },
      })
    }

    // ACTION 2: Generate 768-dim text embedding
    if (action === 'embed') {
      const text = String(body?.text || '').trim()
      if (!text) return json({ error: 'text is required for embed action.' }, 400)

      let lastErr = 'Failed to generate text embedding.'
      for (const modelName of EMBEDDING_MODELS) {
        const url = `${GEMINI_BASE_URL}/${modelName}:embedContent?key=${apiKey}`
        const payload: Record<string, unknown> = {
          model: `models/${modelName}`,
          content: { parts: [{ text }] },
        }
        if (modelName === 'gemini-embedding-001') {
          payload.outputDimensionality = 768
        }
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        const values = data?.embedding?.values
        if (res.ok && Array.isArray(values) && values.length > 0) {
          return json({ values, model: modelName })
        }
        lastErr = data?.error?.message || `Embedding error (${res.status})`
      }
      return json({ error: lastErr }, 502)
    }

    // ACTION 3: Generate text / structured JSON / multimodal vision (supports multi-turn contents)
    if (action === 'generate') {
      const {
        systemInstruction,
        contents,
        prompt,
        imageParts,
        responseMimeType = 'application/json',
        temperature = 0.2,
      } = body || {}

      let resolvedContents = contents
      if (!Array.isArray(resolvedContents) || resolvedContents.length === 0) {
        const parts: unknown[] = [{ text: String(prompt || '') }]
        if (Array.isArray(imageParts) && imageParts.length > 0) {
          parts.push(...imageParts.filter(Boolean))
        }
        resolvedContents = [{ role: 'user', parts }]
      }

      const payload: Record<string, unknown> = {
        contents: resolvedContents,
        generationConfig: {
          temperature: typeof temperature === 'number' ? temperature : 0.2,
          responseMimeType,
        },
      }
      if (systemInstruction) {
        payload.systemInstruction = { parts: [{ text: String(systemInstruction) }] }
      }

      let lastStatus = 502
      let lastErr = 'No response received from Gemini AI.'

      for (const modelName of FLASH_MODELS) {
        const url = `${GEMINI_BASE_URL}/${modelName}:generateContent?key=${apiKey}`
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || ''
        if (res.ok && text) {
          return json({ text, model: modelName })
        }
        lastStatus = res.status
        lastErr = data?.error?.message || `Gemini error (${res.status})`
        if (![400, 404, 429, 503].includes(res.status)) {
          break
        }
      }

      return json({ error: lastErr }, lastStatus === 429 ? 429 : 502)
    }

    return json({ error: `Unsupported action: ${action}` }, 400)
  } catch (err) {
    console.error('[ai-proxy] Unexpected error:', err)
    return json({ error: 'Unexpected AI proxy error.' }, 500)
  }
})
