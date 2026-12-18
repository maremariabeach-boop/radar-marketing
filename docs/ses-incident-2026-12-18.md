# Maré Maria SES incident — 2026-12-18

Observed: verified SES Open and Click events reached the HTTPS endpoint with HTTP 200 today. Yesterday, six signed Send/Delivery notifications logged a missing messageId lookup (HTTP 404), including five distinct message IDs. The worker persisted the SES ID only after a reputation acceptance write. A protected project remains paused when any accepted reservation lacks a verified event after 15 minutes. The project reported one such gap, 47 pending emails and three pre-dispatch transaction timeouts. This is not evidence that the 50 new Radar recipients received emails.

The migration records transport receipt only for exact SES IDs from the verified log, constrained to the known Maré Maria project, accepted reserve and nearby timestamps. It does not manufacture delivery, change recipient status, resume controls, enqueue or retry emails. If no exact match exists the protection remains active; inspect SES/SNS evidence before doing any further data change.

The webhook now responds with retryable 503 for recent valid outbound notifications whose SES ID has not been committed, and for a transient reputation ledger failure before email effects. Old unmatched IDs and unsigned notifications remain rejected. The worker persists the provider ID before stamping reservation acceptance. Pre-provider transaction expiration leads to postponement, not a blind resend; the existing reservation/consent/limit checks remain in place.

After production rollout, verify the number of missing SES events and the queue before using the existing operator resume control. Never requeue the three failed or any accepted recipient automatically. The separate Radar SES/SQS feed requires independent verification in AWS.
