-- migration: 20261215010000_shop_settings_bank_notify_enabled
-- ONI.vn — a branch confirms transfers with either SePay or the owner's paired iPhones, never both.
-- true: iPhone notices are accepted (and the SePay webhook token is cleared by the app);
-- false (default): iPhone notices and pairing are refused.

ALTER TABLE public.shop_settings
ADD COLUMN IF NOT EXISTS bank_notify_enabled BOOLEAN NOT NULL DEFAULT false;
