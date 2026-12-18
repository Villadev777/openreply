-- AlterTable
ALTER TABLE "Automation" ADD COLUMN     "aiIntent" TEXT,
ADD COLUMN     "aiIntentEnabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "DmLog" ADD COLUMN     "aiOpeningDmText" TEXT;

