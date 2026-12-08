CREATE TABLE "DiagnosticReceipt" (
    "id" UUID NOT NULL,
    "processedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DiagnosticReceipt_pkey" PRIMARY KEY ("id")
);
