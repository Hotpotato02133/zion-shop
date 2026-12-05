// src/services/giftNoteService.js
import { supabase as defaultSupabase } from '../lib/supabaseClient'
import { isAiConfigured, callGeminiFlash, checkAndLogRateLimit } from './aiService'

export const GIFT_NOTE_TONES = [
  { id: 'minimalist', label: 'Minimalist' },
  { id: 'warm', label: 'Warm' },
  { id: 'celebratory', label: 'Celebratory' },
]

function buildFallbackGiftNote(cartItems, tone, occasion) {
  const firstItem = cartItems[0]?.name || 'this atelier piece'
  const occPhrase = occasion?.trim() ? ` for your ${occasion.trim().toLowerCase()}` : ''

  if (tone === 'warm') {
    return `Selected with you in mind${occPhrase} — may the ${firstItem} bring effortless comfort and quiet joy to every season ahead.`
  }
  if (tone === 'celebratory') {
    return `Here is to a milestone worth remembering${occPhrase}. Wishing you timeless moments ahead in ${firstItem}.`
  }
  return `Crafted to endure${occPhrase}. A timeless monochrome piece chosen for your wardrobe — wear it well.`
}

export async function generateGiftInscription({
  cartItems = [],
  tone = 'minimalist',
  occasion = '',
  userId = 'guest',
  client = defaultSupabase,
}) {
  const fallback = buildFallbackGiftNote(cartItems, tone, occasion)
  if (!isAiConfigured) return fallback

  try {
    await checkAndLogRateLimit(userId || 'guest', 'gift_inscription', 10, client)

    const itemsSummary = cartItems
      .slice(0, 4)
      .map((i) => `${i.name} (${i.category || 'Apparel'})`)
      .join(', ')

    const prompt = `Write a refined, luxury handwritten-card gift inscription (max 2 sentences, max 220 characters) for a ZION Atelier Privé matte-black gift box.
Items inside the gift box: ${itemsSummary || 'ZION Atelier piece'}
Tone: ${tone}
Occasion / Recipient context: ${occasion?.trim() || 'A thoughtful luxury gift'}

Avoid clichés and emojis. Return STRICT JSON:
{ "inscription": "your refined 1-2 sentence gift card message" }`

    const res = await callGeminiFlash({
      prompt,
      responseMimeType: 'application/json',
      temperature: 0.5,
      feature: 'gift_inscription',
      client,
    })

    if (res?.inscription && typeof res.inscription === 'string') {
      return res.inscription.trim()
    }
  } catch (err) {
    console.warn('[Gift Note AI] Fallback inscription used:', err?.message)
  }

  return fallback
}
