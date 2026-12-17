-- CreateEnum
CREATE TYPE "AiEngine" AS ENUM ('N8N', 'BUILTIN');

-- CreateEnum
CREATE TYPE "AiProvider" AS ENUM ('OPENAI', 'ANTHROPIC', 'GEMINI', 'OPENROUTER');

-- AlterTable
ALTER TABLE "InstagramAccount" ADD COLUMN     "aiApiKey" TEXT,
ADD COLUMN     "aiEngine" "AiEngine" NOT NULL DEFAULT 'N8N',
ADD COLUMN     "aiInstructions" TEXT,
ADD COLUMN     "aiModel" TEXT,
ADD COLUMN     "aiProvider" "AiProvider",
ADD COLUMN     "aiTemperature" DOUBLE PRECISION;

