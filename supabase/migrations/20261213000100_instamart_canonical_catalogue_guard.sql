-- A concurrent legacy catalogue seed created a second shared Instamart row.
-- Keep the official identity and preserve every row/association; only downgrade
-- duplicate seed verification so automatic matching is no longer ambiguous.
-- No transaction, account, amount, category or date is changed.
DO $$
DECLARE canonical uuid; matches uuid[];
BEGIN
  SELECT array_agg(m.id) INTO matches
  FROM public.merchants m JOIN public.merchant_assets a
    ON a.id=m.logo_asset_id AND a.merchant_id=m.id AND a.provider='official'
  WHERE m.user_id IS NULL AND m.normalized_name='instamart'
    AND m.website_domain='instamart.in' AND m.verification_status='curated';
  IF cardinality(matches) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Expected one official Instamart identity; refusing ambiguous catalogue repair';
  END IF;
  canonical := matches[1];
  UPDATE public.merchants SET verification_status='unverified'
  WHERE user_id IS NULL AND normalized_name='instamart' AND id<>canonical
    AND identity_source='seed' AND verification_status='curated';
END;
$$;
