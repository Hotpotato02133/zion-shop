-- ========================================================
-- ZION ATELIER: AI SECURITY HARDENING & HNSW VECTOR MIGRATION
-- Run AFTER 005_ai_features.sql (safe to re-run).
-- ========================================================

-- 1. Replace ivfflat (lists = 100) with HNSW so small & growing catalogs have full recall
drop index if exists public.products_embedding_idx;
create index if not exists products_embedding_hnsw_idx
  on public.products
  using hnsw (embedding vector_cosine_ops);

-- 2. Harden ai_api_logs RLS (prevent reading other users' logs or spoofing rate limits)
drop policy if exists "Anyone can read own ai logs" on public.ai_api_logs;
create policy "Users read own ai logs or admin reads all"
  on public.ai_api_logs for select
  using (
    public.is_admin()
    or (auth.jwt()->>'sub' is not null and clerk_user_id = auth.jwt()->>'sub')
    or (auth.jwt()->>'sub' is null and clerk_user_id = 'guest')
  );

drop policy if exists "Anyone can insert ai logs" on public.ai_api_logs;
create policy "Users insert own ai logs"
  on public.ai_api_logs for insert
  with check (
    (auth.jwt()->>'sub' is not null and clerk_user_id = auth.jwt()->>'sub')
    or (auth.jwt()->>'sub' is null and clerk_user_id = 'guest')
  );

-- 3. Harden cache_product_review_summary RPC: require authenticated caller + valid JSON shape
create or replace function public.cache_product_review_summary(
  p_product_id uuid,
  p_summary jsonb
) returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.jwt()->>'sub' is null and not public.is_admin() then
    raise exception 'Authentication required to cache review summaries';
  end if;

  if p_summary is null
     or jsonb_typeof(p_summary) <> 'object'
     or not (p_summary ? 'headline')
     or jsonb_typeof(p_summary->'pros') <> 'array' then
    raise exception 'Invalid review summary payload';
  end if;

  update public.products
  set ai_review_summary = p_summary
  where id = p_product_id;
end;
$$;

-- 4. Allow refund_requests status constraint to stay strict ('auto_approved', 'pending_review', 'rejected')
--    and ensure clerk_user_id index exists for fast customer/admin queries
create index if not exists refund_requests_user_idx
  on public.refund_requests (clerk_user_id, created_at desc);

-- 5. Update match_products RPC to also return visual_attributes for richer UI & personalization
drop function if exists public.match_products(vector(768), float, int);
create or replace function public.match_products (
  query_embedding vector(768),
  match_threshold float default 0.35,
  match_count int default 12
)
returns table (
  id uuid,
  name text,
  description text,
  price numeric,
  original_price numeric,
  category text,
  tag text,
  image_url text,
  gallery jsonb,
  rating numeric,
  reviews_count int,
  stock int,
  specs jsonb,
  ai_review_summary jsonb,
  ai_tags text[],
  visual_attributes jsonb,
  similarity float
)
language sql stable
as $$
  select
    products.id,
    products.name,
    products.description,
    products.price,
    products.original_price,
    products.category,
    products.tag,
    products.image_url,
    products.gallery,
    products.rating,
    products.reviews_count,
    products.stock,
    products.specs,
    products.ai_review_summary,
    products.ai_tags,
    products.visual_attributes,
    1 - (products.embedding <=> query_embedding) as similarity
  from public.products
  where products.is_active = true
    and products.embedding is not null
    and 1 - (products.embedding <=> query_embedding) > match_threshold
  order by products.embedding <=> query_embedding
  limit match_count;
$$;
