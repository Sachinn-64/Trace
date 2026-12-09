ALTER TYPE "ReviewStatus" ADD VALUE 'ANALYZED';
ALTER TYPE "ReviewStatus" ADD VALUE 'SKIPPED';

-- AlterTable
ALTER TABLE "ReviewJob" ADD COLUMN     "aiStartedAt" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "BugAnalysis" (
    "reviewId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "estimatedCostUsd" DOUBLE PRECISION,
    "includedHunks" INTEGER NOT NULL,
    "omittedHunks" INTEGER NOT NULL,
    "excludedFiles" INTEGER NOT NULL,
    "rejectedCount" INTEGER NOT NULL,
    "rejected" JSONB NOT NULL,

    CONSTRAINT "BugAnalysis_pkey" PRIMARY KEY ("reviewId")
);

-- CreateTable
CREATE TABLE "Finding" (
    "id" UUID NOT NULL,
    "reviewId" UUID NOT NULL,
    "agent" TEXT NOT NULL DEFAULT 'BUG',
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "startLine" INTEGER NOT NULL,
    "endLine" INTEGER NOT NULL,
    "side" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "related" JSONB NOT NULL,
    "suggestedFix" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "validationStatus" TEXT NOT NULL DEFAULT 'EVIDENCE_MATCHED',
    "validationRationale" TEXT NOT NULL DEFAULT 'Quoted lines match the supplied diff. Semantic validity has not been assessed.',

    CONSTRAINT "Finding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Finding_reviewId_idx" ON "Finding"("reviewId");

-- AddForeignKey
ALTER TABLE "BugAnalysis" ADD CONSTRAINT "BugAnalysis_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Review"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Finding" ADD CONSTRAINT "Finding_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "BugAnalysis"("reviewId") ON DELETE CASCADE ON UPDATE CASCADE;

