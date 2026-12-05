// src/services/sizeFitService.js
import { supabase as defaultSupabase } from '../lib/supabaseClient'
import {
  isAiConfigured,
  callGeminiFlash,
  checkAndLogRateLimit,
  formatSpecsLines,
} from './aiService'

const ALPHA_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL']

function shiftAlphaSize(size, delta, availableSizes) {
  const pool = Array.isArray(availableSizes) && availableSizes.length > 0
    ? availableSizes
    : ALPHA_SIZES
  const idx = pool.findIndex((s) => s.toUpperCase() === String(size || '').toUpperCase())
  if (idx === -1) return pool[Math.floor(pool.length / 2)] || size || 'M'
  const next = Math.min(pool.length - 1, Math.max(0, idx + delta))
  return pool[next]
}

function resolveBaselineSize(product, availableSizes, profile) {
  const category = String(product?.category || '').toLowerCase()
  const fitSpec = String(product?.specs?.Fit || '').toLowerCase()
  const sizesSpec = String(product?.specs?.Sizes || '')
  const silhouette = String(profile?.silhouette || 'Tailored').toLowerCase()

  if (/one size/i.test(sizesSpec) || category === 'accessories') {
    return {
      recommendedSize: 'One Size',
      confidence: 96,
      rationale:
        'This atelier piece is engineered in a calibrated universal proportion designed to suit all builds.',
      alternativeTip: 'Check exact dimensions in Details & Care below.',
    }
  }

  if (category === 'footwear') {
    const savedFoot = profile?.footwear_size || 'EU 42 / US 9'
    const usMatch = savedFoot.match(/US\s*([\d.]+)/i)
    const usLabel = usMatch ? `US ${usMatch[1]}` : savedFoot
    return {
      recommendedSize: usLabel,
      confidence: 90,
      rationale: `Matched to your saved atelier footwear profile (${savedFoot}). Our footwear lasts run true to standard US sizing.`,
      alternativeTip: 'If between half sizes or wearing thick socks, size up 0.5.',
    }
  }

  // Waist-numbered denim/bottoms (e.g., "24-32 (Waist)")
  if (category === 'bottoms' && /waist|\d{2}\s*-\s*\d{2}/i.test(sizesSpec)) {
    const waist = Number(profile?.bottom_size || 30)
    const wantsRelaxed = silhouette.includes('relaxed') || silhouette.includes('oversized')
    const isSkinny = fitSpec.includes('skinny') || fitSpec.includes('slim')
    const adjusted = wantsRelaxed && isSkinny ? Math.min(34, waist + 1) : waist
    return {
      recommendedSize: `${adjusted}W`,
      confidence: 89,
      rationale:
        wantsRelaxed && isSkinny
          ? `Adjusted +1" from your saved ${waist}W profile because this piece has a ${product?.specs?.Fit || 'slim'} cut and you prefer a relaxed drape.`
          : `Matched directly to your saved ${waist}W waist profile with a ${product?.specs?.Fit || 'tailored'} rise.`,
      alternativeTip: 'Stretch-cotton denim softens ~0.5" after two wears.',
    }
  }

  // Standard alpha sizing (XS–XXL)
  let base = profile?.top_size || 'M'
  if (profile?.heightCm && profile?.weightKg) {
    const h = Number(profile.heightCm)
    const w = Number(profile.weightKg)
    if (h > 0 && w > 0) {
      if (w < 58 && h < 168) base = 'XS'
      else if (w < 68 && h < 174) base = 'S'
      else if (w < 78 && h < 181) base = 'M'
      else if (w < 89 && h < 187) base = 'L'
      else if (w < 100) base = 'XL'
      else base = 'XXL'
    }
  }

  let delta = 0
  let note = `Aligned with your saved ${base} atelier size`
  const wantsTailored = silhouette.includes('tailored') || silhouette.includes('classic')
  const wantsOversized = silhouette.includes('oversized')
  const wantsRelaxed = silhouette.includes('relaxed')

  if ((fitSpec.includes('fitted') || fitSpec.includes('cropped')) && (wantsRelaxed || wantsOversized)) {
    delta = 1
    note = `Sized up from your usual ${base} because this silhouette is cut "${product?.specs?.Fit}" and your profile favors a ${profile?.silhouette || 'relaxed'} drape`
  } else if (fitSpec.includes('oversized') && wantsTailored) {
    delta = -1
    note = `Sized down from your usual ${base} because this garment has an intentionally oversized drop-shoulder cut and your profile favors a tailored line`
  }

  const chosen = shiftAlphaSize(base, delta, availableSizes)
  return {
    recommendedSize: chosen,
    confidence: delta === 0 ? 91 : 86,
    rationale: `${note}.`,
    alternativeTip:
      delta >= 0
        ? `Prefer a closer architectural fit? Try ${shiftAlphaSize(chosen, -1, availableSizes)}.`
        : `Prefer an intentional boxy drape? Stay true to ${base}.`,
  }
}

