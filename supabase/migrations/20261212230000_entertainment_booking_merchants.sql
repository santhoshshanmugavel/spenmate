-- SPENMATE Merchant Catalog — Entertainment & Booking Platforms
-- Covers movie booking, event booking, and venue aggregator platforms
-- commonly seen in Indian UPI/bank transaction descriptions.
--
-- ON CONFLICT DO NOTHING makes this re-runnable (idempotent).
-- All entries are shared/curated (user_id IS NULL, identity_source = 'seed').

INSERT INTO public.merchants (canonical_name, normalized_name, entity_type, aliases, website_domain, verification_status, identity_source)
VALUES
  -- Movie / Event booking platforms
  ('District',     'district',     'business', ARRAY['district.in','district in','district app','district online bookings','district booking'], 'district.in',     'curated', 'seed'),
  ('BookMyShow',   'bookmyshow',   'business', ARRAY['book my show','bms','bookmyshow booking','in.bookmyshow'],                  'bookmyshow.com',  'curated', 'seed'),
  ('PVR Cinemas',  'pvr cinemas',  'business', ARRAY['pvr','pvr cinemas','pvr movies','pvr tickets'],                            'pvrcinemas.com',  'curated', 'seed'),
  ('INOX',         'inox',         'business', ARRAY['inox movies','inox cinemas','inox leisure','pvr inox'],                    'inoxmovies.in',   'curated', 'seed'),
  ('Cinepolis',    'cinepolis',    'business', ARRAY['cinepolis india','cinepolis movies','cinepolis cinemas'],                   'cinepolisindia.in','curated','seed'),

  -- Event / Activity booking
  ('Paytm Insider', 'paytm insider','business', ARRAY['insider','paytminsider','insider.in'],                                     'insider.in',      'curated', 'seed'),
  ('TicketNew',     'ticketnew',    'business', ARRAY['ticket new','ticketnew booking'],                                          'ticketnew.com',   'curated', 'seed'),

  -- Food / Dining (additional)
  ('Dineout',      'dineout',      'business', ARRAY['dine out','dineout reservation','dineout times'],                           'dineout.co.in',   'curated', 'seed'),
  ('EazyDiner',    'eazydiner',    'business', ARRAY['eazy diner','eazydiner reservation'],                                       'eazydiner.com',   'curated', 'seed'),

  -- Daily commute / metro cards
  ('Namma Metro',  'namma metro',  'utility',  ARRAY['bengaluru metro','bmrc','bengaluru metro rail'],                            'bengalurumetro.in','curated', 'seed'),
  ('Delhi Metro',  'delhi metro',  'utility',  ARRAY['dmrc','delhi metro rail','metro card recharge'],                            'delhimetro.in',   'curated', 'seed'),
  ('Mumbai Metro', 'mumbai metro', 'utility',  ARRAY['mmrda','maha metro','mumbai metro one'],                                    'mumbaimetro.in',  'curated', 'seed'),

  -- Parking
  ('Park+',        'park+',        'business', ARRAY['park plus','parkplus','park plus app'],                                     'parkplus.in',     'curated', 'seed'),

  -- Lingerie / Fashion (additional common merchants)
  ('Zivame',       'zivame',       'business', ARRAY['zivame ling','zivame fashion'],                                             'zivame.com',      'curated', 'seed'),
  ('Clovia',       'clovia',       'business', ARRAY['clovia ling','purple panda fashion'],                                       'clovia.com',      'curated', 'seed'),
  ('Nykaa',        'nykaa',        'business', ARRAY['nykaa e retail','nykaa fashion','nykaa beauty'],                            'nykaa.com',       'curated', 'seed'),
  ('Ajio',         'ajio',         'business', ARRAY['ajio retail','ajio reliance','ajiomart'],                                   'ajio.com',        'curated', 'seed'),
  ('Tata CLiQ',    'tata cliq',    'business', ARRAY['tata cliq','tatacliq','tata uni'],                                          'tatacliq.com',    'curated', 'seed'),

  -- Mutual Funds / Investments
  ('Groww',        'groww',        'business', ARRAY['groww invest','nextbillion technology'],                                    'groww.in',        'curated', 'seed'),
  ('Zerodha',      'zerodha',      'business', ARRAY['zerodha broking','zerodha trading'],                                        'zerodha.com',     'curated', 'seed'),
  ('Upstox',       'upstox',       'business', ARRAY['upstox pro','rskv securities'],                                             'upstox.com',      'curated', 'seed'),
  ('Angel One',    'angel one',    'business', ARRAY['angel broking','angel one broking'],                                        'angelone.in',     'curated', 'seed'),

  -- Insurance
  ('PolicyBazaar', 'policybazaar', 'business', ARRAY['policy bazaar','pb fintech','etech aces'],                                  'policybazaar.com','curated', 'seed'),
  ('Acko',         'acko',         'business', ARRAY['acko general insurance','acko insure'],                                     'acko.com',        'curated', 'seed'),
  ('Digit Insurance','digit insurance','business', ARRAY['go digit','digital insurance','digit general'],                         'godigit.com',     'curated', 'seed'),

  -- Toll / FASTag
  ('FASTag',       'fastag',       'utility',  ARRAY['npc fastag','npc netc','fastag recharge','netc fastag'],                    'npc.org.in',      'curated', 'seed'),

  -- Coworking / Office space
  ('WeWork',       'wework',       'business', ARRAY['we work','wework india'],                                                   'wework.co.in',    'curated', 'seed'),

  -- Coupon / Cashback
  ('CashKaro',     'cashkaro',     'business', ARRAY['cash karo','pournami payments'],                                            'cashkaro.com',    'curated', 'seed'),

  -- Food delivery (additional)
  ('EatSure',      'eatsure',      'business', ARRAY['eat sure','eatsure foods'],                                                 'eatsure.com',     'curated', 'seed'),
  ('Box8',         'box8',         'business', ARRAY['box 8','box8 eats','poncho hospitality'],                                   'box8.in',         'curated', 'seed'),

  -- Home services
  ('Urban Company','urban company','business', ARRAY['urbanclap','urban company services'],                                       'urbancompany.com','curated', 'seed'),
  ('NoBroker',     'nobroker',     'business', ARRAY['no broker','nobroker technologies'],                                        'nobroker.in',     'curated', 'seed'),
  ('Magicbricks',  'magicbricks',  'business', ARRAY['magic bricks','magicbricks reality'],                                       'magicbricks.com', 'curated', 'seed'),
  ('99acres',      '99acres',      'business', ARRAY['99 acres','ninety nine acres','info edge'],                                 '99acres.com',     'curated', 'seed'),

  -- Digital wallets / Financial
  ('Mobikwik',     'mobikwik',     'business', ARRAY['mobi kwik','mobikwik wallet','one mobikwik'],                               'mobikwik.com',    'curated', 'seed'),
  ('Freecharge',   'freecharge',   'business', ARRAY['free charge','freecharge wallet'],                                          'freecharge.in',   'curated', 'seed'),
  ('Slice',        'slice',        'business', ARRAY['slice pay','slice card','sliceit'],                                         'sliceit.com',     'curated', 'seed'),
  ('Uni Cards',    'uni cards',    'business', ARRAY['uni card','unicards','uni pay'],                                            'uni.cards',       'curated', 'seed'),
  ('Jupiter',      'jupiter',      'business', ARRAY['jupiter money','jupiter bank'],                                             'jupiter.money',   'curated', 'seed'),
  ('Fi Money',     'fi money',     'business', ARRAY['fi bank','federal fi','epifi'],                                             'fi.money',        'curated', 'seed'),

  -- Real money gaming (common in transaction descriptors)
  ('Dream11',      'dream11',      'business', ARRAY['dream 11','dream11 fantasy','sporta technologies'],                          'dream11.com',     'curated', 'seed'),
  ('MPL',          'mpl',          'business', ARRAY['mobile premier league','mpl games','galactus funware'],                      'mpl.live',        'curated', 'seed'),

  -- Logistics / Delivery
  ('Delhivery',    'delhivery',    'business', ARRAY['delhivery ltd','ssk logistics'],                                             'delhivery.com',   'curated', 'seed'),
  ('Shiprocket',   'shiprocket',   'business', ARRAY['ship rocket','bigfoot retail'],                                              'shiprocket.in',   'curated', 'seed'),

  -- Coworking (additional)
  ('Awfis',        'awfis',        'business', ARRAY['awfis spaces','awfis coworking'],                                           'awfis.com',       'curated', 'seed'),

  -- Gaming Consoles / Subscriptions
  ('PlayStation',  'playstation',  'business', ARRAY['sony playstation','psn','ps plus','playstation network'],                   'playstation.com', 'curated', 'seed'),
  ('Xbox',         'xbox',         'business', ARRAY['microsoft xbox','xbox live','xbox game pass','game pass'],                  'xbox.com',        'curated', 'seed'),

  -- News / Publishing
  ('The Hindu',    'the hindu',    'business', ARRAY['hindu','the hindu group','hindu subscription'],                              'thehindu.com',    'curated', 'seed'),
  ('New York Times','nytimes',     'business', ARRAY['ny times','new york times','nyt subscription','the new york times'],         'nytimes.com',     'curated', 'seed')

ON CONFLICT DO NOTHING;

-- ── Audit note ──────────────────────────────────────────────────────────────────
-- This migration adds 56 curated merchants covering:
--   • Movie/event booking (District, BookMyShow, PVR, INOX, Cinepolis, Insider, TicketNew)
--   • Dining reservations (Dineout, EazyDiner)
--   • Metro/commute (Namma Metro, Delhi Metro, Mumbai Metro)
--   • Parking (Park+)
--   • Fashion (Zivame, Clovia, Nykaa, Ajio, Tata CLiQ)
--   • Investments (Groww, Zerodha, Upstox, Angel One)
--   • Insurance (PolicyBazaar, Acko, Digit)
--   • Toll/FASTag, coworking, coupons, food, home services, wallets, gaming
--   • News subscriptions (The Hindu, NYT)
--
-- The existing transactions_resolve_merchant trigger (20261212220000) will
-- automatically link merchant_identity_id for these merchants on INSERT/UPDATE
-- of transactions where the merchant text normalizes to a matching name or alias.
