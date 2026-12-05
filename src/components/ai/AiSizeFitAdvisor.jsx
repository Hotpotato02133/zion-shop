import { useState, useEffect, useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useUser } from '@clerk/clerk-react'
import { Scissors, Sparkles, Check, Loader2, ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react'
import { useSupabase } from '../../context/SupabaseContext'
import { getCustomerPreferences } from '../../lib/settings'
import { getAiSizeRecommendation } from '../../services/sizeFitService'

const DRAPE_OPTIONS = [
  { label: 'Tailored', value: 'Classic tailored (Structured fit)' },
  { label: 'Relaxed', value: 'Relaxed drop-shoulder (Everyday drape)' },
  { label: 'Oversized', value: 'Oversized atelier (Avant-garde silhouette)' },
]

export function AiSizeFitAdvisor({
  product,
  availableSizes = null,
  selectedSize = null,
  onApplySize,
}) {
  const { user, isSignedIn } = useUser()
  const { supabase } = useSupabase()

  const savedPrefs = useMemo(() => getCustomerPreferences(user?.id), [user?.id])

  const [isOpen, setIsOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [recommendation, setRecommendation] = useState(null)
  const [showRefine, setShowRefine] = useState(false)
  const [heightCm, setHeightCm] = useState('')
  const [weightKg, setWeightKg] = useState('')
  const [drape, setDrape] = useState(savedPrefs.silhouette || DRAPE_OPTIONS[0].value)

  // Reset when product changes
  useEffect(() => {
    setIsOpen(false)
    setRecommendation(null)
    setShowRefine(false)
  }, [product?.id])

  const runAdvisor = async (overrides = {}) => {
    if (!product || loading) return
    setLoading(true)
    try {
      const rec = await getAiSizeRecommendation({
        product,
        availableSizes,
        profile: {
          ...savedPrefs,
          silhouette: overrides.drape ?? drape,
          heightCm: overrides.heightCm ?? heightCm,
          weightKg: overrides.weightKg ?? weightKg,
        },
        userId: user?.id || 'guest',
        client: supabase,
      })
      setRecommendation(rec)
    } finally {
      setLoading(false)
    }
  }

  const handleToggle = () => {
    const next = !isOpen
    setIsOpen(next)
    if (next && !recommendation) {
      runAdvisor()
    }
  }

  const canApply =
    recommendation?.recommendedSize &&
    Array.isArray(availableSizes) &&
    availableSizes.some(
      (s) => s.toUpperCase() === String(recommendation.recommendedSize).toUpperCase()
    )

  const isApplied =
    canApply &&
    String(selectedSize || '').toUpperCase() ===
      String(recommendation.recommendedSize).toUpperCase()

  return (
    <div className="mb-5">
      <button
        type="button"
        onClick={handleToggle}
        className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border border-neutral-200 bg-neutral-50/80 hover:border-neutral-950 transition-colors text-left cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-6 h-6 rounded-lg bg-neutral-950 text-white flex items-center justify-center shrink-0">
            <Scissors className="w-3 h-3" />
          </span>
          <div className="min-w-0">
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-950 flex items-center gap-1.5">
              AI Size &amp; Fit Advisor
              {recommendation?.recommendedSize && (
                <span className="px-2 py-0.5 rounded-full bg-neutral-950 text-white text-[10px] tracking-normal normal-case font-semibold">
                  Best fit: {recommendation.recommendedSize}
                </span>
              )}
            </span>
            <span className="text-[11px] text-neutral-500 block truncate">
              {isSignedIn
                ? `Using your saved profile (${savedPrefs.top_size} · ${savedPrefs.bottom_size}W)`
                : 'Personalized fit analysis from fabric cut & buyer reviews'}
            </span>
          </div>
        </div>
        {isOpen ? (
          <ChevronUp className="w-4 h-4 text-neutral-500 shrink-0" />
        ) : (
          <ChevronDown className="w-4 h-4 text-neutral-500 shrink-0" />
        )}
      </button>

      {isOpen && (
        <div className="mt-2 p-4 rounded-2xl border border-neutral-200 bg-white space-y-3.5">
          {loading ? (
            <div className="flex items-center gap-2 text-xs text-neutral-500 py-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-neutral-950" />
              <span>Analyzing garment drape, material &amp; your sizing profile…</span>
            </div>
          ) : recommendation ? (
            <>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
                      Recommended Size
                    </span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-neutral-100 text-neutral-700 tabular-nums">
                      {recommendation.confidence}% match
                    </span>
                  </div>
                  <p className="font-heading text-xl font-semibold text-neutral-950 mt-0.5">
                    {recommendation.recommendedSize}
                  </p>
                </div>

                {canApply && (
                  <button
                    type="button"
                    onClick={() => onApplySize?.(recommendation.recommendedSize)}
                    className={`px-3.5 py-2 rounded-xl text-[11px] font-semibold uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
                      isApplied
                        ? 'bg-neutral-100 text-neutral-900 border border-neutral-300'
                        : 'bg-neutral-950 text-white hover:bg-black'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{isApplied ? 'Selected' : `Apply ${recommendation.recommendedSize}`}</span>
                  </button>
                )}
              </div>

              <p className="text-xs text-neutral-700 leading-relaxed">
                {recommendation.rationale}
              </p>

              {recommendation.alternativeTip && (
                <p className="text-[11px] text-neutral-500 border-t border-neutral-100 pt-2">
                  <strong className="text-neutral-800">Tailor note:</strong>{' '}
                  {recommendation.alternativeTip}
                </p>
              )}
            </>
          ) : null}

          {/* Refine Measurements / Silhouette Drawer */}
          <div className="pt-2 border-t border-neutral-100 flex items-center justify-between gap-2 text-[11px]">
            <button
              type="button"
              onClick={() => setShowRefine((prev) => !prev)}
              className="inline-flex items-center gap-1 font-semibold text-neutral-700 hover:text-black cursor-pointer"
            >
              <SlidersHorizontal className="w-3 h-3" />
              <span>{showRefine ? 'Hide adjustments' : 'Fine-tune height / drape'}</span>
            </button>
            <Link
              to="/settings?tab=sizing"
              className="text-neutral-500 hover:text-black underline underline-offset-2"
            >
              Edit saved profile
            </Link>
          </div>

          {showRefine && (
            <div className="p-3 rounded-xl bg-neutral-50 border border-neutral-200/80 space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <label className="block">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500 block mb-1">
                    Height (cm)
                  </span>
                  <input
                    type="number"
                    min="140"
                    max="215"
                    placeholder="e.g. 175"
                    value={heightCm}
                    onChange={(e) => setHeightCm(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs text-neutral-950 focus:outline-none focus:border-black"
                  />
                </label>
                <label className="block">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500 block mb-1">
                    Weight (kg)
                  </span>
                  <input
                    type="number"
                    min="40"
                    max="150"
                    placeholder="e.g. 70"
                    value={weightKg}
                    onChange={(e) => setWeightKg(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs text-neutral-950 focus:outline-none focus:border-black"
                  />
                </label>
              </div>

              <div>
                <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500 block mb-1.5">
                  Preferred Drape
                </span>
                <div className="flex gap-1.5">
                  {DRAPE_OPTIONS.map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => setDrape(opt.value)}
                      className={`flex-1 py-1.5 px-2 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                        drape === opt.value
                          ? 'bg-neutral-950 text-white border-neutral-950'
                          : 'bg-white text-neutral-700 border-neutral-200 hover:border-neutral-400'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={() => runAdvisor({ drape, heightCm, weightKg })}
                className="w-full py-2 rounded-xl bg-neutral-950 text-white text-[11px] font-semibold uppercase tracking-wider hover:bg-black disabled:opacity-50 inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <Sparkles className="w-3 h-3" />
                <span>Recalculate My Fit</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default AiSizeFitAdvisor
