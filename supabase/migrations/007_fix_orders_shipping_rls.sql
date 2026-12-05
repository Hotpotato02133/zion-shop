-- ========================================================
-- ZION: FIX ADMIN ORDER VISIBILITY (RLS), COD APPROVAL,
-- SHIPPING FULFILLMENT, CANCELLATION ALERTS & REALTIME
-- Safe to run / re-run at any time in Supabase SQL Editor.
-- ========================================================

-- 1. Guarantee is_admin() helper
create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.admins where user_id = auth.jwt()->>'sub');
$$;

-- 2. Restore Admin + User RLS SELECT policies across all order tables
--    (Fixes overwritten policies when supabase_schema.sql was re-run)
drop policy if exists "Users can view own orders" on public.orders;
create policy "Users can view own orders" on public.orders
  for select using (auth.jwt()->>'sub' = user_id or public.is_admin());

drop policy if exists "View own order items" on public.order_items;
create policy "View own order items" on public.order_items for select using (
  public.is_admin() or exists (
    select 1 from public.orders o where o.id = order_id and o.user_id = auth.jwt()->>'sub'
  )
);

drop policy if exists "View own order events" on public.order_events;
create policy "View own order events" on public.order_events for select using (
  public.is_admin() or exists (
    select 1 from public.orders o where o.id = order_id and o.user_id = auth.jwt()->>'sub'
  )
);

drop policy if exists "Admins can view profiles" on public.profiles;
create policy "Admins can view profiles" on public.profiles
  for select using (public.is_admin());

drop policy if exists "Public can view active products" on public.products;
create policy "Public can view active products" on public.products
  for select using (is_active or public.is_admin());

drop policy if exists "Admins can view admins" on public.admins;
drop policy if exists "Admins manage admins" on public.admins;
create policy "Admins manage admins" on public.admins
  for all using (public.is_admin()) with check (public.is_admin());

do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'refund_requests'
  ) then
    execute 'drop policy if exists "Users and admins can view refund requests" on public.refund_requests';
    execute 'create policy "Users and admins can view refund requests" on public.refund_requests for select using (auth.jwt()->>''sub'' = clerk_user_id or public.is_admin())';
  end if;
end $$;

-- 3. Update place_order so COD orders log an accurate awaiting-approval timeline event
--    and respect app_settings.allow_cod when explicitly disabled
create or replace function public.place_order(
  p_shipping jsonb,
  p_payment_method text,
  p_promo text default null,
  p_gift_note text default null
) returns public.orders
language plpgsql security definer set search_path = public as $$
declare
  v_uid text := auth.jwt()->>'sub';
  v_subtotal numeric(10,2) := 0;
  v_discount numeric(10,2) := 0;
  v_tax numeric(10,2);
  v_ship numeric(10,2);
  v_total numeric(10,2);
  v_count int := 0;
  v_promo text := upper(trim(coalesce(p_promo, '')));
  v_allow_cod text;
  v_order public.orders;
  r record;
