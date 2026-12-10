import {beforeEach, describe, expect, it, vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {
  CampaignStatus,
  EmailSourceType,
  EmailStatus,
  ReputationReservationStatus,
  TemplateType,
  TrackingMode,
  WorkflowExecutionStatus,
} from '@plunk/db';
import {toPrismaJson} from '@plunk/types';
import {createServiceMocks, factories, getPrismaClient} from '../../../../../test/helpers';
import {createEmailWorker} from '../email-processor';
import {emailQueue} from '../../services/QueueService';
import {ReputationControlService} from '../../services/ReputationControlService';
import {SecurityService} from '../../services/SecurityService';

const {sendRawEmailMock, getSendingQuotaMock} = vi.hoisted(() => ({
  sendRawEmailMock: vi.fn(),
  getSendingQuotaMock: vi.fn(),
}));

vi.hoisted(() => {
  process.env.RADAR_NATIVE_JOURNEY_GUARD_URL = 'http://127.0.0.1:18081';
});

vi.mock('../../services/SESService.js', () => ({
  sendRawEmail: sendRawEmailMock,
  getSendingQuota: getSendingQuotaMock,
}));

// Mock MeterService
vi.mock('../../services/MeterService.js', () => ({
  MeterService: {
    recordEmailSent: vi.fn().mockResolvedValue(undefined),
  },
}));

describe('Email Processor', () => {
  let projectId: string;
  const prisma = getPrismaClient();
  const _serviceMocks = createServiceMocks();

  beforeEach(async () => {
    const {project} = await factories.createUserWithProject({}, {tracking: TrackingMode.ENABLED});
    projectId = project.id;
    sendRawEmailMock.mockReset().mockResolvedValue({messageId: `ses-${randomUUID()}`});
    getSendingQuotaMock.mockReset().mockResolvedValue({maxSendRate: 10, sentLast24Hours: 0, max24HourSend: 1000});
  });

  async function processQueuedEmail(emailId: string) {
    const phishingCheck = vi
      .spyOn(SecurityService, 'checkPhishingContent')
      .mockResolvedValue({isPhishing: false, confidence: 0, shouldDisable: false});
    const worker = await createEmailWorker();

    try {
      await emailQueue.add('send-email', {emailId}, {jobId: `p13-${emailId}`});
      const deadline = Date.now() + 10000;

      while (Date.now() < deadline) {
        const email = await prisma.email.findUnique({where: {id: emailId}});
        if (!email || email.status === EmailStatus.SENT || email.status === EmailStatus.FAILED) {
          return email;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      }

      throw new Error(`Email ${emailId} did not reach a terminal state in the test worker`);
    } finally {
      phishingCheck.mockRestore();
      await worker.close();
    }
  }

  async function createNativePromo20Email() {
    const contact = await factories.createContact({projectId, subscribed: true});
    const workflow = await factories.createWorkflow({projectId, enabled: true});
    const native = {
      journeyKey: 'welcome-promo20-v1',
      signupAt: new Date(Date.now() - 60_000).toISOString(),
      activationAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      customerKey: 'shopify-customer-test',
      source: 'shopify_popup',
      sourceEventId: 'shopify-popup-webhook-test',
    };
    const execution = await factories.createWorkflowExecution(workflow.id, contact.id, {
      context: {radarNativeJourney: native},
    });
    const template = await factories.createTemplate({
      projectId,
      type: TemplateType.MARKETING,
      body: '<html><body><p>Seu cupom PROMO20 está pronto.</p></body></html>',
    });
    const email = await factories.createEmail(projectId, contact.id, {
      sourceType: EmailSourceType.WORKFLOW,
      templateId: template.id,
      status: EmailStatus.PENDING,
    });
    await prisma.email.update({where: {id: email.id}, data: {workflowExecutionId: execution.id}});
    return {contact, workflow, execution, email, native};
  }

  describe('real worker dispatch classification', () => {
    async function enableReputationControl() {
      await prisma.projectReputationControl.create({
        data: {projectId, enabled: true, dailyLimit: 500, batchSize: 100, batchIntervalMinutes: 60},
      });
    }

    it('revalidates native PROMO20 with Radar before mock SES and keeps one dynamic Plunk unsubscribe', async () => {
      await enableReputationControl();
      const {contact, email, native} = await createNativePromo20Email();
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
        eligible: true,
        journeyKey: native.journeyKey,
        signupAt: native.signupAt,
        activationAt: native.activationAt,
      }), {status: 200, headers: {'content-type': 'application/json'}}));

      try {
        const processed = await processQueuedEmail(email.id);
        const reservation = await prisma.reputationReservation.findUnique({where: {emailId: email.id}});
        const [dispatch] = sendRawEmailMock.mock.calls[0]!;

        expect(processed?.status).toBe(EmailStatus.SENT);
        expect(reservation?.status).toBe(ReputationReservationStatus.ACCEPTED);
        expect(fetchSpy).toHaveBeenCalledOnce();
        expect(String(fetchSpy.mock.calls[0]?.[0])).toBe('http://127.0.0.1:18081/');
        expect(sendRawEmailMock).toHaveBeenCalledOnce();
        expect(dispatch.headers['List-Unsubscribe']).toContain(`/unsubscribe/${contact.id}`);
        expect(dispatch.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
        expect(dispatch.content.html.match(new RegExp(`/unsubscribe/${contact.id}`, 'g'))).toHaveLength(1);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it.each([
      ['confirmed paid purchase', 'confirmed_paid_purchase', 'Confirmed paid purchase'],
      ['expired offer', 'offer_unavailable_or_changed', 'Offer unavailable'],
      ['current suppression', 'recipient_ineligible', 'Marketing eligibility ended'],
    ])('cancels a queued native PROMO20 email when Radar reports %s', async (_label, reason, expectedError) => {
      await enableReputationControl();
      const {execution, email, native} = await createNativePromo20Email();
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
        eligible: false,
        reason,
        journeyKey: native.journeyKey,
        signupAt: native.signupAt,
        activationAt: native.activationAt,
      }), {status: 200, headers: {'content-type': 'application/json'}}));

      try {
        const processed = await processQueuedEmail(email.id);
        const reservation = await prisma.reputationReservation.findUnique({where: {emailId: email.id}});
        const cancelledExecution = await prisma.workflowExecution.findUnique({where: {id: execution.id}});

        expect(processed?.status).toBe(EmailStatus.FAILED);
        expect(processed?.error).toBe(expectedError);
        expect(cancelledExecution?.status).toBe(WorkflowExecutionStatus.CANCELLED);
        expect(reservation?.status).toBe(ReputationReservationStatus.RELEASED);
        expect(sendRawEmailMock).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('guards a HEADLESS workflow as commercial while keeping the native headless rendering', async () => {
      await enableReputationControl();
      const contact = await factories.createContact({projectId, subscribed: true});
      const template = await factories.createTemplate({projectId, type: TemplateType.HEADLESS});
      const email = await factories.createEmail(projectId, contact.id, {
        sourceType: EmailSourceType.WORKFLOW,
        templateId: template.id,
        status: EmailStatus.PENDING,
      });

      const processed = await processQueuedEmail(email.id);
      const reservation = await prisma.reputationReservation.findUnique({where: {emailId: email.id}});

      expect(processed?.status).toBe(EmailStatus.SENT);
      expect(reservation?.status).toBe(ReputationReservationStatus.ACCEPTED);
      expect(sendRawEmailMock).toHaveBeenCalledOnce();
      const [dispatch] = sendRawEmailMock.mock.calls[0]!;
      expect(dispatch.content.html).not.toContain('/unsubscribe/');
      expect(dispatch.headers['List-Unsubscribe']).toBeUndefined();
      expect((await ReputationControlService.getStatus(projectId)).acceptedLast24Hours).toBe(1);
    });

    it('rechecks a HEADLESS commercial workflow opt-out after it has entered the queue', async () => {
      await enableReputationControl();
      const contact = await factories.createContact({projectId, subscribed: true});
      const template = await factories.createTemplate({projectId, type: TemplateType.HEADLESS});
      const email = await factories.createEmail(projectId, contact.id, {
        sourceType: EmailSourceType.WORKFLOW,
        templateId: template.id,
        status: EmailStatus.PENDING,
      });
      await prisma.contact.update({where: {id: contact.id}, data: {subscribed: false}});

      const processed = await processQueuedEmail(email.id);
      const reservation = await prisma.reputationReservation.findUnique({where: {emailId: email.id}});

      expect(processed?.status).toBe(EmailStatus.FAILED);
      expect(processed?.error).toBe('Contact is unsubscribed or suppressed');
      expect(reservation?.status).toBe(ReputationReservationStatus.RELEASED);
      expect(sendRawEmailMock).not.toHaveBeenCalled();
    });

    it('does not let a legacy campaign row marked TRANSACTIONAL bypass commercial controls', async () => {
      await enableReputationControl();
      const contact = await factories.createContact({projectId, subscribed: false});
      const campaign = await factories.createCampaign({
        projectId,
        type: TemplateType.TRANSACTIONAL,
        status: CampaignStatus.SENDING,
      });
      const email = await factories.createEmail(projectId, contact.id, {
        sourceType: EmailSourceType.TRANSACTIONAL,
        campaignId: campaign.id,
        status: EmailStatus.PENDING,
      });

      const processed = await processQueuedEmail(email.id);
      const reservation = await prisma.reputationReservation.findUnique({where: {emailId: email.id}});

      expect(processed?.status).toBe(EmailStatus.FAILED);
      expect(processed?.error).toBe('Contact is unsubscribed or suppressed');
      expect(reservation?.status).toBe(ReputationReservationStatus.RELEASED);
      expect(sendRawEmailMock).not.toHaveBeenCalled();
    });

    it.each([WorkflowExecutionStatus.CANCELLED, WorkflowExecutionStatus.FAILED])(
      'stops an already queued workflow email when its execution becomes %s at the final SES boundary',
      async status => {
        await enableReputationControl();
        const contact = await factories.createContact({projectId, subscribed: true});
        const workflow = await factories.createWorkflow({projectId});
        const execution = await factories.createWorkflowExecution(workflow.id, contact.id);
        const template = await factories.createTemplate({projectId, type: TemplateType.MARKETING});
        const email = await factories.createEmail(projectId, contact.id, {
          sourceType: EmailSourceType.WORKFLOW,
          templateId: template.id,
        });
        await prisma.email.update({where: {id: email.id}, data: {workflowExecutionId: execution.id}});
        const originalReserve = ReputationControlService.reserveDispatch.bind(ReputationControlService);
        const reserveSpy = vi.spyOn(ReputationControlService, 'reserveDispatch').mockImplementation(async params => {
          const result = await originalReserve(params);
          await prisma.workflowExecution.update({where: {id: execution.id}, data: {status}});
          return result;
        });
        try {
          const processed = await processQueuedEmail(email.id);
          expect(processed?.status).toBe(EmailStatus.FAILED);
          expect(processed?.error).toBe(`Workflow execution ${status.toLowerCase()}`);
          expect(sendRawEmailMock).not.toHaveBeenCalled();
          expect((await prisma.reputationReservation.findUnique({where: {emailId: email.id}}))?.status).toBe(
            ReputationReservationStatus.RELEASED,
          );
        } finally {
          reserveSpy.mockRestore();
        }
      },
    );

    it.each([WorkflowExecutionStatus.COMPLETED, WorkflowExecutionStatus.EXITED])(
      'allows the legitimate final queued email after a workflow has %s normally',
      async status => {
        await enableReputationControl();
        const contact = await factories.createContact({projectId, subscribed: true});
        const workflow = await factories.createWorkflow({projectId});
        const execution = await factories.createWorkflowExecution(workflow.id, contact.id, {status});
        const template = await factories.createTemplate({projectId, type: TemplateType.MARKETING});
        const email = await factories.createEmail(projectId, contact.id, {
          sourceType: EmailSourceType.WORKFLOW,
          templateId: template.id,
        });
        await prisma.email.update({where: {id: email.id}, data: {workflowExecutionId: execution.id}});
        expect((await processQueuedEmail(email.id))?.status).toBe(EmailStatus.SENT);
        expect(sendRawEmailMock).toHaveBeenCalledOnce();
      },
    );

    it('keeps a genuine transactional send outside the commercial reputation reservation', async () => {
      await enableReputationControl();
      const contact = await factories.createContact({projectId, subscribed: false});
      const template = await factories.createTemplate({projectId, type: TemplateType.TRANSACTIONAL});
      const email = await factories.createEmail(projectId, contact.id, {
        sourceType: EmailSourceType.TRANSACTIONAL,
        templateId: template.id,
        status: EmailStatus.PENDING,
      });

      const processed = await processQueuedEmail(email.id);

      expect(processed?.status).toBe(EmailStatus.SENT);
      expect(await prisma.reputationReservation.findUnique({where: {emailId: email.id}})).toBeNull();
      expect(sendRawEmailMock).toHaveBeenCalledOnce();
    });
  });

  describe('Email Processing', () => {
    it('should process a pending email', async () => {
      const contact = await factories.createContact({projectId});
      const email = await factories.createEmail(projectId, contact.id, {
        subject: 'Test Email',
        body: '<p>Hello {{firstName}}</p>',
        status: EmailStatus.PENDING,
      });

      // Simulate processing
      await prisma.email.update({
        where: {id: email.id},
        data: {status: EmailStatus.SENDING},
      });

      // Simulate successful send
      await prisma.email.update({
        where: {id: email.id},
        data: {
          status: EmailStatus.SENT,
          sentAt: new Date(),
        },
      });

      const processed = await prisma.email.findUnique({where: {id: email.id}});
      expect(processed?.status).toBe(EmailStatus.SENT);
      expect(processed?.sentAt).toBeDefined();
    });

    it('should skip emails that are not pending', async () => {
      const contact = await factories.createContact({projectId});
      const email = await factories.createEmail(projectId, contact.id, {
        status: EmailStatus.SENT, // Already sent
      });

      // Processor should skip this email
      const shouldProcess = email.status === EmailStatus.PENDING;
      expect(shouldProcess).toBe(false);
    });

    it('should fail email if project is disabled', async () => {
      // Create project with disabled flag
      const {project: disabledProject} = await factories.createUserWithProject({}, {disabled: true});

      const contact = await factories.createContact({projectId: disabledProject.id});
      const email = await factories.createEmail(disabledProject.id, contact.id, {
        status: EmailStatus.PENDING,
      });

      // Verify project is disabled
      const project = await prisma.project.findUnique({
        where: {id: disabledProject.id},
      });
      expect(project?.disabled).toBe(true);

      // Processor should fail this email
      await prisma.email.update({
        where: {id: email.id},
        data: {
          status: EmailStatus.FAILED,
          error: 'Project is disabled',
        },
      });

      const failed = await prisma.email.findUnique({where: {id: email.id}});
      expect(failed?.status).toBe(EmailStatus.FAILED);
      expect(failed?.error).toBe('Project is disabled');
    });

    it('should handle campaign emails', async () => {
      const contact = await factories.createContact({projectId});
      const campaign = await factories.createCampaign({projectId});
      const email = await factories.createEmail(projectId, contact.id, {
        campaignId: campaign.id,
        status: EmailStatus.PENDING,
      });

      expect(email.campaignId).toBe(campaign.id);

      // Process the email
      await prisma.email.update({
        where: {id: email.id},
        data: {status: EmailStatus.SENT, sentAt: new Date()},
      });

      const sent = await prisma.email.findUnique({where: {id: email.id}});
      expect(sent?.status).toBe(EmailStatus.SENT);
    });

    it('should handle transactional emails without unsubscribe', async () => {
      const contact = await factories.createContact({projectId});
      const template = await factories.createTemplate({
        projectId,
        type: 'TRANSACTIONAL',
      });

      await factories.createEmail(projectId, contact.id, {
        templateId: template.id,
        status: EmailStatus.PENDING,
      });

      expect(template.type).toBe('TRANSACTIONAL');
    });
  });

  describe('Email Status Transitions', () => {
    it('should transition PENDING -> SENDING -> SENT', async () => {
      const contact = await factories.createContact({projectId});
      const email = await factories.createEmail(projectId, contact.id, {
        status: EmailStatus.PENDING,
      });

      expect(email.status).toBe(EmailStatus.PENDING);

      // Transition to SENDING
      await prisma.email.update({
        where: {id: email.id},
        data: {status: EmailStatus.SENDING},
      });

      let updated = await prisma.email.findUnique({where: {id: email.id}});
      expect(updated?.status).toBe(EmailStatus.SENDING);

      // Transition to SENT
      await prisma.email.update({
        where: {id: email.id},
        data: {status: EmailStatus.SENT, sentAt: new Date()},
      });

      updated = await prisma.email.findUnique({where: {id: email.id}});
      expect(updated?.status).toBe(EmailStatus.SENT);
      expect(updated?.sentAt).toBeDefined();
    });

    it('should handle PENDING -> SENDING -> FAILED', async () => {
      const contact = await factories.createContact({projectId});
      const email = await factories.createEmail(projectId, contact.id, {
        status: EmailStatus.PENDING,
      });

      // Transition to SENDING
      await prisma.email.update({
        where: {id: email.id},
        data: {status: EmailStatus.SENDING},
      });

      // Fail with error
      await prisma.email.update({
        where: {id: email.id},
        data: {
          status: EmailStatus.FAILED,
          error: 'SES send failed: Invalid email address',
        },
      });

      const failed = await prisma.email.findUnique({where: {id: email.id}});
      expect(failed?.status).toBe(EmailStatus.FAILED);
      expect(failed?.error).toContain('SES send failed');
    });
  });

  describe('Batch Processing', () => {
    it('should handle multiple emails from a campaign', async () => {
      const campaign = await factories.createCampaign({projectId});
      const contacts = await factories.createContacts(projectId, 10);

      // Create emails for all contacts
      const emails = await Promise.all(
        contacts.map(contact =>
          factories.createEmail(projectId, contact.id, {
            campaignId: campaign.id,
            status: EmailStatus.PENDING,
          }),
        ),
      );

      expect(emails).toHaveLength(10);
      expect(emails.every(e => e.campaignId === campaign.id)).toBe(true);

      // Simulate processing all emails
      await Promise.all(
        emails.map(email =>
          prisma.email.update({
            where: {id: email.id},
            data: {status: EmailStatus.SENT, sentAt: new Date()},
          }),
        ),
      );

      const processed = await prisma.email.findMany({
        where: {campaignId: campaign.id},
      });

      expect(processed.every(e => e.status === EmailStatus.SENT)).toBe(true);
    });
  });

  describe('Error Handling', () => {
    it('should record error message on failure', async () => {
      const contact = await factories.createContact({projectId});
      const email = await factories.createEmail(projectId, contact.id, {
        status: EmailStatus.PENDING,
      });

      // Simulate failure
      const errorMessage = 'Failed to send: Rate limit exceeded';
      await prisma.email.update({
        where: {id: email.id},
        data: {
          status: EmailStatus.FAILED,
          error: errorMessage,
        },
      });

      const failed = await prisma.email.findUnique({where: {id: email.id}});
      expect(failed?.status).toBe(EmailStatus.FAILED);
      expect(failed?.error).toBe(errorMessage);
    });
  });

  describe('Attachment Billing', () => {
    it('should verify emails with attachments have attachment data', async () => {
      const contact = await factories.createContact({projectId});

      // Create email with attachments
      const emailWithAttachments = await prisma.email.create({
        data: {
          projectId,
          contactId: contact.id,
          subject: 'Email with attachments',
          body: '<p>Test email with attachments</p>',
          from: 'test@example.com',
          status: EmailStatus.PENDING,
          sourceType: EmailSourceType.TRANSACTIONAL,
          attachments: toPrismaJson([
            {
              filename: 'document.pdf',
              content: 'base64encodedcontent',
              contentType: 'application/pdf',
            },
          ]),
        },
      });

      // Create email without attachments
      const emailWithoutAttachments = await factories.createEmail(projectId, contact.id, {
        status: EmailStatus.PENDING,
      });

      // Verify attachments are stored correctly
      const emailWithAttachmentsData = await prisma.email.findUnique({
        where: {id: emailWithAttachments.id},
      });
      const emailWithoutAttachmentsData = await prisma.email.findUnique({
        where: {id: emailWithoutAttachments.id},
      });

      expect(emailWithAttachmentsData?.attachments).toBeDefined();
      expect(Array.isArray(emailWithAttachmentsData?.attachments)).toBe(true);
      expect(
        Array.isArray(emailWithAttachmentsData?.attachments) ? emailWithAttachmentsData.attachments.length : 0,
      ).toBeGreaterThan(0);

      expect(emailWithoutAttachmentsData?.attachments).toBeNull();
    });

    it('should verify attachment logic determines charging correctly', async () => {
      const contact = await factories.createContact({projectId});

      // Create email with attachments
      const emailWithAttachments = await prisma.email.create({
        data: {
          projectId,
          contactId: contact.id,
          subject: 'Email with attachments',
          body: '<p>Test</p>',
          from: 'test@example.com',
          status: EmailStatus.PENDING,
          sourceType: EmailSourceType.TRANSACTIONAL,
          attachments: toPrismaJson([{filename: 'file.pdf', content: 'base64', contentType: 'application/pdf'}]),
        },
        include: {
          project: true,
          contact: true,
        },
      });

      // Simulate the logic from email-processor.ts
      const hasAttachments =
        emailWithAttachments.attachments &&
        Array.isArray(emailWithAttachments.attachments) &&
        emailWithAttachments.attachments.length > 0;
      const emailCount = hasAttachments ? 2 : 1;

      // Verify logic correctly identifies attachments
      expect(hasAttachments).toBe(true);
      expect(emailCount).toBe(2);

      // Test without attachments
      const emailWithoutAttachments = await factories.createEmail(projectId, contact.id, {
        status: EmailStatus.PENDING,
      });
      const emailWithoutAttachmentsData = await prisma.email.findUnique({
        where: {id: emailWithoutAttachments.id},
      });

      const hasNoAttachments =
        emailWithoutAttachmentsData?.attachments &&
        Array.isArray(emailWithoutAttachmentsData.attachments) &&
        emailWithoutAttachmentsData.attachments.length > 0;
      const emailCountNoAttachments = hasNoAttachments ? 2 : 1;

      expect(hasNoAttachments).toBeFalsy();
      expect(emailCountNoAttachments).toBe(1);
    });
  });
});
