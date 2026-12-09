-- CreateEnum
CREATE TYPE "PublicationStatus" AS ENUM ('READY', 'SENDING', 'PUBLISHED', 'FAILED', 'UNCERTAIN', 'STALE');

-- AlterTable
ALTER TABLE "BugAnalysis" ADD COLUMN     "validationInputTokens" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "validationModel" TEXT,
ADD COLUMN     "validationOutputTokens" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "validationPrompt" TEXT;

-- CreateTable
CREATE TABLE "Publication" (
    "id" UUID NOT NULL,
    "reviewId" UUID NOT NULL,
    "status" "PublicationStatus" NOT NULL DEFAULT 'READY',
    "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "intent" BOOLEAN NOT NULL DEFAULT false,
    "remoteReviewId" TEXT,
    "remoteCheckId" TEXT,
    "reason" TEXT,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Publication_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Publication_reviewId_key" ON "Publication"("reviewId");

-- CreateIndex
CREATE INDEX "Publication_status_availableAt_idx" ON "Publication"("status", "availableAt");

-- AddForeignKey
ALTER TABLE "Publication" ADD CONSTRAINT "Publication_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Review"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "Finding" ADD COLUMN "validationLine" INTEGER;