begin
  if v_uid is null then raise exception 'Please sign in to place an order'; end if;
  if p_payment_method not in ('paymongo', 'cod') then raise exception 'Unsupported payment method'; end if;

  if p_payment_method = 'cod' then
    select value into v_allow_cod from public.app_settings where key = 'allow_cod';
    if v_allow_cod = 'false' then
      raise exception 'Cash on delivery is currently disabled by the store';
    end if;
  end if;

  if coalesce(trim(p_shipping->>'full_name'), '') = ''
     or coalesce(trim(p_shipping->>'email'), '') = ''
     or coalesce(trim(p_shipping->>'phone'), '') = ''
     or coalesce(trim(p_shipping->>'address'), '') = ''
     or coalesce(trim(p_shipping->>'city'), '') = ''
     or coalesce(trim(p_shipping->>'postal_code'), '') = '' then
    raise exception 'Please complete your delivery details';
  end if;

  insert into public.profiles (id, email, full_name)
  values (v_uid, p_shipping->>'email', p_shipping->>'full_name')
  on conflict (id) do nothing;

  for r in
    select c.quantity, p.id, p.name, p.price, p.stock, p.is_active
    from public.cart_items c join public.products p on p.id = c.product_id
    where c.user_id = v_uid
    for update of p
  loop
    if not r.is_active then raise exception '"%" is no longer available', r.name; end if;
    if r.stock < r.quantity then raise exception 'Only % left of "%"', r.stock, r.name; end if;
    v_subtotal := v_subtotal + r.price * r.quantity;
    v_count := v_count + 1;
  end loop;

  if v_count = 0 then raise exception 'Your bag is empty'; end if;

  if v_promo = 'ZION10' then v_discount := round(v_subtotal * 0.10, 2);
  elsif v_promo = 'ATELIER' then v_discount := least(v_subtotal, 50);
  elsif v_promo <> '' then raise exception 'Invalid promo code';
  end if;

  v_tax := round((v_subtotal - v_discount) * 0.08, 2);
  v_ship := case when v_subtotal > 150 then 0 else 25 end;
  v_total := v_subtotal - v_discount + v_tax + v_ship;

  insert into public.orders (
    user_id, total, subtotal, discount, tax, shipping_fee, promo_code, gift_note,
    status, payment_status, payment_method, shipping_address, customer_name, customer_email
  ) values (
    v_uid, v_total, v_subtotal, v_discount, v_tax, v_ship, nullif(v_promo, ''), nullif(trim(coalesce(p_gift_note, '')), ''),
    case when p_payment_method = 'cod' then 'to_ship' else 'to_pay' end,
    case when p_payment_method = 'cod' then 'cod' else 'unpaid' end,
    p_payment_method, p_shipping, p_shipping->>'full_name', p_shipping->>'email'
  ) returning * into v_order;

  insert into public.order_items (order_id, product_id, name, image_url, price, quantity)
  select v_order.id, p.id, p.name, p.image_url, p.price, c.quantity
  from public.cart_items c join public.products p on p.id = c.product_id
  where c.user_id = v_uid;

  update public.products p set stock = p.stock - c.quantity
  from public.cart_items c where c.user_id = v_uid and c.product_id = p.id;

  delete from public.cart_items where user_id = v_uid;

  perform public.log_order_event(v_order.id, 'placed', 'Order placed');
  if p_payment_method = 'cod' then
    perform public.log_order_event(v_order.id, v_order.status, 'Cash on delivery — awaiting store approval for shipping');
  else
    perform public.log_order_event(v_order.id, v_order.status, 'Waiting for payment');
  end if;

  return v_order;
end;
$$;

-- 4. RPC: Admin approves a Cash on Delivery (COD) order for shipping
create or replace function public.admin_approve_cod_order(
  p_order_id uuid,
  p_note text default null
) returns public.orders
language plpgsql security definer set search_path = public as $$
declare v_order public.orders;
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if v_order.id is null then raise exception 'Order not found'; end if;
  if v_order.status <> 'to_ship' then raise exception 'Only orders awaiting shipment can be approved'; end if;

  update public.orders
  set status = 'to_ship',
      shipping_address = jsonb_set(coalesce(shipping_address, '{}'::jsonb), '{cod_approved}', 'true'::jsonb, true)
  where id = p_order_id returning * into v_order;

  perform public.log_order_event(
    p_order_id,
    'to_ship',
    coalesce(nullif(trim(p_note), ''), 'COD order approved for shipping by admin')
  );

  return v_order;
end;
$$;

