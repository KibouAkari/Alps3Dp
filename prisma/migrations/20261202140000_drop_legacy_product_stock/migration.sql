-- Product.stock was removed for the made-to-order shop. This idempotent
-- cleanup repairs existing databases where the earlier schema migration was
-- recorded as applied without actually removing the legacy NOT NULL column.
ALTER TABLE "Product" DROP COLUMN IF EXISTS "stock";
