# Radar Marketing deployment

This repository starts from the unmodified Plunk `v0.15.0` release at commit
`6c595c1c1ef18332203d71986f29723b979a311d`. The upstream repository and its
`LICENSE` remain the source of truth for application code. This project is a
standalone Maré Maria deployment and tracks its deployment configuration here.

Plunk is licensed under GNU AGPL version 3. If this deployment is modified,
the corresponding source for the version users interact with must be offered
to those users under the license terms. Do not put secrets in this repository.

## Railway layout

- `radar-marketing` is a separate Railway project.
- Plunk runs from the upstream Dockerfile as one container with `SERVICE=all`.
- The container's Nginx listens on port `80` and routes by the request host.
- PostgreSQL and Redis are separate Railway services. Plunk runs database
  migrations at container startup and needs both `DATABASE_URL` and
  `DIRECT_DATABASE_URL` to use the direct PostgreSQL connection.
- Plunk needs S3-compatible storage whose uploaded objects are publicly
  readable. `S3_PUBLIC_URL` is used to construct permanent object URLs;
  Railway Buckets are private and do not satisfy that requirement by
  themselves.
- In the pinned `v0.15.0` source, the S3 client signs requests for `us-east-1`.
  Put the dedicated public-assets bucket in `us-east-1`, even though SES is in
  `sa-east-1`. Pre-create that bucket with public `GetObject` access; Plunk
  attempts to apply this policy itself, but logs and continues if the runtime
  key cannot change bucket policies.

## Hostnames

The upstream container routes by hostname through Nginx on port `80`. The
current Railway plan permits two custom domains on this service, which covers
the MVP API and dashboard routes:

| Plunk setting | Hostname |
| --- | --- |
| `API_DOMAIN` | `marketing-api.maremaria.com.br` |
| `DASHBOARD_DOMAIN` | `marketing.maremaria.com.br` |
| `LANDING_DOMAIN` | `marketing-site.maremaria.com.br` (not routed in the MVP) |
| `WIKI_DOMAIN` | `marketing-docs.maremaria.com.br` (not routed in the MVP) |

Unsubscribe pages are served by the dashboard domain. The landing page and
wiki hosts are configured but are not mapped on Railway under the current
two-domain limit. Use `USE_HTTPS=true` because Railway terminates TLS for the
API and dashboard domains.

## Amazon SES

Use the existing Amazon SES account in `sa-east-1`. Keep the account's current
send quota; leave `EMAIL_RATE_LIMIT_PER_SECOND` unset so Plunk reads the SES
quota at startup. Give Radar Marketing its own verified sender identity,
`newsletter.maremaria.com.br`, and send from that subdomain. Do not add the
existing root identity `maremaria.com.br` to Plunk: Plunk configures a custom
MAIL FROM domain and disables feedback forwarding when an identity is verified.
Keeping Plunk on its own identity prevents those changes from affecting Mautic
or the existing Radar.

Use `plunk.newsletter.maremaria.com.br` as its MAIL FROM domain. Create the
identity, DKIM, MAIL FROM, configuration sets, and SNS topic without changing
the existing `mare-maria-production` configuration set. Subscribe the new
topic to
`https://marketing-api.maremaria.com.br/webhooks/sns` and route sends,
deliveries, opens, clicks, bounces, and complaints to it. The no-tracking
configuration set should route sends, deliveries, bounces, and complaints.

The runtime IAM principal needs `ses:SendRawEmail`, `ses:GetSendQuota`,
`ses:GetIdentityVerificationAttributes`, `ses:GetIdentityDkimAttributes`,
`ses:VerifyDomainDkim`, `ses:SetIdentityMailFromDomain`, and
`ses:SetIdentityFeedbackForwardingEnabled`, scoped to the dedicated sender
identity where the action supports resource scoping. Scope S3 runtime access to
the assets bucket with `s3:ListBucket` on the bucket and `s3:PutObject` on its
objects. Pre-create the bucket's public `s3:GetObject` policy; the runtime key
does not need permission to change bucket policy. Provisioning the identity,
configuration sets, SNS topic, bucket policy, and runtime key requires separate
AWS setup permissions.

Keep AWS credentials, database passwords, S3 keys, and `JWT_SECRET` in Railway
service variables only. Allow the first administrator to sign up, then set
`DISABLE_SIGNUPS=true`.

## MVP acceptance

Use controlled test recipients. Confirm the dashboard, contact and segment
creation, campaign editor, test send, immediate send, scheduled send, actual
inbox receipt, SES event processing, unsubscribe flow, and duplicate-send
prevention. A successful deploy or HTTP response alone is not acceptance.
