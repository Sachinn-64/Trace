ALTER TABLE "CallSite" ADD COLUMN "owner" INTEGER,
  ADD CONSTRAINT "CallSite_snapshotId_owner_fkey" FOREIGN KEY ("snapshotId", "owner")
  REFERENCES "CodeSymbol" ("snapshotId", "ordinal") ON DELETE CASCADE ON UPDATE CASCADE;
