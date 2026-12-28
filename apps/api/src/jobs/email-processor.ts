/**
 * Background Job: Email Processor
 * Processes individual emails from the queue (for all sources: transactional, campaign, workflow)
 *
 * This is the only send path. `EmailService.sendEmail` used to hold a second copy of it, tested
 * while this one was not, and the two had drifted; it has been removed. The behaviour those tests
 * claimed to cover -- PENDING → SENDING → SENT, the failure transition, send idempotency, and
 * attachments reaching SES -- is implemented here and is currently untested, because the job body
 * is inline in `createEmailWorker` and cannot be called without a queue. Extracting it is worth
 * doing before this logic is next changed.
 */

import {CampaignStatus, EmailStatus, WorkflowExecutionStatus} from '@plunk/db';
import {isMailboxSimulatorAddress} from '@plunk/shared';
import type {SendEmailJobData} from '@plunk/types';
import {DelayedError, type Job, Worker} from 'bullmq';
import signale from 'signale';

import {
  DASHBOARD_URI,
  EMAIL_RATE_LIMIT_PER_SECOND,
  EMAIL_WORKER_CONCURRENCY,
  EMAIL_WORKER_MAX_CONCURRENCY,
  RADAR_NATIVE_JOURNEY_GUARD_URL,
} from '../app/constants.js';
import {prisma} from '../database/prisma.js';
import {CampaignService} from '../services/CampaignService.js';
import {
  bodyHasListManagementLink,
  buildEmailHeaders,
  classifyEmail,
  isCommercialEmail,
  withSourceEmail,
} from '../services/EmailHeaderService.js';
import {EmailService} from '../services/EmailService.js';
import {EventService} from '../services/EventService.js';
import {MeterService} from '../services/MeterService.js';
import {emailQueue} from '../services/QueueService.js';
import {ReputationControlService} from '../services/ReputationControlService.js';
import {SecurityService} from '../services/SecurityService.js';
import {radarExpiryReason, radarHeader} from '../services/RadarDispatchGuard.js';
import {EPIC_QUARANTINE_EMAILS} from '../services/epic-historical-quarantine.js';
import {getSendingQuota, sendRawEmail} from '../services/SESService.js';

const REPUTATION_RECHECK_DELAY_MS = 5 * 60 * 1000;
const REPUTATION_PAUSE_RECHECK_DELAY_MS = 24 * 60 * 60 * 1000;
const RADAR_NATIVE_JOURNEY_KEY = 'welcome-promo20-v1';

type NativeJourneyContext = {
  journeyKey: string;
  signupAt: string;
  activationAt: string;
  customerKey: string;
  source: string;
  sourceEventId: string;
};

function nativeJourneyContext(context: unknown): NativeJourneyContext | null {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return null;
  const native = (context as Record<string, unknown>).radarNativeJourney;
  if (!native || typeof native !== 'object' || Array.isArray(native)) return null;
  const value = native as Record<string, unknown>;
  return {
    journeyKey: String(value.journeyKey || ''),
    signupAt: String(value.signupAt || ''),
    activationAt: String(value.activationAt || ''),
    customerKey: String(value.customerKey || ''),
    source: String(value.source || ''),
    sourceEventId: String(value.sourceEventId || ''),
  };
}

async function checkRadarNativeEligibility(
  guardUrl: string,
  projectSecret: string,
  contactId: string,
  native: NativeJourneyContext,
): Promise<{eligible: boolean; reason?: string}> {
  if (!guardUrl || !projectSecret) throw new Error('Radar eligibility guard is not configured');
  const url = new URL(guardUrl);
  const localHttp = process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !localHttp) throw new Error('Radar eligibility guard must use HTTPS');
  if (url.username || url.password || url.search || url.hash) throw new Error('Radar eligibility guard URL is invalid');
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
    headers: {'content-type': 'application/json', authorization: `Bearer ${projectSecret}`},
    body: JSON.stringify({contactId, ...native}),
  });
  if (!response.ok) throw new Error(`Radar eligibility guard returned HTTP ${response.status}`);
  const result = (await response.json()) as Record<string, unknown>;
  if (typeof result.eligible !== 'boolean' || result.journeyKey !== native.journeyKey
    || result.signupAt !== native.signupAt || result.activationAt !== native.activationAt) {
    throw new Error('Radar eligibility guard response did not match the native journey context');
  }
  return {eligible: result.eligible, reason: typeof result.reason === 'string' ? result.reason : undefined};
}

