-- Phase 7D.6: Add pool_id FK and source discriminator to cc_payment_links.
--
-- pool_id: when a link was funded by draining cc_advance_pool, points to the
--   pool entry. Null for direct cash payments (source='direct').
--   Enables reversal cascade: reversing a transfer restores pool.remaining_minor.
--
-- source: 'direct' for transfers applied straight to an obligation;
--   'advance_pool' for links funded by draining cc_advance_pool.

alter table public.credit_card_payment_links
  add column if not exists pool_id uuid references public.cc_advance_pool(id) on delete set null;

alter table public.credit_card_payment_links
  add column if not exists source text not null default 'direct'
    check (source in ('direct', 'advance_pool'));

-- Index for efficient cascade reversal (find pool-funded links for a pool entry)
create index if not exists cc_payment_links_pool_id
  on public.credit_card_payment_links(pool_id)
  where pool_id is not null and reversed_at is null;

-- Existing rows are all direct cash; source='direct' default is correct.
-- pool_id=null for existing rows is correct.
