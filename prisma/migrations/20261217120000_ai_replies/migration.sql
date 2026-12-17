-- CreateEnum
CREATE TYPE "AiReplyStatus" AS ENUM ('USED', 'FALLBACK', 'SKIPPED');

-- AlterEnum
ALTER TYPE "DmStatus" ADD VALUE 'SKIPPED_AI';

-- AlterTable
ALTER TABLE "InstagramAccount" ADD COLUMN     "aiAgentEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "aiAgentLastCheckedAt" TIMESTAMP(3),
ADD COLUMN     "aiAgentLastError" TEXT,
ADD COLUMN     "aiAgentSecret" TEXT,
ADD COLUMN     "aiAgentWebhookUrl" TEXT;

-- AlterTable
ALTER TABLE "Automation" ADD COLUMN     "aiReplyEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "aiWebhookUrlOverride" TEXT;

-- AlterTable
ALTER TABLE "DmLog" ADD COLUMN     "aiDmText" TEXT,
ADD COLUMN     "aiError" TEXT,
ADD COLUMN     "aiPublicReplyText" TEXT,
ADD COLUMN     "aiStatus" "AiReplyStatus";

