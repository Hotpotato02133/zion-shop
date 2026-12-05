export const CURRENCY_STORAGE_KEY = 'zion_currency_v1'
export const FX_CACHE_KEY = 'zion_fx_rates_v1'
export const FX_TTL_MS = 12 * 60 * 60 * 1000 // 12 hours

// Base prices in Supabase & local catalog are stored in USD.
export const CURRENCIES = {
  USD: {
    code: 'USD',
    symbol: '$',
    label: 'USD ($)',
    name: 'US Dollar',
    rate: 1,
    decimals: 2,
    locale: 'en-US'
  },
  PHP: {
    code: 'PHP',
    symbol: '₱',
    label: 'PHP (₱)',
    name: 'Philippine Peso',
    rate: 58.0,
    decimals: 2,
    locale: 'en-PH'
  },
  EUR: {
    code: 'EUR',
    symbol: '€',
    label: 'EUR (€)',
    name: 'Euro',
    rate: 0.92,
    decimals: 2,
    locale: 'en-IE'
  },
  GBP: {
    code: 'GBP',
    symbol: '£',
    label: 'GBP (£)',
    name: 'British Pound',
    rate: 0.79,
    decimals: 2,
    locale: 'en-GB'
  },
  JPY: {
    code: 'JPY',
    symbol: '¥',
    label: 'JPY (¥)',
    name: 'Japanese Yen',
    rate: 155,
    decimals: 0,
    locale: 'ja-JP'
  }
}

export const CURRENCY_LIST = Object.values(CURRENCIES)

export const parseUsdAmount = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (value == null) return 0
  const parsed = parseFloat(String(value).replace(/[^0-9.-]+/g, ''))
  return Number.isFinite(parsed) ? parsed : 0
}

export const formatConvertedPrice = (usdValue, currency, options = {}) => {
  const active = currency || CURRENCIES.USD
  const numericUsd = parseUsdAmount(usdValue)
  const converted = numericUsd * (active.rate || 1)
  const isNegative = converted < 0
  const absVal = Math.abs(converted)

  const decimals = options.whole ? 0 : active.decimals
  const formattedNumber = new Intl.NumberFormat(active.locale || 'en-US', {
    minimumFractionDigits: options.compact && Number.isInteger(Number(absVal.toFixed(decimals))) ? 0 : decimals,
    maximumFractionDigits: decimals
  }).format(absVal)

  return `${isNegative ? '-' : ''}${active.symbol}${formattedNumber}`
}

export const loadStoredCurrencyCode = () => {
  try {
    const saved = localStorage.getItem(CURRENCY_STORAGE_KEY)
    if (saved && CURRENCIES[saved]) return saved
  } catch {
    // ignore storage errors
  }
  return 'USD'
}

export const loadCachedRates = () => {
  try {
    const raw = localStorage.getItem(FX_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed?.rates || typeof parsed.ts !== 'number') return null
    return parsed
  } catch {
    return null
  }
}

export const saveCachedRates = (rates) => {
  try {
    localStorage.setItem(FX_CACHE_KEY, JSON.stringify({ rates, ts: Date.now() }))
  } catch {
    // ignore storage errors
  }
}
