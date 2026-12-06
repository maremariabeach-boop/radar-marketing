-- Keep the DDL and scoped seed atomic. PostgreSQL rolls the full migration back
-- if any statement fails, allowing Prisma to retry the unapplied migration cleanly.
BEGIN;

CREATE TYPE "ReputationReservationStatus" AS ENUM ('RESERVED', 'ACCEPTED', 'UNKNOWN', 'RELEASED');

CREATE TABLE "project_reputation_controls" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "dailyLimit" INTEGER NOT NULL DEFAULT 500,
    "batchSize" INTEGER NOT NULL DEFAULT 100,
    "batchIntervalMinutes" INTEGER NOT NULL DEFAULT 60,
    "automaticIncrease" BOOLEAN NOT NULL DEFAULT false,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "pauseReason" TEXT,
    "pausedAt" TIMESTAMP(3),
    "nextBatchAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_reputation_controls_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "project_reputation_controls_projectId_key" ON "project_reputation_controls"("projectId");

ALTER TABLE "project_reputation_controls"
    ADD CONSTRAINT "project_reputation_controls_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "reputation_campaign_runs" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "totalRecipients" INTEGER NOT NULL,
    "remainingRecipients" INTEGER NOT NULL,
    "cancelledRecipients" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reputation_campaign_runs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "reputation_campaign_runs_campaignId_key" ON "reputation_campaign_runs"("campaignId");
CREATE INDEX "reputation_campaign_runs_projectId_active_createdAt_idx" ON "reputation_campaign_runs"("projectId", "active", "createdAt");

ALTER TABLE "reputation_campaign_runs"
    ADD CONSTRAINT "reputation_campaign_runs_campaignId_fkey"
    FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "reputation_campaign_runs"
    ADD CONSTRAINT "reputation_campaign_runs_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "reputation_reservations" (
    "id" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "campaignId" TEXT,
    "projectId" TEXT NOT NULL,
    "status" "ReputationReservationStatus" NOT NULL DEFAULT 'RESERVED',
    "reservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),
    "snsEventAt" TIMESTAMP(3),
    "batchId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reputation_reservations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "reputation_reservations_emailId_key" ON "reputation_reservations"("emailId");
CREATE INDEX "reputation_reservations_projectId_status_reservedAt_idx" ON "reputation_reservations"("projectId", "status", "reservedAt");
CREATE INDEX "reputation_reservations_projectId_acceptedAt_idx" ON "reputation_reservations"("projectId", "acceptedAt");

ALTER TABLE "reputation_reservations"
    ADD CONSTRAINT "reputation_reservations_emailId_fkey"
    FOREIGN KEY ("emailId") REFERENCES "emails"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "reputation_reservations"
    ADD CONSTRAINT "reputation_reservations_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "reputation_reservations_projectId_campaignId_idx" ON "reputation_reservations"("projectId", "campaignId");

-- Enable the initial 500-per-24-hour warming configuration only for Maré Maria's
-- known production project. Other Plunk projects remain unchanged.
INSERT INTO "project_reputation_controls" (
    "id", "projectId", "enabled", "dailyLimit", "batchSize",
    "batchIntervalMinutes", "automaticIncrease", "paused", "createdAt", "updatedAt"
)
SELECT
    'mare-maria-reputation-control-v1',
    '0a4f5666-edf1-4112-84e2-c55ef824dd19',
    true,
    500,
    100,
    60,
    false,
    false,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
WHERE EXISTS (
    SELECT 1 FROM "projects" WHERE "id" = '0a4f5666-edf1-4112-84e2-c55ef824dd19'
)
ON CONFLICT ("projectId") DO NOTHING;

COMMIT;
