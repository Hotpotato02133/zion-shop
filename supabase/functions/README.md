# Edge Functions (PayMongo & Zion AI Proxy)

```bash
supabase login
supabase link --project-ref <your-project-ref>

# Payments (PayMongo)
supabase secrets set PAYMONGO_SECRET_KEY=sk_test_xxx USD_TO_PHP=56
supabase functions deploy create-checkout
supabase functions deploy paymongo-webhook --no-verify-jwt

# AI Proxy (100% Free Google AI Studio Gemini API — keeps GEMINI_API_KEY off the client)
supabase secrets set GEMINI_API_KEY=your_free_google_ai_studio_key
supabase functions deploy ai-proxy --no-verify-jwt
```

1. `create-checkout` verifies the caller via their Clerk JWT (Supabase third-party auth), creates a PayMongo Checkout Session
   and returns `checkoutUrl`.
2. In the PayMongo dashboard (Developers -> Webhooks) create a webhook for `checkout_session.payment.paid` pointing at
   `https://<project-ref>.supabase.co/functions/v1/paymongo-webhook`, then:
   `supabase secrets set PAYMONGO_WEBHOOK_SECRET=whsk_xxx`
3. `ai-proxy` keeps `GEMINI_API_KEY` server-side in Supabase Secrets, enforces per-user/IP rate limiting in `ai_api_logs`,
   and proxies Gemini Flash (`generateContent`), `gemini-embedding-001` (`embedContent`), and safe remote image fetching for Admin Auto-Fill.
   In production, remove `VITE_GEMINI_API_KEY` from your frontend env so only `ai-proxy` holds the secret.
4. Test with PayMongo test card `4343 4343 4343 4345` or the GCash/Maya test authorizer.
5. Go live: swap to `sk_live_` keys and disable demo payments:
   `update app_settings set value='false' where key='demo_payments';`
