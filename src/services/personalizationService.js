// src/services/personalizationService.js
// 100% Free ($0/month) Vector & Affinity Personalization — uses 0 Gemini tokens at browse time!
import { supabase as defaultSupabase, isSupabaseConfigured } from '../lib/supabase'
import { getCustomerPreferences } from '../lib/settings'
import { getLiveOrFallbackCatalog, normalizeCatalogProduct } from './aiService'

function getViewedKey(userId) {
  return `zion_viewed_products_${userId || 'guest'}`
}

export function getRecentlyViewedProducts(userId = 'guest') {
  try {
    const raw = localStorage.getItem(getViewedKey(userId))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function trackProductView(product, userId = 'guest') {
  if (!product) return
  const normalized = normalizeCatalogProduct(product)
  if (!normalized?.id) return

  try {
    const existing = getRecentlyViewedProducts(userId)
    const filtered = existing.filter((p) => String(p.id) !== String(normalized.id))
    const entry = {
      id: normalized.id,
      name: normalized.name,
      category: normalized.category,
      price: normalized.price,
      tag: normalized.tag || null,
      viewedAt: Date.now(),
    }
    localStorage.setItem(getViewedKey(userId), JSON.stringify([entry, ...filtered].slice(0, 12)))
  } catch {
    // Ignore storage errors
  }
}

function parsePgVector(raw) {
  if (Array.isArray(raw)) return raw.map(Number)
  if (typeof raw === 'string' && raw.startsWith('[') && raw.endsWith(']')) {
    return raw
      .slice(1, -1)
      .split(',')
      .map((n) => Number(n.trim()))
      .filter((n) => !Number.isNaN(n))
  }
  return null
}

function averageVectors(weightedVectors) {
  if (!weightedVectors || weightedVectors.length === 0) return null
  const dim = weightedVectors[0].vec.length
  if (!dim) return null

  const acc = new Array(dim).fill(0)
  let totalWeight = 0

  for (const { vec, weight } of weightedVectors) {
    if (!Array.isArray(vec) || vec.length !== dim) continue
    totalWeight += weight
    for (let i = 0; i < dim; i += 1) {
      acc[i] += vec[i] * weight
    }
  }

  if (totalWeight === 0) return null
  const avg = acc.map((v) => v / totalWeight)

  // L2 normalize for cosine similarity
  const norm = Math.sqrt(avg.reduce((sum, v) => sum + v * v, 0))
  return norm > 0 ? avg.map((v) => v / norm) : avg
}

/**
 * Generates a personalized homepage feed using pgvector taste-vector centroids (0 LLM tokens)
 * with an instant behavioral + sizing-profile affinity fallback.
 */
export async function getPersonalizedHomepageFeed({
  userId = 'guest',
  cart = [],
  wishlist = [],
  catalogFallback = null,
  client = defaultSupabase,
  limit = 4,
}) {
  const viewed = getRecentlyViewedProducts(userId)
  const prefs = getCustomerPreferences(userId)

  const cartIds = new Set(cart.map((i) => String(i.productId ?? i.id)))
  const interactedWeights = new Map()

  wishlist.forEach((item) => {
    const id = String(item.productId ?? item.id)
    interactedWeights.set(id, (interactedWeights.get(id) || 0) + 2.5)
  })
  cart.forEach((item) => {
    const id = String(item.productId ?? item.id)
    interactedWeights.set(id, (interactedWeights.get(id) || 0) + 2)
  })
  viewed.forEach((item, idx) => {
    const id = String(item.id)
    const recencyWeight = Math.max(0.5, 1.5 - idx * 0.1)
    interactedWeights.set(id, (interactedWeights.get(id) || 0) + recencyWeight)
  })

  const signalSources = []
  if (wishlist.length > 0) signalSources.push('saved reserve')
  if (cart.length > 0) signalSources.push('shopping bag')
  if (viewed.length > 0) signalSources.push('recent views')

  const silhouetteShort = String(prefs.silhouette || 'Tailored').split(' ')[0]

  // 1. Try true 0-token pgvector centroid similarity search in Supabase
  if (isSupabaseConfigured && client && interactedWeights.size > 0) {
    try {
      const seedIds = [...interactedWeights.keys()].filter((id) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      )

      if (seedIds.length > 0) {
        const { data: seedRows, error: seedErr } = await client
          .from('products')
          .select('id, embedding')
          .in('id', seedIds)
          .not('embedding', 'is', null)

        if (!seedErr && Array.isArray(seedRows) && seedRows.length > 0) {
          const weightedVectors = seedRows
            .map((row) => ({
              vec: parsePgVector(row.embedding),
              weight: interactedWeights.get(String(row.id)) || 1,
            }))
            .filter((entry) => Array.isArray(entry.vec) && entry.vec.length === 768)

          const centroid = averageVectors(weightedVectors)
          if (centroid) {
            const { data: vectorMatches, error: rpcErr } = await client.rpc('match_products', {
              query_embedding: centroid,
              match_threshold: 0.2,
              match_count: 14,
            })

            if (!rpcErr && Array.isArray(vectorMatches) && vectorMatches.length > 0) {
              const curated = vectorMatches
                .map(normalizeCatalogProduct)
                .filter((p) => Number(p.stock ?? 10) > 0 && !cartIds.has(String(p.id)))
                .slice(0, limit)

              if (curated.length > 0) {
                return {
                  products: curated,
                  mode: 'pgvector',
                  reason: `Vector-matched from your ${signalSources.slice(0, 2).join(' & ')} · ${silhouetteShort} silhouette`,
                }
              }
            }
          }
        }
      }
    } catch (err) {
      console.warn('[Zion Personalization] pgvector centroid fallback:', err?.message)
    }
  }

  // 2. Behavioral + Sizing Silhouette Affinity Scorer (works immediately even without seeded vectors)
  const catalog = await getLiveOrFallbackCatalog(client, catalogFallback)
  const categoryAffinity = new Map()
  let priceSum = 0
  let priceCount = 0

  ;[...wishlist, ...cart, ...viewed].forEach((item) => {
    if (item.category) {
      categoryAffinity.set(item.category, (categoryAffinity.get(item.category) || 0) + 2)
    }
    const numPrice = Number(item.price || 0)
    if (numPrice > 0) {
      priceSum += numPrice
      priceCount += 1
    }
  })

  const avgPrice = priceCount > 0 ? priceSum / priceCount : null
  const silhouetteLower = String(prefs.silhouette || '').toLowerCase()

  const scored = catalog
    .filter((p) => Number(p.stock ?? 10) > 0 && !cartIds.has(String(p.id)))
    .map((item) => {
      let score = Number(item.rating || 4.5)
      const hay = `${item.name} ${item.description || ''} ${JSON.stringify(item.specs || {})}`.toLowerCase()

      if (categoryAffinity.has(item.category)) {
        score += categoryAffinity.get(item.category) * 2
      }
      if (avgPrice && Math.abs(item.price - avgPrice) <= 45) {
        score += 2.5
      }
      if (silhouetteLower.includes('relaxed') && (hay.includes('relaxed') || hay.includes('knit') || hay.includes('jogger'))) {
        score += 2
      } else if (silhouetteLower.includes('oversized') && (hay.includes('oversized') || hay.includes('poncho') || hay.includes('utility'))) {
        score += 2.5
      } else if (silhouetteLower.includes('tailored') && (hay.includes('structured') || hay.includes('fitted') || hay.includes('classic'))) {
        score += 2
      }
      if (item.tag === 'Bestseller') score += 0.75

      // Slight novelty boost for items not yet viewed
      if (!interactedWeights.has(String(item.id))) score += 1.2

      return { item, score }
    })
    .sort((a, b) => b.score - a.score)

  const topCategories = [...categoryAffinity.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([cat]) => cat)

  const reason =
    signalSources.length > 0
      ? `Curated from your ${signalSources.slice(0, 2).join(' & ')}${
          topCategories.length > 0 ? ` (${topCategories.join(' & ')})` : ''
        }`
      : `Tailored for your ${silhouetteShort} silhouette preference & atelier bestsellers`

  return {
    products: scored.slice(0, limit).map((e) => e.item),
    mode: signalSources.length > 0 ? 'affinity' : 'editorial',
    reason,
  }
}
