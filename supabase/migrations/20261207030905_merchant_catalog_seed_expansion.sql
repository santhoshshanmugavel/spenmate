-- Merchant catalog expansion: quick-commerce, AI tools, and additional services
-- missing from the Phase 1 foundation seed.
-- ON CONFLICT DO NOTHING makes this re-runnable (idempotent).

INSERT INTO public.merchants (canonical_name, normalized_name, entity_type, aliases, website_domain, verification_status, identity_source)
VALUES
  -- Quick commerce (critical: Blinkit, Zepto missing from Phase 1 seed)
  ('Blinkit',         'blinkit',         'business', ARRAY['blink it','blinkit delivery','grofers'],              'blinkit.com',      'curated', 'seed'),
  ('Zepto',           'zepto',           'business', ARRAY['zepto delivery','zepto grocery'],                     'zepto.in',         'curated', 'seed'),
  ('BigBasket',       'bigbasket',       'business', ARRAY['big basket','innovative retail'],                     'bigbasket.com',    'curated', 'seed'),
  ('Dunzo',           'dunzo',           'business', ARRAY['dunzo delivery','dunzo daily'],                       'dunzo.com',        'curated', 'seed'),

  -- AI tools / subscriptions
  ('ChatGPT',         'chatgpt',         'business', ARRAY['openai','chat gpt','chatgpt plus','openai chatgpt'],  'openai.com',       'curated', 'seed'),
  ('Claude',          'claude',          'business', ARRAY['anthropic','claude ai','anthropic claude'],           'anthropic.com',    'curated', 'seed'),
  ('Gemini',          'gemini',          'business', ARRAY['google gemini','bard','google bard'],                 'gemini.google.com','curated', 'seed'),
  ('Perplexity',      'perplexity',      'business', ARRAY['perplexity ai','perplexity pro'],                    'perplexity.ai',    'curated', 'seed'),

  -- Streaming (additional)
  ('Apple Music',     'apple music',     'business', ARRAY['itunes','apple music subscription'],                  'music.apple.com',  'curated', 'seed'),
  ('JioSaavn',        'jiosaavn',        'business', ARRAY['jio saavn','saavn'],                                  'jiosaavn.com',     'curated', 'seed'),
  ('Gaana',           'gaana',           'business', ARRAY['gaana music','times internet'],                       'gaana.com',        'curated', 'seed'),
  ('Mubi',            'mubi',            'business', ARRAY['mubi film'],                                          'mubi.com',         'curated', 'seed'),

  -- Payments / fintech (additional)
  ('Razorpay',        'razorpay',        'business', ARRAY['razorpay payment','razorpay pg'],                     'razorpay.com',     'curated', 'seed'),
  ('Cashfree',        'cashfree',        'business', ARRAY['cashfree payments'],                                  'cashfree.com',     'curated', 'seed'),

  -- Health / fitness
  ('PharmEasy',       'pharmeasy',       'business', ARRAY['pharm easy','api holdings'],                          'pharmeasy.in',     'curated', 'seed'),
  ('Netmeds',         'netmeds',         'business', ARRAY['net meds','netmeds pharmacy'],                        'netmeds.com',      'curated', 'seed'),
  ('1mg',             '1mg',             'business', ARRAY['tata 1mg','tata health'],                             '1mg.com',          'curated', 'seed'),
  ('Cult.fit',        'cult fit',        'business', ARRAY['cult fit','curefit','cure.fit'],                      'cult.fit',         'curated', 'seed'),

  -- Education
  ('BYJU''S',         'byjus',           'business', ARRAY['byjus','think and learn','byju'],                     'byjus.com',        'curated', 'seed'),
  ('Unacademy',       'unacademy',       'business', ARRAY['sorting hat','unacademy learn'],                      'unacademy.com',    'curated', 'seed'),
  ('Coursera',        'coursera',        'business', ARRAY['coursera inc','coursera course'],                     'coursera.org',     'curated', 'seed'),

  -- Utilities / telecom (additional)
  ('BESCOM',          'bescom',          'government',ARRAY['bangalore electricity','bescom electricity'],         'bescom.org',       'curated', 'seed'),
  ('Tata Power',      'tata power',      'utility',  ARRAY['tata power company','tpddl'],                         'tatapower.com',    'curated', 'seed'),

  -- Travel / hotels
  ('Goibibo',         'goibibo',         'business', ARRAY['go ibibo','go-ibibo'],                                'goibibo.com',      'curated', 'seed'),
  ('OYO',             'oyo',             'business', ARRAY['oyo rooms','oyo hotels'],                             'oyorooms.com',     'curated', 'seed'),
  ('Treebo',          'treebo',          'business', ARRAY['treebo hotels'],                                      'treebo.com',       'curated', 'seed')
ON CONFLICT DO NOTHING;