-- 5. RPC: Admin moves an order through fulfillment
--    Fixes: restore_order_stock (was broken restock_order), shipped_at, delivered_at,
--           paid_at/payment_status on to_pay->to_ship, cancel_reason, closed-order guard,
--           cod_approved persistence, and NULL tracking string concat.
create or replace function public.admin_set_order_status(
  p_order_id uuid,
  p_status text,
  p_courier text default null,
  p_tracking text default null,
  p_note text default null
) returns public.orders
language plpgsql security definer set search_path = public as $$
declare
  v_order public.orders;
  v_prev_status text;
  v_courier text;
  v_tracking text;
  v_ship_suffix text;
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  if p_status not in ('to_ship', 'to_receive', 'completed', 'cancelled') then
    raise exception 'Invalid status';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if v_order.id is null then raise exception 'Order not found'; end if;
  if v_order.status in ('cancelled', 'return_refund') then
    raise exception 'This order is closed';
  end if;

  v_prev_status := v_order.status;

  if p_status = 'cancelled' then
    update public.orders
    set status = 'cancelled',
        cancel_reason = coalesce(nullif(trim(p_note), ''), 'Cancelled by store'),
        payment_status = case when payment_status = 'paid' then 'refund_pending' else payment_status end
    where id = p_order_id returning * into v_order;

    perform public.restore_order_stock(p_order_id);

    perform public.log_order_event(
      p_order_id,
      'cancelled',
      coalesce(nullif(trim(p_note), ''), 'Cancelled by store')
    );

  elsif p_status = 'to_ship' then
    update public.orders
    set status = 'to_ship',
        courier = coalesce(nullif(trim(p_courier), ''), courier),
        tracking_number = coalesce(nullif(trim(p_tracking), ''), tracking_number),
        payment_status = case when status = 'to_pay' then 'paid' else payment_status end,
        paid_at = case when status = 'to_pay' and paid_at is null then now() else paid_at end,
        shipping_address = case
          when payment_method = 'cod' and coalesce(p_note, '') ilike '%approved%'
            then jsonb_set(coalesce(shipping_address, '{}'::jsonb), '{cod_approved}', 'true'::jsonb, true)
          else shipping_address
        end
    where id = p_order_id returning * into v_order;

    perform public.log_order_event(
      p_order_id,
      'to_ship',
      coalesce(
        nullif(trim(p_note), ''),
        case when v_prev_status = 'to_pay' then 'Payment confirmed - preparing your order'
             else 'Order confirmed, preparing to ship' end
      )
    );

  elsif p_status = 'to_receive' then
    update public.orders
    set status = 'to_receive',
        shipped_at = coalesce(shipped_at, now()),
        courier = coalesce(nullif(trim(p_courier), ''), courier),
        tracking_number = coalesce(nullif(trim(p_tracking), ''), tracking_number),
        shipping_address = case
          when payment_method = 'cod'
            then jsonb_set(coalesce(shipping_address, '{}'::jsonb), '{cod_approved}', 'true'::jsonb, true)
          else shipping_address
        end
    where id = p_order_id returning * into v_order;

    v_courier := nullif(trim(coalesce(p_courier, v_order.courier, '')), '');
    v_tracking := nullif(trim(coalesce(p_tracking, v_order.tracking_number, '')), '');
    v_ship_suffix := case
      when v_courier is not null and v_tracking is not null then ' (' || v_courier || ' · ' || v_tracking || ')'
      when v_courier is not null then ' via ' || v_courier
      when v_tracking is not null then ' (Tracking: ' || v_tracking || ')'
      else ''
    end;

    perform public.log_order_event(
      p_order_id,
      'to_receive',
      coalesce(nullif(trim(p_note), ''), 'Order is on delivery' || v_ship_suffix)
    );

  else
    -- completed
    update public.orders
    set status = 'completed',
        delivered_at = coalesce(delivered_at, now()),
        payment_status = case when payment_status = 'cod' then 'paid' else payment_status end,
        paid_at = case when payment_method = 'cod' and paid_at is null then now() else paid_at end,
        shipping_address = case
          when payment_method = 'cod'
            then jsonb_set(coalesce(shipping_address, '{}'::jsonb), '{cod_approved}', 'true'::jsonb, true)
          else shipping_address
        end
    where id = p_order_id returning * into v_order;

    perform public.log_order_event(
      p_order_id,
      'completed',
      coalesce(nullif(trim(p_note), ''), 'Order delivered and completed')
    );
  end if;

  return v_order;
