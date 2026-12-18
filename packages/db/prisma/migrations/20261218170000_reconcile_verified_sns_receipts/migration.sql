-- Recovery evidence: Railway Plunk runtime logs, 2026-12-17 UTC.
-- These specific Send/Delivery notifications passed SNS signature verification
-- before the messageId lookup returned 404. Match ONLY the same SES message ID,
-- Maré Maria production project, accepted reservation and nearby timestamps.
-- Do not mark a delivery, create a send, change consent or lift the reputation pause.
BEGIN;
WITH verified_receipts("messageId", "receivedAt") AS (
  VALUES
    ('010301a284b8efb4-dc599e76-8a01-475b-a8c4-7deb072391ab-000000', TIMESTAMP '2026-12-17 15:57:23.184'),
    ('010301a284b7b9f7-525cd92d-2a15-4fdd-ada5-26f492151678-000000', TIMESTAMP '2026-12-17 15:56:04.929'),
    ('010301a284b62bbe-fce85ab9-de68-4992-abf0-d0669e2481f1-000000', TIMESTAMP '2026-12-17 15:54:22.258'),
    ('010301a284b374d0-cae8720d-6cc1-4a82-8497-9e757dde632a-000000', TIMESTAMP '2026-12-17 15:51:24.566'),
    ('010301a284b197bf-51ecc4f8-2f0e-4adc-b7d0-8683b2316a46-000000', TIMESTAMP '2026-12-17 15:49:22.420')
)
UPDATE "reputation_reservations" AS r
   SET "snsEventAt" = v."receivedAt", "updatedAt" = CURRENT_TIMESTAMP
  FROM "emails" AS e
  JOIN verified_receipts AS v ON e."messageId" = v."messageId"
 WHERE r."emailId" = e."id"
   AND r."projectId" = e."projectId"
   AND r."projectId" = '0a4f5666-edf1-4112-84e2-c55ef824dd19'
   AND r."status" = 'ACCEPTED'
   AND r."snsEventAt" IS NULL
   AND ABS(EXTRACT(EPOCH FROM (r."acceptedAt" - v."receivedAt"))) <= 900
   AND ABS(EXTRACT(EPOCH FROM (e."sentAt" - v."receivedAt"))) <= 900;
COMMIT;
