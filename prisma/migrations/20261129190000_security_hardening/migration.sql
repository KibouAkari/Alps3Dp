-- DropForeignKey
ALTER TABLE "Order" DROP CONSTRAINT "Order_userId_fkey";

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "pendingEmail" TEXT;

-- AlterTable
ALTER TABLE "Product" DROP COLUMN "stock";

-- AlterTable
ALTER TABLE "Order" ALTER COLUMN "userId" DROP NOT NULL;

-- Normalize legacy names and retain the earliest account when old registrations
-- produced duplicate usernames before the unique constraint existed.
UPDATE "User" SET "username" = LOWER("username") WHERE "username" IS NOT NULL;
WITH ranked AS (
    SELECT "id", ROW_NUMBER() OVER (PARTITION BY "username" ORDER BY "createdAt", "id") AS position
    FROM "User"
    WHERE "username" IS NOT NULL
)
UPDATE "User" SET "username" = NULL
WHERE "id" IN (SELECT "id" FROM ranked WHERE position > 1);

-- CreateTable
CREATE TABLE "RateLimitBucket" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "resetAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RateLimitBucket_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "RateLimitBucket_resetAt_idx" ON "RateLimitBucket"("resetAt");

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE UNIQUE INDEX "User_pendingEmail_key" ON "User"("pendingEmail");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Older guest checkout created throwaway users only to satisfy Order.userId.
-- Their orders remain in accounting with a null user reference.
DELETE FROM "User" WHERE "email" LIKE 'guest.%@alps3dp.internal';
