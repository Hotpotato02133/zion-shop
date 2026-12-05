-- ========================================================
-- ZION: ONE-TIME REPAIR of admin alert state (run ONCE, after 007)
-- Before 007, the admin UI mistakenly marked every "New order" notification as read
-- because it could not see the orders. Re-surface the ones that still need action.
-- ========================================================
update public.admin_notifications n
set read_at = null
from public.orders o
where n.order_id = o.id
  and n.type = 'new_order'
  and n.read_at is not null
  and o.status = 'to_ship';

-- Make sure every order still awaiting shipment has an alert (e.g. ZION-1001..1007 history gaps)
insert into public.admin_notifications (type, title, body, order_id)
select 'new_order',
       'New order ' || o.order_number,
       coalesce(o.customer_name, o.customer_email, 'Customer') || ' · $' || to_char(o.total, 'FM999990.00') ||
         case when o.payment_method = 'cod' then ' · Cash on delivery (awaiting approval)' else ' · Online payment' end,
       o.id
from public.orders o
where o.status = 'to_ship'
  and not exists (
    select 1 from public.admin_notifications n
    where n.order_id = o.id and n.type = 'new_order'
  );
