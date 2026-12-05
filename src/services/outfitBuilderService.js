// src/services/outfitBuilderService.js
import { supabase as defaultSupabase } from '../lib/supabaseClient'
import {
  isAiConfigured,
  callGeminiFlash,
  checkAndLogRateLimit,
  getLiveOrFallbackCatalog,
  normalizeCatalogProduct,
} from './aiService'

export const CAPSULE_OCCASIONS = [
  { id: 'weekend', label: 'Weekend Minimalist', keywords: ['casual', 'relaxed', 'tee', 'jeans', 'sneakers', 'tote', 'denim'] },
  { id: 'office', label: 'Architectural Office', keywords: ['structured', 'tailored', 'corduroy', 'skirt', 'dress', 'tote', 'heels', 'clean'] },
  { id: 'rainy', label: 'Rainy Transit', keywords: ['jacket', 'outerwear', 'boots', 'water-resistant', 'canvas', 'backpack', 'layer', 'knit'] },
  { id: 'evening', label: 'Evening Monochrome', keywords: ['leather', 'biker', 'boots', 'heels', 'dress', 'fitted', 'statement', 'black'] },
]

const SLOT_ORDER = ['Outerwear', 'Tops', 'Bottoms', 'Footwear', 'Accessories']

function buildDeterministicCapsule(anchor, catalog, occasionObj) {
  const normalizedAnchor = normalizeCatalogProduct(anchor)
  const inStock = catalog
    .map(normalizeCatalogProduct)
    .filter((p) => Number(p.stock ?? 10) > 0)

  const usedCategories = new Set([normalizedAnchor.category])
  const usedIds = new Set([String(normalizedAnchor.id)])

  const targetCategories = SLOT_ORDER.filter((cat) => !usedCategories.has(cat)).slice(0, 3)

  const picked = [
    {
      role: 'Anchor Piece',
      product: normalizedAnchor,
      reason: 'Your chosen focal silhouette for this capsule edit.',
      isAnchor: true,
    },
  ]

  for (const cat of targetCategories) {
    const candidates = inStock.filter(
      (p) => p.category === cat && !usedIds.has(String(p.id))
    )
    if (candidates.length === 0) continue

    const scored = candidates
      .map((item) => {
        const hay = `${item.name} ${item.description || ''} ${item.tag || ''} ${JSON.stringify(item.specs || {})}`.toLowerCase()
        let score = Number(item.rating || 4.5)
        ;(occasionObj?.keywords || []).forEach((kw) => {
          if (hay.includes(kw)) score += 3
        })
        return { item, score }
      })
      .sort((a, b) => b.score - a.score)

    const winner = scored[0].item
    usedIds.add(String(winner.id))
    picked.push({
      role: cat,
      product: winner,
      reason: `Balances the ${normalizedAnchor.category?.toLowerCase() || 'anchor'} silhouette for ${occasionObj?.label || 'everyday wear'}.`,
      isAnchor: false,
    })
  }

  return {
    title: `${occasionObj?.label || 'Monochrome'} Capsule`,
    stylistNote: `Built around the ${normalizedAnchor.name} with contrasting textures and clean monochrome proportions for effortless ${occasionObj?.label?.toLowerCase() || 'daily'} styling.`,
    pieces: picked,
  }
}

export async function buildAiCapsuleOutfit({
  anchorProduct,
  occasionId = 'weekend',
  catalogOverride = null,
  userId = 'guest',
  client = defaultSupabase,
}) {
  if (!anchorProduct) return null

  const occasionObj =
    CAPSULE_OCCASIONS.find((o) => o.id === occasionId) || CAPSULE_OCCASIONS[0]

  const anchor = normalizeCatalogProduct(anchorProduct)
  const cacheKey = `zion_capsule_${anchor.id}_${occasionObj.id}`

  const fullCatalog = await getLiveOrFallbackCatalog(client, catalogOverride)
  const inStockCatalog = fullCatalog.filter((p) => Number(p.stock ?? 10) > 0)

  try {
    const cachedRaw = sessionStorage.getItem(cacheKey)
    if (cachedRaw) {
      const parsed = JSON.parse(cachedRaw)
      if (Array.isArray(parsed?.pieces) && parsed.pieces.length > 0) {
        return { ...parsed, catalog: inStockCatalog }
      }
    }
  } catch {
    // Ignore cache read error
  }

  let capsule = null

  if (isAiConfigured && inStockCatalog.length > 1) {
    try {
      await checkAndLogRateLimit(userId || 'guest', 'capsule_outfit_builder', 10, client)

      const others = inStockCatalog
        .filter((p) => String(p.id) !== String(anchor.id) && p.category !== anchor.category)
        .map((p) => ({
          id: String(p.id),
          name: p.name,
          category: p.category,
          price: p.price,
          description: p.description,
          specs: p.specs,
        }))

      const prompt = `You are ZION Atelier's Head Stylist building a cohesive head-to-toe monochrome capsule outfit.
Anchor Piece (MUST remain the centerpiece):
${JSON.stringify({ id: String(anchor.id), name: anchor.name, category: anchor.category, price: anchor.price, description: anchor.description })}

Target Occasion: "${occasionObj.label}"

Available In-Stock Complementary Catalog Pieces (from OTHER categories):
${JSON.stringify(others)}

Select exactly 2 or 3 complementary pieces — EACH from a DIFFERENT category — to complete a balanced 3-to-4 piece outfit around the Anchor Piece.
Return STRICT JSON:
{
  "title": "Short editorial capsule title (3-5 words)",
  "stylistNote": "2-sentence luxury editorial styling rationale explaining silhouette balance and texture pairing.",
  "complementaryPicks": [
    { "productId": "exact-id", "reason": "Short 8-12 word reason why this pairs with the anchor" }
  ]
}`

      const aiRes = await callGeminiFlash({
        prompt,
        responseMimeType: 'application/json',
        temperature: 0.25,
        feature: 'capsule_outfit_builder',
        client,
      })

      const picks = Array.isArray(aiRes?.complementaryPicks) ? aiRes.complementaryPicks : []
      const seenCats = new Set([anchor.category])
      const resolvedPieces = [
        {
          role: 'Anchor Piece',
          product: anchor,
          reason: 'Your chosen centerpiece for this capsule look.',
          isAnchor: true,
        },
      ]

      for (const pick of picks) {
        const match = inStockCatalog.find((p) => String(p.id) === String(pick.productId))
        if (match && !seenCats.has(match.category)) {
          seenCats.add(match.category)
          resolvedPieces.push({
            role: match.category,
            product: match,
            reason: pick.reason || `Complements the ${anchor.name}.`,
            isAnchor: false,
          })
        }
      }

      if (resolvedPieces.length >= 3) {
        capsule = {
          title: aiRes.title || `${occasionObj.label} Capsule`,
          stylistNote:
            aiRes.stylistNote ||
            `Curated around ${anchor.name} for effortless ${occasionObj.label.toLowerCase()} wear.`,
          pieces: resolvedPieces.slice(0, 4),
        }
      }
    } catch (err) {
      console.warn('[Capsule Builder] Falling back to deterministic pairing:', err?.message)
    }
  }

  if (!capsule) {
    capsule = buildDeterministicCapsule(anchor, inStockCatalog, occasionObj)
  }

  try {
    sessionStorage.setItem(cacheKey, JSON.stringify(capsule))
  } catch {
    // Ignore storage errors
  }

  return { ...capsule, catalog: inStockCatalog }
}
