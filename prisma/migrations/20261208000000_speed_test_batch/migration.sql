-- Groups the mobile and desktop tests that ran together.
ALTER TABLE "SpeedTest" ADD COLUMN "batchId" TEXT;
CREATE INDEX "SpeedTest_shop_batchId_idx" ON "SpeedTest"("shop", "batchId");
