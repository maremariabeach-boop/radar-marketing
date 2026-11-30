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
  `sa-east-1`. Pre-create that bucket with public `GetObject` access. Plunk
  only applies the default public-read policy when it creates a new bucket;
  startup never replaces the policy on an existing bucket.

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

Reuse the existing verified SES identity `maremaria.com.br` in `sa-east-1`.
Its DKIM status and MAIL FROM status are already `Success`, its MAIL FROM is
`bounce.maremaria.com.br`, feedback forwarding is enabled, and the account
quota is 50,000 messages per 24 hours at 14 per second. Leave
`EMAIL_RATE_LIMIT_PER_SECOND` unset so Plunk reads that quota at startup.

Set `SES_PRESERVE_SHARED_IDENTITY_DOMAIN=maremaria.com.br` and
`MAIL_FROM_SUBDOMAIN=bounce`. Plunk reads the existing DKIM and MAIL FROM
attributes and sends through the verified root identity without changing its
DKIM, MAIL FROM, forwarding, or identity state. Do not create a new SES
identity or change the shared `mare-maria-production` configuration set.

Create one Radar-only configuration set named `radar-marketing` and one SNS
topic named `radar-marketing-ses-events`. Route send, delivery, open, click,
bounce, and complaint events from this configuration set to that topic. Subscribe
it to `https://marketing-api.maremaria.com.br/webhooks/sns` after the API host is
reachable. Leave `SES_CONFIGURATION_SET_NO_TRACKING` unset so Plunk uses this
single event path and does not create or depend on a second configuration set.

Use a dedicated public-assets bucket in `us-east-1`; do not reuse an existing
Radar or Mautic bucket because Plunk's public assets require a bucket policy.
Grant the runtime IAM user `ses:SendRawEmail` (restricted to
`maremaria.com.br` and `radar-marketing`), `ses:GetSendQuota`, the three SES
identity attribute read actions, `s3:ListBucket` on the exact bucket, and
`s3:PutObject` on its objects. It does not need permission to create SES
identities, change feedback forwarding, delete identities, or change bucket
policies.

Keep AWS credentials, database passwords, S3 keys, and `JWT_SECRET` in Railway
service variables only. Allow the first administrator to sign up, then set
`DISABLE_SIGNUPS=true`.

## MVP acceptance

Use controlled test recipients. Confirm the dashboard, contact and segment
creation, campaign editor, test send, immediate send, scheduled send, actual
inbox receipt, SES event processing, unsubscribe flow, and duplicate-send
prevention. A successful deploy or HTTP response alone is not acceptance.
