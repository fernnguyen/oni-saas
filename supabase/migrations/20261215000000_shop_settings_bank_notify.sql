-- migration: 20261215000000_shop_settings_bank_notify
-- ONI.vn — iPhone transaction notices: post matched notices straight to the ledger (default on),
-- up to a per-transfer limit; above it, or when switched off, a person confirms.

ALTER TABLE public.shop_settings
ADD COLUMN IF NOT EXISTS bank_notify_auto_post BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE public.shop_settings
ADD COLUMN IF NOT EXISTS bank_notify_auto_max_amount NUMERIC(18, 2) NOT NULL DEFAULT 10000000;
