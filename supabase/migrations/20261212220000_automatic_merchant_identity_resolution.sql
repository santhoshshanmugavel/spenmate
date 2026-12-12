-- Exact, confidence-gated resolution at the common write boundary. Covers manual,
-- MCP confirmation, receipt splits, CSV/bank imports and Gmail/capture acceptance.
-- No financial columns or previously linked identities are changed.
-- Rollback: DROP TRIGGER transactions_resolve_merchant ON public.transactions;
-- then DROP FUNCTION public.resolve_transaction_merchant(),
-- public.resolve_merchant_identity(uuid,text), public.normalize_merchant_identity_name(text).

INSERT INTO public.merchants
  (canonical_name, normalized_name, aliases, website_domain, verification_status, identity_source)
SELECT 'Instamart', 'instamart',
  ARRAY['swiggy instamart','swiggy instamart online','instamart by swiggy'],
  'instamart.in', 'curated', 'seed'
WHERE NOT EXISTS (
  SELECT 1 FROM public.merchants WHERE user_id IS NULL AND normalized_name = 'instamart'
);

-- Instamart is a distinct brand, not a Swiggy Food alias.
UPDATE public.merchants SET aliases = array_remove(aliases, 'swiggy instamart')
WHERE user_id IS NULL AND normalized_name = 'swiggy'
  AND 'swiggy instamart' = ANY(aliases);

-- Immutable official artwork, verified against Swiggy's brand guidelines:
-- https://mcp.swiggy.com/builders/docs/operate/brand-guidelines
-- Original logo linked directly by https://instamart.in/:
-- https://media-assets.swiggy.com/IM-PD-Assets/Instamart-App-Logo/IM%20Icon%20Light%20192%20x%20192.png
-- An unchanged PNG mirror is shipped with the app; no third-party logo key required.
INSERT INTO public.merchant_assets (merchant_id, provider, provider_ref, mime_type)
SELECT id, 'official',
  'https://spencare.vercel.app/merchant-logos/instamart-c343377d.png', 'image/png'
FROM public.merchants WHERE user_id IS NULL AND normalized_name = 'instamart'
ON CONFLICT (merchant_id, provider) DO NOTHING;

UPDATE public.merchants m SET logo_asset_id = a.id
FROM public.merchant_assets a
WHERE a.merchant_id = m.id AND a.provider = 'official'
  AND m.user_id IS NULL AND m.normalized_name = 'instamart'
  AND m.logo_asset_id IS NULL;

-- Mirror domain-core's conservative normalizer; strip only clearly labelled
-- order/reference suffixes, domain TLDs, or long numeric descriptors; never
-- arbitrary words.
CREATE OR REPLACE FUNCTION public.normalize_merchant_identity_name(raw_name text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE s text;
BEGIN
  s := btrim(coalesce(raw_name, ''));
  s := regexp_replace(s, '^(upi[-/]?|imps[-/]?|neft[-/]?|rtgs[-/]?)', '', 'i');
  s := split_part(s, '/', 1);
  s := regexp_replace(s, '[-/][A-Z0-9]{6,}$', '', 'i');
  s := regexp_replace(s, '\s+(order|ref|reference|txn|transaction)\s*[:#-]?\s*[A-Z0-9-]*[0-9][A-Z0-9-]*$', '', 'i');
  s := regexp_replace(s, '\s+#?[0-9]{6,}$', '');
  s := lower(s);
  -- Strip trailing domain TLD suffix before punctuation stripping so
  -- "district.in" → "district" instead of "district in".
  s := regexp_replace(s, '\.[a-z]{2,3}(\.[a-z]{2})?$', '');
  s := regexp_replace(s, '[^a-z0-9_\s-]', ' ', 'g');
  s := btrim(regexp_replace(s, '\s+', ' ', 'g'));
  WHILE s ~ ' (ltd|limited|pvt|private|inc|corp|corporation|technologies|technology|solutions|services|systems|enterprises|ventures)$' LOOP
    s := regexp_replace(s, ' [^ ]+$', '');
  END LOOP;
  RETURN s;
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_merchant_identity(p_user_id uuid, p_raw_name text)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE normalized text; matches uuid[]; domain_hint text;
BEGIN
  -- Even when called from a definer RPC, private matches belong to the row owner.
  IF auth.uid() IS NOT NULL AND auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'merchant_identity_owner_mismatch' USING ERRCODE = '42501';
  END IF;
  normalized := public.normalize_merchant_identity_name(p_raw_name);
  domain_hint := regexp_replace(substring(lower(p_raw_name) from '[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}'), '^www\.', '');
  IF normalized = '' THEN RETURN NULL; END IF;
  -- Prefer a deliberate user correction over the shared catalogue.
  -- Multiple identities at the winning priority are ambiguous: never pick one.
  WITH candidates AS (
    SELECT m.id, CASE WHEN m.user_id = p_user_id THEN 0 ELSE 1 END AS priority
    FROM public.merchants m
    WHERE ((m.user_id = p_user_id AND m.verification_status = 'user_confirmed')
      OR (m.user_id IS NULL AND m.verification_status = 'curated'))
      AND (m.normalized_name = normalized OR m.aliases @> ARRAY[normalized])
      -- A name-only match must not turn an unrelated website into a known brand.
      AND (domain_hint IS NULL OR m.website_domain = domain_hint
        OR m.aliases @> ARRAY[lower(btrim(p_raw_name))])
  ), winning AS (
    SELECT id, priority FROM candidates WHERE priority = (SELECT min(priority) FROM candidates)
  )
  SELECT array_agg(id) INTO matches FROM winning;
  IF cardinality(matches) = 1 THEN RETURN matches[1]; END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_transaction_merchant()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF NEW.type NOT IN ('expense', 'income') OR NEW.deleted_at IS NOT NULL
    OR NEW.merchant_identity_id IS NOT NULL OR nullif(btrim(NEW.merchant), '') IS NULL THEN
    RETURN NEW;
  END IF;
  NEW.merchant_identity_id := public.resolve_merchant_identity(NEW.user_id, NEW.merchant);
  IF NEW.merchant_identity_id IS NULL THEN
    -- Visible in Postgres logs, without merchant text, amounts or invoice contents.
    RAISE LOG '[merchant-resolver] unresolved transaction_id=%', NEW.id;
  END IF;
  -- Unexpected lookup errors deliberately propagate: no silent partial success.
  RETURN NEW;
END;
$$;

CREATE TRIGGER transactions_resolve_merchant
BEFORE INSERT OR UPDATE OF merchant ON public.transactions
FOR EACH ROW EXECUTE FUNCTION public.resolve_transaction_merchant();

REVOKE ALL ON FUNCTION public.resolve_merchant_identity(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_merchant_identity(uuid, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.resolve_transaction_merchant() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_transaction_merchant() TO authenticated, service_role;
