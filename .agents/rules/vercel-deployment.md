---
trigger: always_on
description: Enforce single-project Vercel redeployment for Zion Shop (zion-shop / zion-shop-pearl.vercel.app) without creating duplicate projects.
---

# Vercel Deployment Rule — Single Project Only

- **Canonical Vercel Project:** `zion-shop`
- **Production URL:** `https://zion-shop-pearl.vercel.app`
- **GitHub Repository:** `Hotpotato02133/zion-shop`

## Mandatory Guidelines
1. **NEVER create, import, or append a new Vercel project** for this repository (never allow Vercel to generate suffixed duplicates like `zion-shop-xxxx`).
2. **Always redeploy to the existing `zion-shop` project:**
   - **Preferred (Git auto-deploy):** Push commits to `Hotpotato02133/zion-shop` (`main`) so Vercel automatically redeploys `zion-shop-pearl.vercel.app`.
   - **If using Vercel CLI:** Always verify `.vercel/project.json` points to `zion-shop` first (or run `npx vercel link --project zion-shop`), then redeploy with `npx vercel --prod`. Never run `vercel` unlinked in a way that creates a new project.
   - **If using Vercel Dashboard:** Use **Deployments → Redeploy** on the existing `zion-shop` project — never click **Add New → Project** for `Hotpotato02133/zion-shop`.
3. **Production AI Security:** Keep `VITE_USE_AI_PROXY=true` in Vercel Environment Variables and NEVER add `VITE_GEMINI_API_KEY` to Vercel (`GEMINI_API_KEY` belongs exclusively in Supabase Edge Function secrets).