async function cancelNativeExecution(executionId: string, reason: string): Promise<void> {
  await prisma.$transaction(async tx => {
    await tx.workflowExecution.updateMany({
      where: {
        id: executionId,
        status: {in: [WorkflowExecutionStatus.RUNNING, WorkflowExecutionStatus.WAITING]},
      },
      data: {status: WorkflowExecutionStatus.CANCELLED, completedAt: new Date(), exitReason: reason},
    });
    await tx.email.updateMany({
      where: {workflowExecutionId: executionId, status: EmailStatus.PENDING},
      data: {status: EmailStatus.FAILED, error: reason},
    });
  });
}

async function deferEmailForReputation(
  job: Job<SendEmailJobData>,
  emailId: string,
  retryAt?: Date,
  radarDeferred = false,
): Promise<never> {
  await prisma.email.updateMany({where: {id: emailId, status: EmailStatus.SENDING}, data: {status: EmailStatus.PENDING, ...(radarDeferred ? {error: 'RADAR_REPUTATION_DEFERRED'} : {})}});
  await job.moveToDelayed(
    Math.max(Date.now() + 1, retryAt?.getTime() ?? Date.now() + REPUTATION_RECHECK_DELAY_MS),
    job.token,
  );
  throw new DelayedError();
}

/**
 * Determine the email sending rate limit (emails per second)
 * Priority: ENV variable > AWS SES quota > Safe default (14)
 */
async function getEmailRateLimit(): Promise<number> {
  const DEFAULT_RATE_LIMIT = 14; // AWS SES sandbox limit - safe default

  // If env variable is set, use it (override)
  if (EMAIL_RATE_LIMIT_PER_SECOND !== undefined) {
    signale.info(`[EMAIL-PROCESSOR] Using rate limit from environment: ${EMAIL_RATE_LIMIT_PER_SECOND} emails/second`);
    return EMAIL_RATE_LIMIT_PER_SECOND;
  }

  // Try to fetch from AWS SES
  signale.info('[EMAIL-PROCESSOR] Fetching rate limit from AWS SES...');
  const quota = await getSendingQuota();

  if (quota) {
    signale.info(
      `[EMAIL-PROCESSOR] AWS SES quota: ${quota.maxSendRate} emails/second (${quota.sentLast24Hours}/${quota.max24HourSend} emails sent today)`,
    );
    return quota.maxSendRate;
  }

  // Fallback to safe default
  signale.warn(`[EMAIL-PROCESSOR] Failed to fetch AWS quota, using safe default: ${DEFAULT_RATE_LIMIT} emails/second`);
  return DEFAULT_RATE_LIMIT;
}

/**
 * Derive worker concurrency from the rate limit so a higher SES quota actually
 * translates into higher throughput. The mean job duration is ~0.5s (Prisma
 * reads + HTML compile + SES call + writes), so `rate * 0.5` gives ~2× headroom
 * over the per-second cap. Clamped to keep sandbox accounts useful and to
 * protect the Prisma pool on very large quotas.
 */
function deriveWorkerConcurrency(rateLimit: number): number {
  if (EMAIL_WORKER_CONCURRENCY !== undefined) {
    return EMAIL_WORKER_CONCURRENCY;
  }

  const TARGET_JOB_SECONDS = 0.5;
  const MIN_CONCURRENCY = 5;
  const derived = Math.ceil(rateLimit * TARGET_JOB_SECONDS);
  return Math.max(MIN_CONCURRENCY, Math.min(derived, EMAIL_WORKER_MAX_CONCURRENCY));
}