export async function getAiSizeRecommendation({
  product,
  availableSizes = null,
  profile = {},
  userId = 'guest',
  client = defaultSupabase,
}) {
  if (!product) return null

  const cacheKey = `zion_fit_${product.id}_${profile.top_size || ''}_${profile.bottom_size || ''}_${profile.footwear_size || ''}_${profile.silhouette || ''}_${profile.heightCm || ''}_${profile.weightKg || ''}`

  try {
    const cachedRaw = sessionStorage.getItem(cacheKey)
    if (cachedRaw) {
      const parsed = JSON.parse(cachedRaw)
      if (parsed?.recommendedSize) return parsed
    }
  } catch {
    // Ignore storage read errors
  }

  const baseline = resolveBaselineSize(product, availableSizes, profile)
  let result = baseline

  if (isAiConfigured) {
    try {
      await checkAndLogRateLimit(userId || 'guest', 'size_fit_advisor', 12, client)

      const specsLines = formatSpecsLines(product.specs).join('; ')
      const reviewFitNotes = product.ai_review_summary?.cons?.join('; ') || ''

      const prompt = `You are ZION Atelier's Master Bespoke Tailor & Fit Advisor.
Product: "${product.name}" (${product.category || 'Apparel'})
Garment Specs: ${specsLines || 'Standard atelier tailoring'}
Verified Buyer Fit Notes: ${reviewFitNotes || 'True to size with structured finish'}
Selectable Size Options: ${Array.isArray(availableSizes) && availableSizes.length > 0 ? availableSizes.join(', ') : product.specs?.Sizes || 'Standard sizes'}

Client Sizing Profile:
- Saved Top Size: ${profile.top_size || 'M'}
- Saved Bottom Waist: ${profile.bottom_size || '32'}
- Saved Footwear: ${profile.footwear_size || 'EU 42 / US 9'}
- Preferred Silhouette: ${profile.silhouette || 'Classic tailored'}
${profile.heightCm ? `- Height: ${profile.heightCm} cm` : ''}
${profile.weightKg ? `- Weight: ${profile.weightKg} kg` : ''}

Return STRICT JSON:
{
  "recommendedSize": "${Array.isArray(availableSizes) && availableSizes.length > 0 ? 'MUST be one exact value from Selectable Size Options' : 'best size label'}",
  "confidence": 90,
  "rationale": "1-2 concise tailor sentences referencing garment cut/fabric and client preference",
  "alternativeTip": "1 short line on when to size up or down"
}`

      const aiRes = await callGeminiFlash({
        prompt,
        responseMimeType: 'application/json',
        temperature: 0.15,
        feature: 'size_fit_advisor',
        client,
      })

      if (aiRes?.recommendedSize) {
        let safeSize = String(aiRes.recommendedSize).trim()
        if (Array.isArray(availableSizes) && availableSizes.length > 0) {
          const exact = availableSizes.find(
            (s) => s.toUpperCase() === safeSize.toUpperCase()
          )
          safeSize = exact || baseline.recommendedSize
        }
        result = {
          recommendedSize: safeSize,
          confidence: Math.min(98, Math.max(70, Number(aiRes.confidence) || 88)),
          rationale: aiRes.rationale || baseline.rationale,
          alternativeTip: aiRes.alternativeTip || baseline.alternativeTip,
        }
      }
    } catch (err) {
      console.warn('[Zion Fit Advisor] Using deterministic tailor fallback:', err?.message)
    }
  }

  try {
    sessionStorage.setItem(cacheKey, JSON.stringify(result))
  } catch {
    // Ignore storage quota errors
  }

  return result
}
