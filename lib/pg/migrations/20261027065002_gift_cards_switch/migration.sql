-- Gift cards gained one switch for the whole feature (2026-10-27): Settings →
-- Gift cards → Gift cards, `featureEnabled` in the settings row's gift_cards.
-- Off hides gift cards everywhere and no card can be used, and a new business
-- starts with it off (lib/settings/sections/gift-cards.ts). A business that
-- already sold, issued or imported a card, or had selling switched on, keeps
-- gift cards working: it is switched on here. A row that already says either
-- way is left as it is.
UPDATE "settings"
SET "gift_cards" = "gift_cards" || '{"featureEnabled": true}'::jsonb
WHERE ("gift_cards" -> 'featureEnabled') IS NULL
  AND (EXISTS (SELECT 1 FROM "gift_cards") OR "gift_cards" ->> 'enabled' = 'true');
