import { useState, useEffect } from 'react'
import { useUser } from '@clerk/clerk-react'
import { motion, AnimatePresence } from 'framer-motion'
import { Sparkles, X, RefreshCw, ShoppingBag, Check, Loader2, Layers } from 'lucide-react'
import { useApp } from '../../context/AppContext'
import { useCurrency } from '../../context/CurrencyContext'
import { useSupabase } from '../../context/SupabaseContext'
import {
  CAPSULE_OCCASIONS,
  buildAiCapsuleOutfit,
} from '../../services/outfitBuilderService'
import { normalizeCatalogProduct } from '../../services/aiService'

export function CapsuleOutfitBuilder({
  isOpen,
  anchorProduct,
  catalog = null,
  onClose,
}) {
  const { user } = useUser()
  const { supabase } = useSupabase()
  const { addToCart } = useApp()
  const { formatPrice } = useCurrency()

  const [occasion, setOccasion] = useState('weekend')
  const [capsule, setCapsule] = useState(null)
  const [fullCatalog, setFullCatalog] = useState([])
  const [loading, setLoading] = useState(false)
  const [addedAll, setAddedAll] = useState(false)
  const [addedSingle, setAddedSingle] = useState({})

  useEffect(() => {
    if (!isOpen || !anchorProduct) return undefined
    let cancelled = false

    setLoading(true)
    setAddedAll(false)
    buildAiCapsuleOutfit({
      anchorProduct,
      occasionId: occasion,
      catalogOverride: catalog,
      userId: user?.id || 'guest',
      client: supabase,
    })
      .then((res) => {
        if (cancelled || !res) return
        setCapsule({
          title: res.title,
          stylistNote: res.stylistNote,
          pieces: res.pieces || [],
        })
        setFullCatalog(res.catalog || [])
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [isOpen, anchorProduct, occasion, catalog, user?.id, supabase])

  const handleSwapSlot = (slotIdx) => {
    if (!capsule || !fullCatalog.length) return
    const targetSlot = capsule.pieces[slotIdx]
    if (!targetSlot || targetSlot.isAnchor) return

    const sameCategory = fullCatalog.filter(
      (p) => p.category === targetSlot.product.category && Number(p.stock ?? 10) > 0
    )
    if (sameCategory.length <= 1) return

    const currentIndex = sameCategory.findIndex(
      (p) => String(p.id) === String(targetSlot.product.id)
    )
    const nextProduct = sameCategory[(currentIndex + 1) % sameCategory.length]

    setCapsule((prev) => ({
      ...prev,
      pieces: prev.pieces.map((slot, i) =>
        i === slotIdx
          ? {
              ...slot,
              product: normalizeCatalogProduct(nextProduct),
              reason: `Swapped in ${nextProduct.name} for an alternative ${nextProduct.category.toLowerCase()} proportion.`,
            }
          : slot
      ),
    }))
    setAddedAll(false)
  }

  const handleAddSinglePiece = (product) => {
    const normalized = normalizeCatalogProduct(product)
    addToCart(normalized, 1)
    setAddedSingle((prev) => ({ ...prev, [normalized.id]: true }))
    setTimeout(() => {
      setAddedSingle((prev) => ({ ...prev, [normalized.id]: false }))
    }, 1600)
  }

  const handleAddCompleteLook = () => {
    if (!capsule?.pieces?.length) return
    capsule.pieces.forEach(({ product }) => {
      addToCart(normalizeCatalogProduct(product), 1)
    })
    setAddedAll(true)
    setTimeout(() => setAddedAll(false), 2200)
  }

  const totalPrice = (capsule?.pieces || []).reduce(
    (sum, slot) => sum + Number(slot.product?.price || 0),
    0
  )

  return (
    <AnimatePresence>
      {isOpen && anchorProduct && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-6">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-neutral-950/75 backdrop-blur-md"
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="AI Capsule Outfit Builder"
            initial={{ opacity: 0, scale: 0.96, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-4xl max-h-[90vh] bg-white text-neutral-950 rounded-[28px] border border-neutral-200 shadow-2xl overflow-hidden flex flex-col"
          >
            {/* Header */}
            <header className="px-6 py-5 border-b border-neutral-200/80 flex items-start justify-between gap-4 shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-neutral-950 text-white flex items-center justify-center shrink-0">
                  <Layers className="w-4 h-4" />
                </div>
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-neutral-500 block">
                    AI Capsule Outfit Builder
                  </span>
                  <h2 className="font-heading text-xl sm:text-2xl font-semibold tracking-tight text-neutral-950">
                    Style the {anchorProduct.name}
                  </h2>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close outfit builder"
                className="p-2 rounded-full hover:bg-neutral-100 text-neutral-500 hover:text-black transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>

            {/* Occasion Selector Bar */}
            <div className="px-6 py-3.5 bg-neutral-50 border-b border-neutral-200/80 flex flex-wrap items-center gap-2 shrink-0">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500 mr-1">
                Occasion:
              </span>
              {CAPSULE_OCCASIONS.map((occ) => (
                <button
                  key={occ.id}
                  type="button"
                  disabled={loading}
                  onClick={() => setOccasion(occ.id)}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                    occasion === occ.id
                      ? 'bg-neutral-950 text-white'
                      : 'bg-white text-neutral-700 border border-neutral-200 hover:border-neutral-950'
                  }`}
                >
                  {occ.label}
                </button>
              ))}
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {loading ? (
                <div className="py-16 flex flex-col items-center justify-center gap-3 text-neutral-500">
                  <Loader2 className="w-6 h-6 animate-spin text-neutral-950" />
                  <p className="text-xs font-medium uppercase tracking-widest">
                    Composing your monochrome capsule…
                  </p>
                </div>
              ) : capsule ? (
                <>
                  {/* Stylist Note */}
                  <div className="p-4 rounded-2xl bg-neutral-950 text-white flex items-start gap-3">
                    <Sparkles className="w-4 h-4 text-white shrink-0 mt-0.5" />
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
                        {capsule.title}
                      </p>
                      <p className="text-sm text-neutral-100 leading-relaxed mt-1">
                        {capsule.stylistNote}
                      </p>
                    </div>
                  </div>

                  {/* Capsule Slots Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    {capsule.pieces.map((slot, idx) => {
                      const p = slot.product
                      const imgSrc = p.image || p.image_url
                      const canSwap =
                        !slot.isAnchor &&
                        fullCatalog.filter(
                          (item) => item.category === p.category && Number(item.stock ?? 10) > 0
                        ).length > 1
                      const isAdded = Boolean(addedSingle[p.id])

                      return (
                        <div
                          key={`${slot.role}-${p.id}`}
                          className={`rounded-2xl border p-3 flex flex-col justify-between gap-3 transition-colors ${
                            slot.isAnchor
                              ? 'border-neutral-950 bg-neutral-50/70'
                              : 'border-neutral-200 bg-white hover:border-neutral-400'
                          }`}
                        >
                          <div className="space-y-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                                  slot.isAnchor
                                    ? 'bg-neutral-950 text-white'
                                    : 'bg-neutral-100 text-neutral-600'
                                }`}
                              >
                                {slot.role}
                              </span>
                              {canSwap && (
                                <button
                                  type="button"
                                  onClick={() => handleSwapSlot(idx)}
                                  title={`Swap ${p.category} piece`}
                                  className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500 hover:text-black transition-colors cursor-pointer"
                                >
                                  <RefreshCw className="w-3 h-3" />
                                  <span>Swap</span>
                                </button>
                              )}
                            </div>

                            <div className="aspect-[4/5] rounded-xl overflow-hidden bg-neutral-100">
                              {imgSrc && (
                                <img
                                  src={imgSrc}
                                  alt={p.name}
                                  className="w-full h-full object-cover"
                                />
                              )}
                            </div>

                            <div>
                              <p className="text-xs font-semibold text-neutral-950 line-clamp-1">
                                {p.name}
                              </p>
                              <p className="text-xs font-semibold text-neutral-800 tabular-nums mt-0.5">
                                {formatPrice(p.price || 0)}
                              </p>
                              <p className="text-[11px] text-neutral-500 leading-snug mt-1 line-clamp-2">
                                {slot.reason}
                              </p>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleAddSinglePiece(p)}
                            className="w-full py-2 rounded-xl border border-neutral-200 hover:border-neutral-950 hover:bg-neutral-950 hover:text-white text-neutral-900 text-[11px] font-semibold uppercase tracking-wider transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            {isAdded ? (
                              <>
                                <Check className="w-3.5 h-3.5" /> Added
                              </>
                            ) : (
                              <>
                                <ShoppingBag className="w-3.5 h-3.5" /> Add Piece
                              </>
                            )}
                          </button>
                        </div>
                      )
                    })}
                  </div>
                </>
              ) : null}
            </div>

            {/* Footer */}
            {capsule && !loading && (
              <footer className="px-6 py-4 border-t border-neutral-200/80 bg-neutral-50/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
                <div>
                  <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-500 block">
                    Complete Look · {capsule.pieces.length} Pieces
                  </span>
                  <span className="font-heading text-xl font-semibold text-neutral-950 tabular-nums">
                    {formatPrice(totalPrice)}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleAddCompleteLook}
                  className="px-6 py-3 rounded-2xl bg-neutral-950 text-white hover:bg-black text-xs font-semibold uppercase tracking-[0.16em] inline-flex items-center justify-center gap-2 transition-colors shadow-lg shadow-black/10 cursor-pointer"
                >
                  {addedAll ? (
                    <>
                      <Check className="w-4 h-4" />
                      <span>Complete Capsule Added to Bag</span>
                    </>
                  ) : (
                    <>
                      <ShoppingBag className="w-4 h-4" />
                      <span>Add Complete Look · {formatPrice(totalPrice, { compact: true })}</span>
                    </>
                  )}
                </button>
              </footer>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  )
}

export default CapsuleOutfitBuilder
