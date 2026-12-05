import React, { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth, useUser } from '@clerk/clerk-react'
import { motion, AnimatePresence } from 'framer-motion'
import { 
  Minus, 
  Plus, 
  Trash2, 
  ShoppingBag, 
  ArrowRight, 
  ShieldCheck, 
  Truck, 
  RotateCcw, 
  Tag, 
  X, 
  CreditCard, 
  Lock, 
  Gift,
  UserPlus,
  Sparkles,
  Loader2
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import { useCurrency } from '../context/CurrencyContext'
import { useSupabase } from '../context/SupabaseContext'
import CheckoutSteps from '../components/CheckoutSteps'
import { SmartCrossSellSection } from '../components/ai/SmartCrossSellSection'
import { GIFT_NOTE_TONES, generateGiftInscription } from '../services/giftNoteService'
import { FREE_SHIPPING_OVER, PROMOS, computeTotals, saveCheckoutExtras, toPrice } from '../lib/pricing'
import { loginUrlFor, rememberRedirect } from '../lib/redirect'

const Cart = () => {
  const { cart, updateCartQuantity, removeFromCart } = useApp()
  const { formatPrice } = useCurrency()
  const { supabase } = useSupabase()
  const { isLoaded, isSignedIn } = useAuth()
  const { user } = useUser()
  const navigate = useNavigate()

  // Promo code state
  const [promoCode, setPromoCode] = useState('')
  const [appliedPromo, setAppliedPromo] = useState(null)
  const [promoError, setPromoError] = useState('')

  // Gift option & AI Inscription Writer
  const [isGiftWrapped, setIsGiftWrapped] = useState(false)
  const [giftNote, setGiftNote] = useState('')
  const [giftTone, setGiftTone] = useState('minimalist')
  const [giftOccasion, setGiftOccasion] = useState('')
  const [composingGift, setComposingGift] = useState(false)

  const handleComposeGiftNote = async () => {
    if (composingGift) return
    setComposingGift(true)
    try {
      const inscription = await generateGiftInscription({
        cartItems: cart,
        tone: giftTone,
        occasion: giftOccasion,
        userId: user?.id || 'guest',
        client: supabase
      })
      if (inscription) setGiftNote(inscription)
    } finally {
      setComposingGift(false)
    }
  }

  // Animation variants
  const fadeInUp = {
    hidden: { opacity: 0, y: 25 },
    visible: { opacity: 1, y: 0, transition: { duration: 0.5, ease: "easeOut" } }
  }

  const staggerChildren = {
    hidden: { opacity: 0 },
    visible: {
      opacity: 1,
      transition: {
        staggerChildren: 0.08,
        delayChildren: 0.1
      }
    }
  }

  const { subtotal, discount: discountAmount, tax, shipping, total } = computeTotals(cart, appliedPromo)

  // Promo Code Handler
  const handleApplyPromo = (e) => {
    e.preventDefault()
    setPromoError('')
    const code = promoCode.trim().toUpperCase()

    if (PROMOS[code]) {
      setAppliedPromo(PROMOS[code])
      setPromoCode('')
    } else {
      setPromoError('Invalid privilege code. Try "ZION10" or "ATELIER"')
    }
  }

  const handleRemovePromo = () => {
    setAppliedPromo(null)
    setPromoError('')
  }

  // Checkout requires an account: guests are sent to login and brought straight back to /checkout
  const handleCheckout = () => {
    saveCheckoutExtras({ promo: appliedPromo?.code, giftNote: isGiftWrapped ? giftNote : '' })
    if (isSignedIn) {
      navigate('/checkout')
      return
    }
    rememberRedirect('/checkout')
    navigate(loginUrlFor('/checkout'))
  }

  const handleCreateAccount = () => {
    saveCheckoutExtras({ promo: appliedPromo?.code, giftNote: isGiftWrapped ? giftNote : '' })
    rememberRedirect('/checkout')
    navigate('/signup?redirect=' + encodeURIComponent('/checkout'))
  }

  // Empty State
  if (cart.length === 0) {
    return (
      <div className="min-h-[80vh] w-full flex items-center justify-center py-16 bg-white text-neutral-950 font-body overflow-x-clip">
        <div className="w-full max-w-lg mx-auto px-4 sm:px-6 text-center">
          <motion.div
            initial="hidden"
            animate="visible"
            variants={staggerChildren}
            className="space-y-6"
          >
            <motion.div variants={fadeInUp} className="w-24 h-24 rounded-full bg-neutral-50 border border-neutral-100 flex items-center justify-center mx-auto text-neutral-400 shadow-sm">
              <ShoppingBag size={38} strokeWidth={1.5} />
            </motion.div>

            <motion.div variants={fadeInUp} className="space-y-2">
              <span className="text-xs font-semibold uppercase tracking-widest text-neutral-400">Bag Overview</span>
              <h1 className="font-heading text-4xl sm:text-5xl font-semibold tracking-tight">
                Your Bag is Empty
              </h1>
              <p className="text-neutral-500 text-sm sm:text-base font-light leading-relaxed max-w-sm mx-auto">
                Discover our curated catalog of everyday apparel, footwear, and finishing accessories.
              </p>
            </motion.div>

            <motion.div variants={fadeInUp} className="pt-4">
              <Link to="/products">
                <motion.button
                  whileHover={{ scale: 1.03 }}
                  whileTap={{ scale: 0.98 }}
                  className="bg-neutral-950 text-white px-8 py-4 rounded-full text-xs font-semibold tracking-wider uppercase shadow-lg shadow-black/10 hover:bg-black transition-colors inline-flex items-center gap-2"
                >
                  <span>Explore The Collection</span>
                  <ArrowRight size={16} />
                </motion.button>
              </Link>
            </motion.div>
          </motion.div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen w-full pt-10 pb-20 bg-white text-neutral-950 font-body overflow-x-clip">
      <div className="w-full max-w-7xl 2xl:max-w-screen-2xl mx-auto px-4 sm:px-6 md:px-8 lg:px-12 xl:px-16">

        {/* Header */}
        <motion.div
          initial="hidden"
          animate="visible"
          variants={staggerChildren}
          className="mb-10 border-b border-neutral-100 pb-8 flex flex-col sm:flex-row sm:items-end justify-between gap-4"
        >
          <div>
            <motion.div variants={fadeInUp} className="mb-5">
              <CheckoutSteps current={0} />
            </motion.div>
            <motion.span variants={fadeInUp} className="text-xs uppercase tracking-widest font-semibold text-neutral-400 block mb-2">
              Private Order
            </motion.span>
            <motion.h1
              variants={fadeInUp}
              className="font-heading text-4xl sm:text-5xl font-semibold tracking-tight"
            >
              Shopping Bag
            </motion.h1>
          </div>

          <motion.div variants={fadeInUp} className="text-sm text-neutral-500">
            {cart.reduce((t, i) => t + i.quantity, 0)} {cart.reduce((t, i) => t + i.quantity, 0) === 1 ? 'Piece' : 'Pieces'} Selected
          </motion.div>
        </motion.div>

        {/* Main 2-Column Cart Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
          
          {/* Left Column: Line Items & Packaging (7 cols) */}
          <div className="lg:col-span-7 space-y-6">
            
            <AnimatePresence>
              {cart.map((item) => {
                const itemPrice = toPrice(item.price)
                const itemLineTotal = itemPrice * item.quantity

                return (
                  <motion.div
                    key={item.productId || item.id}
                    layout
                    initial={{ opacity: 0, y: 15 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, x: -30 }}
                    transition={{ duration: 0.3 }}
                    className="p-5 sm:p-6 rounded-[24px] border border-neutral-100 bg-white hover:border-neutral-200 hover:shadow-[0_8px_30px_-12px_rgba(0,0,0,0.12)] shadow-sm transition-all duration-300"
                  >
                    <div className="flex flex-col sm:flex-row gap-5 sm:gap-6 items-start">

                      {/* Product Thumbnail */}
                      <Link to={`/products?search=${encodeURIComponent(item.name)}`} className="shrink-0 w-24 sm:w-28 aspect-[4/5] rounded-2xl overflow-hidden bg-neutral-100 group">
                        <img
                          src={item.image}
                          alt={item.name}
                          className="w-full h-full object-cover object-center transition-transform duration-500 group-hover:scale-105"
                        />
                      </Link>

                      {/* Details & Quantities */}
                      <div className="flex-1 min-w-0 space-y-3">
                        <div className="flex items-start justify-between gap-4">
                          <div>
                            {item.category && (
                              <span className="text-xs uppercase tracking-wider font-medium text-neutral-400 block mb-1">
                                {item.category}
                              </span>
                            )}
                            <h3 className="font-heading text-base font-medium text-neutral-950 line-clamp-1">
                              {item.name}
                            </h3>
                          </div>

                          {/* Remove Button */}
                          <button
                            onClick={() => removeFromCart(item.productId || item.id)}
                            className="p-2 text-neutral-400 hover:text-red-500 rounded-full hover:bg-red-50 transition-colors shrink-0"
                            title="Remove piece"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>

                        {/* Price Breakdown */}
                        <div className="flex items-baseline gap-2">
                          <span className="text-sm font-medium tabular-nums text-neutral-900">{formatPrice(itemPrice)}</span>
                          <span className="text-xs text-neutral-400 font-light">each</span>
                        </div>

                        {/* Quantity Controls & Line Total */}
                        <div className="flex items-center justify-between pt-3 border-t border-neutral-50">
                          <div className="flex items-center border border-neutral-200 rounded-2xl">
                            <button
                              onClick={() => updateCartQuantity(item.productId || item.id, item.quantity - 1)}
                              className="p-2.5 text-neutral-500 hover:text-black transition-colors"
                              title="Decrease"
                            >
                              <Minus size={12} />
                            </button>
                            <span className="w-7 text-center text-xs font-medium tabular-nums">
                              {item.quantity}
                            </span>
                            <button
                              onClick={() => updateCartQuantity(item.productId || item.id, item.quantity + 1)}
                              className="p-2.5 text-neutral-500 hover:text-black transition-colors"
                              title="Increase"
                            >
                              <Plus size={12} />
                            </button>
                          </div>

                          <div className="font-heading text-base font-medium tabular-nums text-neutral-950">
                            {formatPrice(itemLineTotal)}
                          </div>
                        </div>

                      </div>

                    </div>
                  </motion.div>
                )
              })}
            </AnimatePresence>

            {/* Bespoke Gift Packaging Toggle */}
            <div className="p-5 sm:p-6 rounded-[24px] border border-neutral-100 bg-neutral-50/60 space-y-4">
              <label className="flex items-center justify-between cursor-pointer gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-white border border-neutral-200 flex items-center justify-center text-neutral-900 shrink-0">
                    <Gift size={18} />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-neutral-950">Complimentary Atelier Gift Packaging</p>
                    <p className="text-xs text-neutral-500 font-light">Matte black ribbon box with personalized wax seal certificate.</p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={isGiftWrapped}
                  onChange={(e) => setIsGiftWrapped(e.target.checked)}
                  className="w-5 h-5 rounded border-neutral-300 text-black focus:ring-black cursor-pointer shrink-0"
                />
              </label>

              {isGiftWrapped && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  className="pt-2 space-y-3"
                >
                  {/* AI Editorial Gift Inscription Writer */}
                  <div className="p-3.5 rounded-2xl bg-white border border-neutral-200/80 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-500 inline-flex items-center gap-1.5">
                        <Sparkles size={12} className="text-neutral-950" />
                        AI Editorial Inscription Writer
                      </span>
                      <div className="flex items-center gap-1">
                        {GIFT_NOTE_TONES.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setGiftTone(t.id)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                              giftTone === t.id
                                ? 'bg-neutral-950 text-white'
                                : 'bg-neutral-100 text-neutral-600 hover:text-black'
                            }`}
                          >
                            {t.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={giftOccasion}
                        onChange={(e) => setGiftOccasion(e.target.value)}
                        placeholder="Occasion or recipient (e.g., Birthday, Anniversary)..."
                        className="flex-1 px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-black"
                      />
                      <button
                        type="button"
                        disabled={composingGift}
                        onClick={handleComposeGiftNote}
                        className="px-4 py-2 rounded-xl bg-neutral-950 text-white hover:bg-black disabled:opacity-50 text-[11px] font-semibold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 transition-colors shrink-0 cursor-pointer"
                      >
                        {composingGift ? (
                          <>
                            <Loader2 size={13} className="animate-spin" />
                            <span>Composing…</span>
                          </>
                        ) : (
                          <>
                            <Sparkles size={13} />
                            <span>Compose with AI</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  <textarea
                    placeholder="Enter your personalized gift inscription (optional)..."
                    value={giftNote}
                    onChange={(e) => setGiftNote(e.target.value)}
                    rows={3}
                    className="w-full p-3.5 rounded-2xl bg-white border border-neutral-200 text-xs focus:outline-none focus:ring-2 focus:ring-black"
                  />
                </motion.div>
              )}
            </div>

            {/* Delivery Guarantee Pill */}
            <div className="p-4 rounded-2xl bg-neutral-50 border border-neutral-100 text-xs text-neutral-600 space-y-2.5">
              <div className="flex items-center gap-3">
                <Truck size={18} className="text-neutral-900 shrink-0" />
                <span>
                  {subtotal > FREE_SHIPPING_OVER
                    ? 'You have unlocked free shipping.'
                    : `Add ${formatPrice(FREE_SHIPPING_OVER - subtotal + 0.01)} more to unlock free shipping.`}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-neutral-200 overflow-hidden" role="progressbar" aria-valuenow={Math.min(100, Math.round((subtotal / FREE_SHIPPING_OVER) * 100))} aria-valuemin={0} aria-valuemax={100} aria-label="Progress to free shipping">
                <div className="h-full bg-neutral-950 transition-all duration-500" style={{ width: `${Math.min(100, (subtotal / FREE_SHIPPING_OVER) * 100)}%` }} />
              </div>
            </div>

            {/* AI "Complete the Look" Smart Cross-Sell */}
            <SmartCrossSellSection />

          </div>

          {/* Right Column: Order Summary & Checkout Trigger (5 cols) */}
          <div className="lg:col-span-5">
            <div className="p-7 sm:p-8 rounded-[28px] border border-neutral-100 bg-white shadow-[0_20px_60px_-20px_rgba(0,0,0,0.15)] space-y-6 sticky top-28">

              <h2 className="font-heading text-xl font-semibold tracking-tight text-neutral-950">Order Summary</h2>

              {/* Price Rows */}
              <div className="space-y-3.5 text-sm">
                <div className="flex justify-between">
                  <span className="text-neutral-500">Subtotal</span>
                  <span className="font-medium tabular-nums text-neutral-900">{formatPrice(subtotal)}</span>
                </div>

                {appliedPromo && (
                  <div className="flex justify-between text-emerald-700 font-medium">
                    <span className="flex items-center gap-1.5">
                      <Tag size={14} />
                      <span>{appliedPromo.label}</span>
                    </span>
                    <span className="tabular-nums">-{formatPrice(discountAmount)}</span>
                  </div>
                )}

                <div className="flex justify-between">
                  <span className="text-neutral-500">Tax (8%)</span>
                  <span className="font-medium tabular-nums text-neutral-900">{formatPrice(tax)}</span>
                </div>

                <div className="flex justify-between">
                  <span className="text-neutral-500">Shipping</span>
                  <span className="font-semibold text-emerald-700 tabular-nums">
                    {shipping === 0 ? 'Free' : formatPrice(shipping)}
                  </span>
                </div>

                <div className="border-t border-neutral-100 pt-4 flex justify-between items-baseline">
                  <div>
                    <span className="font-heading text-base font-medium block text-neutral-950">Total Amount</span>
                    <span className="text-xs text-neutral-400">Final total is confirmed when you place the order</span>
                  </div>
                  <span className="font-heading text-2xl font-semibold tabular-nums text-neutral-950">
                    {formatPrice(total)}
                  </span>
                </div>
              </div>

              {/* Promo Code Input */}
              <div className="pt-2">
                {appliedPromo ? (
                  <div className="flex items-center justify-between p-3 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                    <span className="font-semibold">Code: {appliedPromo.code} applied</span>
                    <button onClick={handleRemovePromo} className="hover:text-red-500"><X size={14} /></button>
                  </div>
                ) : (
                  <form onSubmit={handleApplyPromo} className="flex gap-2">
                    <input
                      type="text"
                      placeholder="Promo code (try ZION10)"
                      value={promoCode}
                      onChange={(e) => setPromoCode(e.target.value)}
                      className="flex-1 px-4 py-2.5 rounded-xl bg-neutral-50 border border-neutral-200 text-xs focus:outline-none focus:ring-2 focus:ring-black uppercase font-medium"
                    />
                    <button
                      type="submit"
                      className="px-5 py-2.5 bg-neutral-950 text-white text-xs font-semibold rounded-xl hover:bg-black transition-colors"
                    >
                      Apply
                    </button>
                  </form>
                )}
                {promoError && (
                  <p className="text-xs text-red-500 mt-1.5">{promoError}</p>
                )}
              </div>

              {/* Checkout CTA: members go straight to checkout, guests are asked to sign in first */}
              <motion.button
                whileHover={{ scale: 1.01 }}
                whileTap={{ scale: 0.98 }}
                onClick={handleCheckout}
                disabled={!isLoaded}
                className="w-full bg-neutral-950 text-white py-4 rounded-2xl text-xs font-semibold tracking-wider uppercase hover:bg-black transition-colors shadow-lg shadow-black/10 flex items-center justify-center gap-2 group disabled:opacity-60"
              >
                <Lock size={15} />
                <span>{isSignedIn ? 'Proceed to Checkout' : 'Sign in to Checkout'}</span>
                <ArrowRight size={15} className="group-hover:translate-x-1 transition-transform" />
              </motion.button>

              {isLoaded && !isSignedIn && (
                <div className="p-4 rounded-2xl bg-neutral-50 border border-neutral-100 space-y-2.5">
                  <p className="text-xs text-neutral-600 leading-relaxed">
                    Your bag is saved. Sign in to enter delivery details, pay securely and track your order.
                  </p>
                  <button
                    onClick={handleCreateAccount}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-neutral-950 hover:underline"
                  >
                    <UserPlus size={13} /> New here? Create an account
                  </button>
                </div>
              )}

              {/* Trust Badges */}
              <div className="grid grid-cols-3 gap-2 text-center text-xs text-neutral-500 pt-2 border-t border-neutral-50">
                <div className="flex flex-col items-center gap-1">
                  <ShieldCheck size={16} className="text-neutral-600" />
                  <span>256-Bit SSL</span>
                </div>
                <div className="flex flex-col items-center gap-1">
                  <CreditCard size={16} className="text-neutral-600" />
                  <span>Secure Payments</span>
                </div>
                <div className="flex flex-col items-center gap-1">
                  <RotateCcw size={16} className="text-neutral-600" />
                  <span>30-Day Return</span>
                </div>
              </div>

            </div>
          </div>

        </div>

      </div>

    </div>
  )
}

export default Cart
