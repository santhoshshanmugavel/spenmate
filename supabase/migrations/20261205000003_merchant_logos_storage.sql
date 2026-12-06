-- SPENMATE Merchant Identity Engine — Storage bucket for merchant logo assets.
--
-- Bucket is PRIVATE: authenticated users never access objects directly.
-- Logos are served exclusively through server-generated signed URLs
-- (1-hour TTL via merchantAssetsRepo.getMerchantLogoSignedUrl).
-- All writes run under the service role (the logo pipeline), which bypasses RLS.
--
-- Path scheme: {merchant_id}/{provider}.png
-- e.g. a9b8c7d6-…/logo_dev.png
--
-- No user_id prefix: shared merchants have no owner, and the logo pipeline
-- always writes as service role.
--
-- Signed URLs bypass RLS (the storage server verifies the signed token
-- independently of the caller's auth JWT), so no SELECT policy for
-- authenticated role is needed.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'merchant-logos',
  'merchant-logos',
  false,
  512000,   -- 500 KB max: more than enough for a 128-px PNG from Logo.dev
  array['image/png', 'image/webp', 'image/svg+xml']
)
on conflict (id) do nothing;

-- No authenticated-role SELECT/INSERT/UPDATE/DELETE policies.
-- Direct object access by an authenticated user JWT will return 400 (blocked by RLS).
-- Service role bypasses RLS for all writes (upload, upsert, delete).
-- Signed-URL reads are verified by the storage server token, not by RLS policies.
