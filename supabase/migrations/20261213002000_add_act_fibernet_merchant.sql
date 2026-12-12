-- Official ACT website verified at https://www.actcorp.in.
-- Catalogue data only; does not change financial records or schema.
INSERT INTO public.merchants
  (canonical_name, normalized_name, entity_type, aliases, website_domain,
   verification_status, identity_source)
SELECT 'ACT Fibernet', 'act fibernet', 'business',
  ARRAY['act broadband', 'act fiber', 'act fibre', 'atria convergence'],
  'actcorp.in', 'curated', 'seed'
WHERE NOT EXISTS (
  SELECT 1 FROM public.merchants
  WHERE user_id IS NULL AND normalized_name = 'act fibernet'
)
ON CONFLICT DO NOTHING;
