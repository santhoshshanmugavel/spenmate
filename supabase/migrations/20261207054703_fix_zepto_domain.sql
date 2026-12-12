-- Fix Zepto website_domain: zepto.in returns a wrong blue "S" logo on Logo.dev CDN.
-- zeptonow.com returns the correct purple Zepto wordmark logo.
UPDATE public.merchants
SET website_domain = 'zeptonow.com',
    updated_at     = now()
WHERE normalized_name = 'zepto'
  AND user_id IS NULL
  AND website_domain  = 'zepto.in';
