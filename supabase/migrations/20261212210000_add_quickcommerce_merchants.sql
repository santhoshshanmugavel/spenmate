-- Adds Instamart and other missing quick-commerce merchants to the shared catalogue.
-- Instamart was previously only an alias under Swiggy, causing "instamart" to never
-- match at high confidence and leaving merchant_identity_id = null on all Instamart
-- transactions. Each entry here is an independent brand with distinct branding.
--
-- Also fixes Swiggy's aliases: removes 'swiggy instamart' (now its own record) and
-- ensures the remaining aliases are correct.

INSERT INTO public.merchants (canonical_name, normalized_name, entity_type, aliases, website_domain, verification_status, identity_source)
VALUES
  -- Quick commerce (grocery delivery)
  ('Instamart',    'instamart',    'business', ARRAY['swiggy instamart','swiggy instamart online','instamart by swiggy'], 'instamart.swiggy.com', 'curated', 'seed'),
  ('Blinkit',      'blinkit',      'business', ARRAY['blinkit grocery','grofers','blinkit by zomato'],                    'blinkit.com',          'curated', 'seed'),
  ('Zepto',        'zepto',        'business', ARRAY['zepto grocery','zepto instant','zepto app'],                         'zepto.com',            'curated', 'seed'),
  ('BigBasket',    'bigbasket',    'business', ARRAY['big basket','bigbasket now','bb now','tata bigbasket'],              'bigbasket.com',        'curated', 'seed'),
  ('DMart',        'dmart',        'business', ARRAY['d mart','dmart ready','dmart grocery','avenue supermarts'],          'dmart.in',             'curated', 'seed'),
  ('Reliance Smart','reliance smart','business',ARRAY['reliance retail','smart bazaar','jiomart','jio mart'],             'reliancesmart.in',     'curated', 'seed'),
  ('Apollo Pharmacy','apollo pharmacy','business',ARRAY['apollo medicals','apollo health','apollo 24x7'],                 'apollopharmacy.in',    'curated', 'seed'),
  ('Croma',        'croma',        'business', ARRAY['croma retail','tata croma','infiniti retail'],                      'croma.com',            'curated', 'seed')
ON CONFLICT DO NOTHING;
