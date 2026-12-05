import { useState, useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { useUser } from '@clerk/clerk-react'
import { Sparkles, ShoppingBag, Heart, Layers, ArrowRight } from 'lucide-react'
import { useApp } from '../../context/AppContext'
import { useCurrency } from '../../context/CurrencyContext'
import { useSupabase } from '../../context/SupabaseContext'
import { getPersonalizedHomepageFeed } from '../../services/personalizationService'

export function PersonalizedHomepageFeed({
  catalogFallback = null,
  onAddToCart,
  onToggleWishlist,
  isItemInWishlist,
  onOpenCapsuleBuilder,
}) {
  const { user } = useUser()
  const { cart, wishlist } = useApp()
  const { formatPrice } = useCurrency()
  const { supabase } = useSupabase()

  const [feed, setFeed] = useState({ products: [], mode: 'editorial', reason: '' })
  const [loading, setLoading] = useState(true)

  const latestRef = useRef({ cart, wishlist, catalogFallback })
  latestRef.current = { cart, wishlist, catalogFallback }

  const userId = user?.id || 'guest'
  const signalKey = `${userId}_${cart.map((i) => i.productId ?? i.id).join(',')}_${wishlist
    .map((i) => i.productId ?? i.id)
    .join(',')}`

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    const { cart: curCart, wishlist: curWishlist, catalogFallback: curFallback } = latestRef.current

    getPersonalizedHomepageFeed({
      userId,
      cart: curCart,
      wishlist: curWishlist,
      catalogFallback: curFallback,
      client: supabase,
      limit: 4,
    })
      .then((res) => {
        if (!cancelled && res) setFeed(res)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [signalKey, userId, supabase])

  if (!loading && feed.products.length === 0) return null

  return (
    <section className="w-full py-16 lg:py-24 bg-white border-b border-neutral-100">
      <div className="w-full max-w-7xl 2xl:max-w-screen-2xl mx-auto px-4 sm:px-6 md:px-8 lg:px-12 xl:px-16">
        {/* Editorial Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-10">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-neutral-950 text-white text-[11px] font-semibold uppercase tracking-[0.16em]">
              <Sparkles className="w-3 h-3" />
              <span>
                {feed.mode === 'pgvector'
                  ? 'AI Vector Curation'
                  : feed.mode === 'affinity'
                  ? 'Personalized For You'
                  : 'Silhouette Edit'}
              </span>
            </div>
            <h2 className="font-heading text-3xl sm:text-4xl font-semibold tracking-tight text-neutral-950">
              Curated For Your Silhouette
            </h2>
            {feed.reason && (
              <p className="text-sm text-neutral-500 max-w-xl">{feed.reason}</p>
            )}
          </div>

          <Link
            to="/products"
            className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-neutral-950 hover:text-neutral-600 transition-colors group"
          >
            <span>Explore Full Archive</span>
            <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
          </Link>
        </div>

        {/* 4-Column Product Grid */}
        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="rounded-2xl border border-neutral-100 bg-neutral-50 aspect-[3/4] animate-pulse"
              />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {feed.products.map((product) => {
              const wishlisted = isItemInWishlist?.(product.id)
              return (
                <article
                  key={product.id}
                  className="group rounded-2xl border border-neutral-100 hover:border-neutral-300 bg-white overflow-hidden transition-all duration-300 flex flex-col justify-between shadow-sm hover:shadow-[0_14px_40px_-15px_rgba(0,0,0,0.12)]"
                >
                  <div>
                    <div className="relative aspect-[4/5] bg-neutral-100 overflow-hidden">
                      <Link to={`/products?search=${encodeURIComponent(product.name)}`}>
                        <img
                          src={product.image || product.image_url}
                          alt={product.name}
                          loading="lazy"
                          className="w-full h-full object-cover object-center transition-transform duration-700 group-hover:scale-105"
                        />
                      </Link>

                      <div className="absolute top-3 left-3 flex items-center gap-1.5">
                        {product.tag && (
                          <span className="px-2.5 py-1 rounded bg-neutral-950 text-white text-[10px] font-semibold uppercase tracking-wider">
                            {product.tag}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => onToggleWishlist?.(product)}
                        aria-label={`Save ${product.name} to wishlist`}
                        className={`absolute top-3 right-3 w-8 h-8 rounded-full flex items-center justify-center backdrop-blur-md transition-colors cursor-pointer ${
                          wishlisted
                            ? 'bg-neutral-950 text-white'
                            : 'bg-white/90 text-neutral-800 hover:bg-neutral-950 hover:text-white'
                        }`}
                      >
                        <Heart className={`w-3.5 h-3.5 ${wishlisted ? 'fill-current' : ''}`} />
                      </button>
                    </div>

                    <div className="p-4 space-y-1">
                      <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-400">
                        {product.category}
                      </span>
                      <Link
                        to={`/products?search=${encodeURIComponent(product.name)}`}
                        className="block font-heading text-sm font-semibold text-neutral-950 hover:underline line-clamp-1"
                      >
                        {product.name}
                      </Link>
                      <div className="flex items-baseline gap-2 pt-0.5 tabular-nums">
                        <span className="text-sm font-semibold text-neutral-950">
                          {formatPrice(product.price || 0)}
                        </span>
                        {product.originalPrice && product.originalPrice > product.price && (
                          <span className="text-xs text-neutral-400 line-through">
                            {formatPrice(product.originalPrice, { compact: true })}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="px-4 pb-4 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onAddToCart?.(product)}
                      className="flex-1 py-2.5 px-3 rounded-xl bg-neutral-950 text-white hover:bg-black text-[11px] font-semibold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <ShoppingBag className="w-3.5 h-3.5" />
                      <span>Add</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenCapsuleBuilder?.(product)}
                      title="Build a complete capsule outfit around this piece"
                      className="py-2.5 px-3 rounded-xl border border-neutral-200 hover:border-neutral-950 text-neutral-900 text-[11px] font-semibold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Layers className="w-3.5 h-3.5" />
                      <span>Style</span>
                    </button>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}

export default PersonalizedHomepageFeed
