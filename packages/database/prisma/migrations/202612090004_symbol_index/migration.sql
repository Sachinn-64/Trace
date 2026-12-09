-- CreateTable
CREATE TABLE "RepositorySnapshot" (
    "id" UUID NOT NULL,
    "installationId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "headSha" TEXT NOT NULL,
    "profile" TEXT NOT NULL,

    CONSTRAINT "RepositorySnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RepositoryFile" (
    "snapshotId" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "sha" TEXT NOT NULL,

    CONSTRAINT "RepositoryFile_pkey" PRIMARY KEY ("snapshotId","path")
);

-- CreateTable
CREATE TABLE "CodeSymbol" (
    "snapshotId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "path" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "startLine" INTEGER NOT NULL,
    "endLine" INTEGER NOT NULL,

    CONSTRAINT "CodeSymbol_pkey" PRIMARY KEY ("snapshotId","ordinal")
);

-- CreateTable
CREATE TABLE "CallSite" (
    "snapshotId" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "line" INTEGER NOT NULL,
    "column" INTEGER NOT NULL,
    "target" INTEGER NOT NULL,

    CONSTRAINT "CallSite_pkey" PRIMARY KEY ("snapshotId","path","line","column","target")
);

-- CreateTable
CREATE TABLE "ReviewIndex" (
    "reviewId" UUID NOT NULL,
    "snapshotId" UUID,
    "skipReason" TEXT,

    CONSTRAINT "ReviewIndex_pkey" PRIMARY KEY ("reviewId")
);

-- CreateTable
CREATE TABLE "ChangedSymbol" (
    "reviewId" UUID NOT NULL,
    "snapshotId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,

    CONSTRAINT "ChangedSymbol_pkey" PRIMARY KEY ("reviewId","snapshotId","ordinal")
);

-- CreateIndex
CREATE UNIQUE INDEX "RepositorySnapshot_installationId_repositoryId_headSha_prof_key" ON "RepositorySnapshot"("installationId", "repositoryId", "headSha", "profile");

-- CreateIndex
CREATE INDEX "CallSite_snapshotId_target_idx" ON "CallSite"("snapshotId", "target");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewIndex_reviewId_snapshotId_key" ON "ReviewIndex"("reviewId", "snapshotId");

-- AddForeignKey
ALTER TABLE "RepositorySnapshot" ADD CONSTRAINT "RepositorySnapshot_installationId_repositoryId_fkey" FOREIGN KEY ("installationId", "repositoryId") REFERENCES "Repository"("installationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepositoryFile" ADD CONSTRAINT "RepositoryFile_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "RepositorySnapshot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodeSymbol" ADD CONSTRAINT "CodeSymbol_snapshotId_path_fkey" FOREIGN KEY ("snapshotId", "path") REFERENCES "RepositoryFile"("snapshotId", "path") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CallSite" ADD CONSTRAINT "CallSite_snapshotId_path_fkey" FOREIGN KEY ("snapshotId", "path") REFERENCES "RepositoryFile"("snapshotId", "path") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CallSite" ADD CONSTRAINT "CallSite_snapshotId_target_fkey" FOREIGN KEY ("snapshotId", "target") REFERENCES "CodeSymbol"("snapshotId", "ordinal") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewIndex" ADD CONSTRAINT "ReviewIndex_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Review"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewIndex" ADD CONSTRAINT "ReviewIndex_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "RepositorySnapshot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChangedSymbol" ADD CONSTRAINT "ChangedSymbol_reviewId_snapshotId_fkey" FOREIGN KEY ("reviewId", "snapshotId") REFERENCES "ReviewIndex"("reviewId", "snapshotId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChangedSymbol" ADD CONSTRAINT "ChangedSymbol_snapshotId_ordinal_fkey" FOREIGN KEY ("snapshotId", "ordinal") REFERENCES "CodeSymbol"("snapshotId", "ordinal") ON DELETE CASCADE ON UPDATE CASCADE;