end;
$$;

-- 6. RPC: Customer confirms receipt — also record paid_at for COD orders
create or replace function public.confirm_received(p_order_id uuid)
returns public.orders
language plpgsql security definer set search_path = public as $$
declare v_order public.orders;
begin
  update public.orders
  set status = 'completed',
      delivered_at = now(),
      payment_status = case when payment_status = 'cod' then 'paid' else payment_status end,
      paid_at = case when payment_status = 'cod' and paid_at is null then now() else paid_at end
  where id = p_order_id and user_id = auth.jwt()->>'sub' and status = 'to_receive'
  returning * into v_order;
  if v_order.id is null then raise exception 'Order is not awaiting delivery'; end if;
  perform public.log_order_event(p_order_id, 'completed', 'Delivered - confirmed by customer');
  return v_order;
end;
$$;

-- 7. Expand admin_notifications type check to include 'order_cancelled'
do $$
begin
  if exists (
    select 1 from information_schema.table_constraints
    where table_schema = 'public'
      and table_name = 'admin_notifications'
      and constraint_name = 'admin_notifications_type_check'
  ) then
    alter table public.admin_notifications drop constraint admin_notifications_type_check;
  end if;
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'admin_notifications'
  ) then
    alter table public.admin_notifications
      add constraint admin_notifications_type_check
      check (type in ('new_order', 'order_cancelled', 'return_request', 'low_stock', 'out_of_stock'));
  end if;
end $$;

-- 8. Unified order notification trigger (replaces old separate 003 triggers & attaches properly)
create or replace function public.notify_admin_on_order()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.admin_notifications (type, title, body, order_id)
    values (
      'new_order',
      'New order ' || new.order_number,
      coalesce(new.customer_name, new.customer_email, 'Customer') || ' · $' || to_char(new.total, 'FM999990.00') ||
        case when new.payment_method = 'cod' then ' · Cash on delivery (awaiting approval)' else ' · Online payment' end,
      new.id
    );
  elsif tg_op = 'UPDATE' then
    if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
      update public.admin_notifications
      set read_at = now()
      where order_id = new.id and type = 'new_order' and read_at is null;

      insert into public.admin_notifications (type, title, body, order_id)
      values (
        'order_cancelled',
        'Order ' || new.order_number || ' cancelled',
        coalesce(new.customer_name, new.customer_email, 'Customer') || ' · Reason: ' || coalesce(new.cancel_reason, 'Cancelled'),
        new.id
      );
    elsif new.status = 'return_refund' and new.return_status = 'requested' and old.return_status is distinct from 'requested' then
      insert into public.admin_notifications (type, title, body, order_id)
      values (
        'return_request',
        'Return requested on ' || new.order_number,
        coalesce(new.return_reason, 'No reason given'),
        new.id
      );
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists orders_notify_new on public.orders;
drop trigger if exists orders_notify_return on public.orders;
drop trigger if exists orders_notify_admin on public.orders;
create trigger orders_notify_admin
  after insert or update on public.orders
  for each row execute function public.notify_admin_on_order();

-- 9. Enable Supabase Realtime on orders, order_events, and admin_notifications
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'orders'
    ) then
      alter publication supabase_realtime add table public.orders;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'order_events'
    ) then
      alter publication supabase_realtime add table public.order_events;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'admin_notifications'
    ) then
      alter publication supabase_realtime add table public.admin_notifications;
    end if;
  end if;
end $$;

-- 10. Bootstrapping helper (if admins table is ever empty)
create or replace function public.claim_initial_admin()
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_uid text := auth.jwt()->>'sub';
  v_email text := auth.jwt()->>'email';
  v_count int;
begin
  if v_uid is null then raise exception 'Sign in required'; end if;
  select count(*) into v_count from public.admins;
  if v_count = 0 then
    insert into public.admins (user_id, email) values (v_uid, v_email)
    on conflict (user_id) do nothing;
    return true;
  end if;
  return false;
end;
$$;