export async function createEmailWorker() {
  // Fetch the rate limit (from env, AWS, or default)
  const rateLimit = await getEmailRateLimit();
  const concurrency = deriveWorkerConcurrency(rateLimit);
  signale.info(
    `[EMAIL-PROCESSOR] Worker concurrency: ${concurrency} (rate limit: ${rateLimit}/s)`,
  );
  const worker = new Worker<SendEmailJobData>(
    emailQueue.name,
    async (job: Job<SendEmailJobData>) => {
      const {emailId} = job.data;

      const email = await prisma.email.findUnique({
        where: {id: emailId},
        include: {
          contact: true,
          project: true,
          template: {select: {type: true}},
          campaign: {select: {type: true, status: true}},
          workflowExecution: {
            select: {
              status: true,
              context: true,
              workflow: {select: {enabled: true, triggerConfig: true}},
            },
          },
        },
      });

      // A missing row is now an expected outcome rather than an error: cancelling a
      // campaign before it sent anything deletes its unsent emails in the background,
      // and every job already queued for them arrives here to find nothing. Throwing
      // would put each one through three retries and into the failed set -- millions
      // of executions for a large campaign, burying real failures. There is nothing to
      // send and nothing to record, so the job is simply done.
      if (!email) {
        signale.warn(`[EMAIL-PROCESSOR] Email ${emailId} no longer exists, skipping`);
        return;
      }

      if (email.status !== EmailStatus.PENDING) {
        return;
      }

      // Historical ambiguous jobs must remain isolated across retries and reputation resumption.
      // The immutable email ID also protects against missing or changed headers.
      if (EPIC_QUARANTINE_EMAILS.has(emailId)) {
        signale.warn(`[EMAIL-PROCESSOR] Historical Radar email ${emailId} remains quarantined`);
        return;
      }

      // A campaign that was cancelled (or reverted to draft) after this job was
      // queued must not keep sending. `CampaignService.processBatch` stops the batch
      // chain on its own status check, but the per-email jobs it already created are
      // in this queue and would otherwise ship regardless -- which is what made a
      // cancel of a SENDING campaign a relabel rather than a stop. Marking the email
      // FAILED rather than deleting it keeps the row that `cancel` counts when it
      // decides whether the campaign is still reversible.
      if (email.campaign && email.campaign.status !== CampaignStatus.SENDING) {
        signale.warn(
          `[EMAIL-PROCESSOR] Campaign ${email.campaignId} is ${email.campaign.status}, skipping email ${emailId}`,
        );
        await prisma.email.update({
          where: {id: emailId},
          data: {
            status: EmailStatus.FAILED,
            error: `Campaign ${email.campaign.status.toLowerCase()}`,
          },
        });
        await ReputationControlService.releaseDispatch(emailId);
        await ReputationControlService.releaseCampaignRecipients(email.campaignId!, 1);

        // No `finalizeIfDone` here: it only advances a campaign that is still
        // SENDING, and this branch runs precisely when it is not.
        return;
      }

      // Check if project is disabled
      if (email.project.disabled) {
        signale.warn(`[EMAIL-PROCESSOR] Project ${email.projectId} is disabled, cancelling email ${emailId}`);
        await prisma.email.update({
          where: {id: emailId},
          data: {
            status: EmailStatus.FAILED,
            error: 'Project is disabled',
          },
        });

        // Cancelled emails are terminal for the campaign — finalize so it doesn't
        // stay stuck in SENDING forever waiting on emails that will never be sent.
        if (email.campaignId) {
          await ReputationControlService.releaseDispatch(emailId);
          await ReputationControlService.releaseCampaignRecipients(email.campaignId, 1);
          await CampaignService.finalizeIfDone(email.campaignId);
        }
        return;
      }

      const nativeJourney = nativeJourneyContext(email.workflowExecution?.context);
      // Any native marker is commercial. The final send guard rejects malformed
      // markers, transactional templates and recipient overrides.
      const emailClass = nativeJourney ? 'marketing' : classifyEmail({
        sourceType: email.sourceType,
        templateType: email.template?.type,
        campaignType: email.campaign?.type,
        isCampaign: email.campaignId !== null,
      });
      const commercial = Boolean(nativeJourney) || isCommercialEmail({
        sourceType: email.sourceType,
        templateType: email.template?.type,
        campaignType: email.campaign?.type,
        isCampaign: email.campaignId !== null,
      });

      let reputationGuardEnabled = false;
      let providerAttemptStarted = false;
      try {
        // Update status to sending
        const claimed = await prisma.email.updateMany({
          where: {id: emailId, status: EmailStatus.PENDING, sentAt: null, messageId: null},
          data: {status: EmailStatus.SENDING},
        });
        if (!claimed.count) return;

        // Format template variables in subject and body
        const contactData = (email.contact.data as Record<string, unknown>) || {};
        const formattedEmail = EmailService.format({
          subject: email.subject,
          body: email.body,
          data: {
            email: email.contact.email,
            ...contactData,
            data: contactData,
            unsubscribeUrl: withSourceEmail(`${DASHBOARD_URI}/unsubscribe/${email.contact.id}`, emailId),
            subscribeUrl: withSourceEmail(`${DASHBOARD_URI}/subscribe/${email.contact.id}`, emailId),
            manageUrl: withSourceEmail(`${DASHBOARD_URI}/manage/${email.contact.id}`, emailId),
          },
        });

        // Compile HTML with unsubscribe footer and badge.
        // Only marketing emails get the Plunk unsubscribe footer.
        const compiledHtml = EmailService.compile({
          content: formattedEmail.body,
          contact: email.contact,
          project: email.project,
          includeUnsubscribe: emailClass === 'marketing',
          sourceEmailId: emailId,
        });

        // Use fromName from database if available, otherwise fall back to project name
        // The 'from' field in the database is just the email address
        const fromName = email.fromName || email.project.name;
        const fromEmail = email.from;

        // Parse custom headers from JSON
        const customHeaders =
          email.headers && typeof email.headers === 'object' && !Array.isArray(email.headers)
            ? (email.headers as Record<string, string>)
            : undefined;

        // Check for custom recipient override in headers
        const recipientEmail = customHeaders?.['X-Plunk-Recipient-Override'] || email.contact.email;

        // Remove internal headers before sending
        const publicHeaders = customHeaders ? {...customHeaders} : undefined;
        if (publicHeaders && 'X-Plunk-Recipient-Override' in publicHeaders) {
          delete publicHeaders['X-Plunk-Recipient-Override'];
        }

        // Build the outbound headers: standards-based defaults for the email class
        // plus any caller-supplied headers (which override the defaults).
        const outboundHeaders = buildEmailHeaders({
          emailClass,
          isCampaign: email.campaignId != null,
          hasListManagementLink: bodyHasListManagementLink(compiledHtml, email.contact.id),
          unsubscribeId: email.contact.id,
          sourceEmailId: emailId,
          customHeaders: publicHeaders,
        });

        // Build recipient with name if available
        const recipient: {name?: string; email: string} | string = email.toName
          ? {name: email.toName, email: recipientEmail}
          : recipientEmail;

        // Determine tracking based on project settings and email type
        const shouldTrack = EmailService.shouldTrackEmail(email.project.tracking, email.sourceType);

        // Check for phishing/dangerous content before sending
        const phishingCheck = await SecurityService.checkPhishingContent(
          email.projectId,
          email.project.name,
          email.from,
          formattedEmail.subject,
          compiledHtml,
        );

        if (phishingCheck.shouldDisable) {
          // Disable project immediately
          await SecurityService.disableProjectForPhishing(
            email.projectId,
            formattedEmail.subject,
            phishingCheck.confidence,
            'Phishing content detected',
          );

          // Mark email as failed
          await prisma.email.update({
            where: {id: emailId},
            data: {
              status: EmailStatus.FAILED,
              error: 'This email could not be sent. The project has been disabled. Please contact support.',
            },
          });

          throw new Error(`Project ${email.projectId} has been disabled due to a policy violation`);
        }

        // Reserve project-wide capacity at the final boundary before SES. Delayed
        // messages stay pending and can still be cancelled with the native campaign UI.
        const reservation =
          commercial
            ? await ReputationControlService.reserveDispatch({
                projectId: email.projectId,
                emailId,
                campaignId: email.campaignId,
              })
            : {enabled: false, allowed: true};
        reputationGuardEnabled = reservation.enabled;
        if (reservation.enabled && !reservation.allowed) {
          if (reservation.defer !== false) {
            signale.warn(`[EMAIL-PROCESSOR] Deferring email ${emailId}: ${reservation.reason}`);
            const retryAt = reservation.retryAt || new Date(
              Date.now() + (reservation.reason?.includes('ocupado') ? REPUTATION_RECHECK_DELAY_MS : REPUTATION_PAUSE_RECHECK_DELAY_MS),
            );
            await deferEmailForReputation(job, emailId, retryAt, Boolean(radarHeader(email.headers, 'X-Radar-Campaign-Id')));
          }

          await prisma.email.update({
            where: {id: emailId},
            data: {status: EmailStatus.FAILED, error: reservation.reason || 'Reputation capacity unavailable'},
          });
          if (email.campaignId) {
            await ReputationControlService.releaseCampaignRecipients(email.campaignId, 1);
            await CampaignService.finalizeIfDone(email.campaignId);
          }
          return;
        }

        // Revalidate at the final send boundary. This catches an opt-out, project
        // disable, workflow cancellation/failure or campaign cancellation while this job rendered
        // the message or waited in the worker. Release a held slot before stopping.
        // COMPLETED/EXITED can have a final email queued normally. Cancellation
        // and failure stop already-created emails. Fresh payment/offer decisions
        // still need to be supplied by the Radar bridge.
        const dispatchState = await prisma.email.findUnique({
          where: {id: emailId},
          select: {
            status: true,
            contact: {select: {subscribed: true}},
            project: {select: {disabled: true}},
            campaign: {select: {status: true}},
            template: {select: {type: true}},
            workflowExecution: {
              select: {
                status: true,
                context: true,
                workflow: {select: {enabled: true, triggerConfig: true}},
              },
            },
          },
        });
        const dispatchNativeJourney = nativeJourneyContext(dispatchState?.workflowExecution?.context);
        const nativeGuardBlockReason = dispatchNativeJourney && (
          dispatchNativeJourney.journeyKey !== RADAR_NATIVE_JOURNEY_KEY ||
          !dispatchNativeJourney.customerKey || !dispatchNativeJourney.sourceEventId ||
          dispatchNativeJourney.source !== 'shopify_popup' ||
          !dispatchNativeJourney.signupAt || !dispatchNativeJourney.activationAt ||
          email.sourceType !== 'WORKFLOW' || dispatchState?.template?.type === 'TRANSACTIONAL' ||
          Boolean(customHeaders?.['X-Plunk-Recipient-Override']) ||
          dispatchState?.workflowExecution?.workflow?.enabled === false
        ) || (nativeJourney && (!dispatchNativeJourney ||
          nativeJourney.journeyKey !== dispatchNativeJourney.journeyKey ||
          nativeJourney.signupAt !== dispatchNativeJourney.signupAt ||
          nativeJourney.activationAt !== dispatchNativeJourney.activationAt ||
          nativeJourney.sourceEventId !== dispatchNativeJourney.sourceEventId ||
          nativeJourney.customerKey !== dispatchNativeJourney.customerKey))
          ? 'Native commercial journey configuration is not eligible for dispatch' : null;
        const dispatchBlockReason = !dispatchState
          ? 'Email no longer exists'
          : dispatchState.project.disabled
            ? 'Project is disabled'
            : commercial && !dispatchState.contact.subscribed
              ? 'Contact is unsubscribed or suppressed'
              : email.workflowExecutionId &&
                  (!dispatchState.workflowExecution ||
                    dispatchState.workflowExecution.status === WorkflowExecutionStatus.CANCELLED ||
                    dispatchState.workflowExecution.status === WorkflowExecutionStatus.FAILED)
                ? `Workflow execution ${dispatchState.workflowExecution?.status.toLowerCase() || 'unavailable'}`
                : nativeGuardBlockReason
                  ? nativeGuardBlockReason
                : email.campaignId && dispatchState.campaign?.status !== CampaignStatus.SENDING
                  ? `Campaign ${dispatchState.campaign?.status?.toLowerCase() || 'cancelled'}`
                  : dispatchState.status !== EmailStatus.SENDING
                    ? 'Email is no longer pending dispatch'
                    : null;

        if (dispatchBlockReason) {
          if (nativeJourney && nativeGuardBlockReason && email.workflowExecutionId) {
            await cancelNativeExecution(email.workflowExecutionId, nativeGuardBlockReason);
          }
          await prisma.email.updateMany({
            where: {id: emailId, status: EmailStatus.SENDING},
            data: {status: EmailStatus.FAILED, error: dispatchBlockReason},
          });
          if (reputationGuardEnabled) {
            await ReputationControlService.releaseDispatch(emailId);
          }
          if (email.campaignId) {
            await ReputationControlService.releaseCampaignRecipients(email.campaignId, 1);
          }
          if (email.campaignId) await CampaignService.finalizeIfDone(email.campaignId);
          return;
        }

        if (dispatchNativeJourney) {
          let eligibility: {eligible: boolean; reason?: string};
          try {
            eligibility = await checkRadarNativeEligibility(
              RADAR_NATIVE_JOURNEY_GUARD_URL,
              email.project.secret,
              email.contact.id,
              dispatchNativeJourney,
            );
          } catch {
            // Keep commercial capacity reserved only while a send is immediately
            // dispatchable. A temporary Radar outage delays this one job safely.
            if (reputationGuardEnabled) await ReputationControlService.releaseDispatch(emailId);
            await deferEmailForReputation(job, emailId);
          }
          if (!eligibility!.eligible) {
            const reason = eligibility!.reason || 'recipient_ineligible';
            const exitReason = reason === 'confirmed_paid_purchase'
              ? 'Confirmed paid purchase'
              : reason === 'offer_unavailable_or_changed'
                ? 'Offer unavailable'
                : 'Marketing eligibility ended';
            await cancelNativeExecution(email.workflowExecutionId!, exitReason);
            await prisma.email.updateMany({
              where: {id: emailId, status: EmailStatus.SENDING},
              data: {status: EmailStatus.FAILED, error: exitReason},
            });
            if (reputationGuardEnabled) await ReputationControlService.releaseDispatch(emailId);
            return;
          }
        }

        const expiryReason = radarExpiryReason(email.headers);
        if (expiryReason) {
          await prisma.email.updateMany({
            where: {id: emailId, status: EmailStatus.SENDING, sentAt: null, messageId: null},
            data: {status: EmailStatus.FAILED, error: expiryReason},
          });
          if (reputationGuardEnabled) await ReputationControlService.releaseDispatch(emailId);
          return;
        }
        // Send via AWS SES
        providerAttemptStarted = true;
        const result = await sendRawEmail({
          from: {
            name: fromName,
            email: fromEmail,
          },
          to: typeof recipient === 'string' ? [recipient] : [{name: recipient.name, email: recipient.email}],
          content: {
            subject: formattedEmail.subject,
            html: compiledHtml,
          },
          reply: email.replyTo || undefined,
          headers: outboundHeaders,
          tracking: shouldTrack,
          tags: {
            plunk_email_id: emailId,
            ...(email.campaignId ? {plunk_campaign_id: email.campaignId} : {}),
          },
          attachments: email.attachments as {filename: string; content: string; contentType: string}[] | null,
        });

        // Persist the SES correlation first: an SNS notification may arrive immediately.
        // The reservation is still held and any failure before the write remains ambiguous.
        // Mark as sent with SES message ID.
        //
        // Guarded on `sentAt` still being null so the campaign counter below is only
        // incremented by the run that actually stamped it. A job retried after SES
        // accepted the message would otherwise count the same email twice.
        const marked = await prisma.email.updateMany({
          where: {id: emailId, sentAt: null},
          data: {
            status: EmailStatus.SENT,
            sentAt: new Date(),
            messageId: result.messageId,
            // Stamped here, and only here, because this is the one place that knows the
            // address SES was actually given -- `recipientEmail` above, which is the
            // override header when one is set and the contact's address otherwise. The
            // send path is also the only moment the answer can still change: an email
            // that was never handed to SES cannot bounce, so a row that never reaches
            // this update has nothing to exclude. Folded into the existing update rather
            // than written separately, so it costs no extra query per send.
            simulated: isMailboxSimulatorAddress(recipientEmail),
          },
        });

        if (reputationGuardEnabled) {
          await ReputationControlService.markAccepted(emailId);
        }

        // Zero rows means another run already stamped this email -- SES accepted the
        // message, then the job was retried. Everything below sends a second signal
        // for one delivery (a duplicate `email.sent` re-triggers workflows), so stop
        // here rather than replaying it. Finalization still runs: this email is
        // terminal either way, and the campaign must not be left stuck in SENDING.
        if (marked.count === 0) {
          signale.warn(`[EMAIL-PROCESSOR] Email ${emailId} was already marked sent, skipping duplicate side effects`);

          if (email.campaignId) {
            await CampaignService.finalizeIfDone(email.campaignId);
          }

          return;
        }

        if (email.campaignId) {
          await CampaignService.countCampaignSent(email.campaignId);
        }

        // Record usage for billing (pay-per-email)
        // Uses email ID as idempotency key to prevent double-charging on retries
        // Charge 2 emails if attachments are present
        if (email.project.customer) {
          const hasAttachments = email.attachments && Array.isArray(email.attachments) && email.attachments.length > 0;
          const emailCount = hasAttachments ? 2 : 1;
          await MeterService.recordEmailSent(email.project.customer, emailCount, `email_${emailId}`);
        }

        // Track event (this will trigger workflows)
        await EventService.trackEvent(email.projectId, 'email.sent', email.contactId, email.id, {
          subject: formattedEmail.subject,
          from: email.from,
          fromName: email.fromName,
          messageId: result.messageId,
          emailId: email.id,
          templateId: email.templateId,
          campaignId: email.campaignId,
          sourceType: email.sourceType,
          sentAt: new Date().toISOString(),
        });

        if (email.campaignId) {
          await CampaignService.finalizeIfDone(email.campaignId);
        }
      } catch (error) {
        if (error instanceof DelayedError) {
          throw error;
        }

        if (reputationGuardEnabled) {
          try {
            if (providerAttemptStarted) {
              await ReputationControlService.markUnknown(emailId);
            } else {
              await ReputationControlService.releaseDispatch(emailId);
              if (email.campaignId) {
                await ReputationControlService.releaseCampaignRecipients(email.campaignId, 1);
              }
            }
          } catch (reservationError) {
            signale.error(`[EMAIL-PROCESSOR] Could not finalize reputation reservation for ${emailId}:`, reservationError);
          }
        } else if (!providerAttemptStarted && email.campaignId) {
          await ReputationControlService.releaseCampaignRecipients(email.campaignId, 1);
        }

        signale.error(`[EMAIL-PROCESSOR] Failed to send email ${emailId}:`, error);

        // Mark as failed
        await prisma.email.update({
          where: {id: emailId},
          data: {
            status: EmailStatus.FAILED,
            error: error instanceof Error ? error.message : 'Unknown error',
          },
        });

        throw error; // Re-throw to trigger retry
      }
    },
    {
      connection: emailQueue.opts.connection,
      concurrency,
      limiter: {
        max: rateLimit, // Max emails per second (from env, AWS SES quota, or default)
        duration: 1000,
      },
    },
  );

  worker.on('completed', job => {
    signale.info(`[EMAIL-PROCESSOR] Job ${job.id} completed`);
  });

  worker.on('failed', (job, err) => {
    signale.error(`[EMAIL-PROCESSOR] Job ${job?.id} failed:`, err.message);
  });

  worker.on('error', err => {
    signale.error('[EMAIL-PROCESSOR] Worker error:', err);
  });

  return worker;
}
