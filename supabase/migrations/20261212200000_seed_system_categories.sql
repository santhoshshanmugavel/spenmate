-- Seed system categories that should always exist for all users.
-- Safe to re-apply: skips any name already present with user_id IS NULL.
-- "Snacks" is added here (was missing from the original seed).

insert into categories (user_id, name, icon, is_system)
select null, v.name, v.icon, true
from (values
  ('Dining',           'utensils'),
  ('Groceries',        'shopping-cart'),
  ('Transport',        'car'),
  ('Shopping',         'bag'),
  ('Entertainment',    'clapperboard'),
  ('Bills & Utilities','receipt'),
  ('Health',           'heart-pulse'),
  ('Travel',           'plane'),
  ('Income',           'wallet'),
  ('Other',            'ellipsis'),
  ('Snacks',           'cookie')
) as v(name, icon)
where not exists (
  select 1 from categories c where c.user_id is null and c.name = v.name
);
