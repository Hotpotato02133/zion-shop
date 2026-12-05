import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import {
  CURRENCIES,
  CURRENCY_STORAGE_KEY,
  FX_TTL_MS,
  formatConvertedPrice,
  loadCachedRates,
  loadStoredCurrencyCode,
  parseUsdAmount,
  saveCachedRates
} from '../lib/currency'

const CurrencyContext = createContext(null)

export const CurrencyProvider = ({ children }) => {
  const [currencyCode, setCurrencyCode] = useState(loadStoredCurrencyCode)
  const [liveRates, setLiveRates] = useState(() => loadCachedRates()?.rates || null)

  // Refresh live exchange rates from a public no-key USD FX feed (cached 12h, silent fallback)
  useEffect(() => {
    const cached = loadCachedRates()
    if (cached && Date.now() - cached.ts < FX_TTL_MS) return

    let cancelled = false
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 5000)

    fetch('https://open.er-api.com/v6/latest/USD', { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data?.rates) return
        const nextRates = {}
        Object.keys(CURRENCIES).forEach((code) => {
          const val = Number(data.rates[code])
          if (Number.isFinite(val) && val > 0) {
            nextRates[code] = code === 'USD' ? 1 : val
          }
        })
        if (Object.keys(nextRates).length > 1) {
          setLiveRates(nextRates)
          saveCachedRates(nextRates)
        }
      })
      .catch(() => {
        // Keep built-in fallback rates when offline or blocked
      })
      .finally(() => {
        clearTimeout(timeoutId)
      })

    return () => {
      cancelled = true
      controller.abort()
      clearTimeout(timeoutId)
    }
  }, [])

  // Sync currency selection across tabs
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === CURRENCY_STORAGE_KEY && e.newValue && CURRENCIES[e.newValue]) {
        setCurrencyCode(e.newValue)
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const setCurrency = useCallback((nextCode) => {
    if (!CURRENCIES[nextCode]) return
    setCurrencyCode(nextCode)
    try {
      localStorage.setItem(CURRENCY_STORAGE_KEY, nextCode)
    } catch {
      // ignore storage errors
    }
  }, [])

  const currencies = useMemo(() => {
    return Object.values(CURRENCIES).map((item) => ({
      ...item,
      rate: liveRates?.[item.code] ?? item.rate
    }))
  }, [liveRates])

  const currency = useMemo(() => {
    return currencies.find((c) => c.code === currencyCode) || currencies[0]
  }, [currencies, currencyCode])

  const convert = useCallback(
    (usdAmount) => parseUsdAmount(usdAmount) * (currency.rate || 1),
    [currency]
  )

  const formatPrice = useCallback(
    (usdAmount, options) => formatConvertedPrice(usdAmount, currency, options),
    [currency]
  )

  const value = useMemo(
    () => ({
      currencyCode: currency.code,
      currency,
      currencies,
      setCurrency,
      convert,
      formatPrice,
      isUsd: currency.code === 'USD'
    }),
    [currency, currencies, setCurrency, convert, formatPrice]
  )

  return (
    <CurrencyContext.Provider value={value}>
      {children}
    </CurrencyContext.Provider>
  )
}

export const useCurrency = () => {
  const ctx = useContext(CurrencyContext)
  if (!ctx) {
    throw new Error('useCurrency must be used within a CurrencyProvider')
  }
  return ctx
}
