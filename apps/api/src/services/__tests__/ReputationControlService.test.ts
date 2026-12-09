import {randomUUID} from 'node:crypto';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {CampaignStatus, EmailSourceType, EmailStatus, ReputationReservationStatus} from '@plunk/db';

import {redis} from '../../database/redis';
import {factories, getPrismaClient} from '../../../../../test/helpers';
import {ReputationControlService} from '../ReputationControlService';
import {Keys} from '../keys';

describe('ReputationControlService', () => {
  const prisma = getPrismaClient();
  let projectId: string;

  beforeEach(async () => {
    const {project} = await factories.createUserWithProject();
    projectId = project.id;
    await prisma.projectReputationControl.create({
      data: {
        projectId,
        enabled: true,
        dailyLimit: 500,
        batchSize: 100,
        batchIntervalMinutes: 60,
      },
    });
  });

  it('atomically limits campaign previews to five per rolling 24 hours without consuming warm-up capacity', async () => {
    const send = vi.fn(async () => 'ses-preview');
    const results = await Promise.allSettled(
      Array.from({length: 8}, () => ReputationControlService.dispatchTest(projectId, send)),
    );

    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(5);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(3);
    expect(send).toHaveBeenCalledTimes(5);
    expect(await redis.zcard(Keys.Reputation.testSendQuota(projectId))).toBe(5);

    const status = await ReputationControlService.getStatus(projectId);
    expect(status.acceptedLast24Hours).toBe(0);
    expect(status.remainingCapacity).toBe(500);
  });

  it('refuses preview dispatch from a disabled project before reserving a test slot', async () => {
    await prisma.project.update({where: {id: projectId}, data: {disabled: true}});
    const send = vi.fn(async () => 'ses-preview');

    await expect(ReputationControlService.dispatchTest(projectId, send)).rejects.toMatchObject({code: 403});

    expect(send).not.toHaveBeenCalled();
    expect(await redis.exists(Keys.Reputation.testSendQuota(projectId))).toBe(0);
  });

  it('serializes campaign reservations so simultaneous campaigns share one project cap', async () => {
    await prisma.projectReputationControl.update({where: {projectId}, data: {dailyLimit: 5}});
    const campaignA = await factories.createCampaign({projectId});
    const campaignB = await factories.createCampaign({projectId});

    const results = await Promise.allSettled([
      ReputationControlService.reserveCampaign(projectId, campaignA.id, 4),
      ReputationControlService.reserveCampaign(projectId, campaignB.id, 4),
    ]);

    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    const reserved = await prisma.reputationCampaignRun.aggregate({
      where: {projectId, active: true},
      _sum: {remainingRecipients: true},
    });
    expect(reserved._sum.remainingRecipients).toBe(4);
  });

  it('transfers campaign capacity to accepted and unknown email reservations without exceeding the cap', async () => {
    await prisma.projectReputationControl.update({where: {projectId}, data: {dailyLimit: 2}});
    const campaign = await factories.createCampaign({projectId, status: CampaignStatus.SENDING});
    await ReputationControlService.reserveCampaign(projectId, campaign.id, 2);
    const firstContact = await factories.createContact({projectId});
    const secondContact = await factories.createContact({projectId});
    const thirdContact = await factories.createContact({projectId});
    const first = await factories.createEmail(projectId, firstContact.id, {campaignId: campaign.id});
    const second = await factories.createEmail(projectId, secondContact.id, {campaignId: campaign.id});
    const extra = await factories.createEmail(projectId, thirdContact.id, {campaignId: campaign.id});

    expect(await ReputationControlService.reserveDispatch({projectId, emailId: first.id, campaignId: campaign.id})).toMatchObject({
      enabled: true,
      allowed: true,
    });
    await ReputationControlService.markAccepted(first.id);
    expect(await ReputationControlService.reserveDispatch({projectId, emailId: second.id, campaignId: campaign.id})).toMatchObject({
      enabled: true,
      allowed: true,
    });
    await ReputationControlService.markUnknown(second.id);

    expect(await ReputationControlService.reserveDispatch({projectId, emailId: extra.id, campaignId: campaign.id})).toMatchObject({
      enabled: true,
      allowed: false,
      defer: true,
    });
    const status = await ReputationControlService.getStatus(projectId);
    expect(status.acceptedLast24Hours).toBe(1);
    expect(status.unknownOutcomes).toBe(1);
    expect(status.remainingCapacity).toBe(0);

    const reservations = await prisma.reputationReservation.findMany({where: {projectId}});
    expect(reservations.map(row => row.status)).toEqual([
      ReputationReservationStatus.ACCEPTED,
      ReputationReservationStatus.UNKNOWN,
    ]);
  });

  it('enforces an interval between campaign batches', async () => {
    const first = await ReputationControlService.reserveNextBatchAt(projectId);
    const second = await ReputationControlService.reserveNextBatchAt(projectId);

    expect(second.getTime() - first.getTime()).toBe(60 * 60 * 1000);
    const settings = await ReputationControlService.getSettings(projectId);
    expect(settings?.nextBatchAt?.getTime()).toBe(first.getTime() + 2 * 60 * 60 * 1000);
  });

  it('warns on one hard bounce and latches a pause on the second', async () => {
    const contacts = [await factories.createContact({projectId}), await factories.createContact({projectId})];
    const first = await factories.createEmail(projectId, contacts[0]!.id, {sourceType: EmailSourceType.CAMPAIGN});
    const second = await factories.createEmail(projectId, contacts[1]!.id, {sourceType: EmailSourceType.CAMPAIGN});
    const now = new Date();
    await prisma.email.update({where: {id: first.id}, data: {bouncedAt: now, status: EmailStatus.BOUNCED}});
    await prisma.event.create({
      data: {
        projectId,
        contactId: contacts[0]!.id,
        emailId: first.id,
        name: 'email.bounce',
        data: {emailId: first.id, bounceType: 'Permanent'},
      },
    });

    await ReputationControlService.evaluateReputation(projectId);
    expect((await ReputationControlService.getSettings(projectId))?.paused).toBe(false);
    expect((await ReputationControlService.getStatus(projectId)).warning).toContain('Hard bounce recente');

    await prisma.email.update({where: {id: second.id}, data: {bouncedAt: now, status: EmailStatus.BOUNCED}});
    await prisma.event.create({
      data: {
        projectId,
        contactId: contacts[1]!.id,
        emailId: second.id,
        name: 'email.bounce',
        data: {emailId: second.id, bounceType: 'Permanent'},
      },
    });
    await ReputationControlService.evaluateReputation(projectId);

    expect((await ReputationControlService.getSettings(projectId))?.pauseReason).toContain('Dois ou mais hard bounces');
  });

  it('pauses on complaints and does not automatically resume', async () => {
    const contact = await factories.createContact({projectId});
    const email = await factories.createEmail(projectId, contact.id, {sourceType: EmailSourceType.CAMPAIGN});
    await prisma.email.update({where: {id: email.id}, data: {complainedAt: new Date(), status: EmailStatus.COMPLAINED}});

    await ReputationControlService.evaluateReputation(projectId);
    expect((await ReputationControlService.getSettings(projectId))?.paused).toBe(true);
    await ReputationControlService.evaluateReputation(projectId);
    expect((await ReputationControlService.getSettings(projectId))?.paused).toBe(true);

    const nextContact = await factories.createContact({projectId});
    const nextEmail = await factories.createEmail(projectId, nextContact.id, {sourceType: EmailSourceType.CAMPAIGN});
    expect(await ReputationControlService.reserveDispatch({projectId, emailId: nextEmail.id, campaignId: null})).toMatchObject({
      enabled: true,
      allowed: false,
      defer: true,
    });
  });

  it('pauses when accepted mail has no SNS event after the reconciliation grace period', async () => {
    const acceptedContact = await factories.createContact({projectId});
    const acceptedEmail = await factories.createEmail(projectId, acceptedContact.id, {sourceType: EmailSourceType.CAMPAIGN});
    const nextContact = await factories.createContact({projectId});
    const nextEmail = await factories.createEmail(projectId, nextContact.id, {sourceType: EmailSourceType.CAMPAIGN});
    await ReputationControlService.reserveDispatch({projectId, emailId: acceptedEmail.id, campaignId: null});
    await ReputationControlService.markAccepted(acceptedEmail.id, new Date(Date.now() - 16 * 60 * 1000));

    const next = await ReputationControlService.reserveDispatch({projectId, emailId: nextEmail.id, campaignId: null});
    expect(next).toMatchObject({enabled: true, allowed: false, defer: true});
    expect((await ReputationControlService.getSettings(projectId))?.pauseReason).toContain('Eventos SES');
    expect((await ReputationControlService.getStatus(projectId)).missingSesEvents).toBe(1);
  });

  it('retains an orphaned reservation and pauses safely after a worker restart', async () => {
    const interruptedContact = await factories.createContact({projectId});
    const interruptedEmail = await factories.createEmail(projectId, interruptedContact.id, {
      sourceType: EmailSourceType.CAMPAIGN,
    });
    const nextContact = await factories.createContact({projectId});
    const nextEmail = await factories.createEmail(projectId, nextContact.id, {sourceType: EmailSourceType.CAMPAIGN});

    await ReputationControlService.reserveDispatch({projectId, emailId: interruptedEmail.id, campaignId: null});
    await prisma.reputationReservation.update({
      where: {emailId: interruptedEmail.id},
      data: {reservedAt: new Date(Date.now() - 16 * 60 * 1000)},
    });

    const result = await ReputationControlService.reserveDispatch({projectId, emailId: nextEmail.id, campaignId: null});
    expect(result).toMatchObject({enabled: true, allowed: false, defer: true});
    expect(result.reason).toContain('interrupção do worker');
    expect((await prisma.reputationReservation.findUnique({where: {emailId: interruptedEmail.id}}))?.status).toBe(
      ReputationReservationStatus.UNKNOWN,
    );
    expect((await ReputationControlService.getSettings(projectId))?.paused).toBe(true);
    expect((await ReputationControlService.getStatus(projectId)).unknownOutcomes).toBe(1);
  });

  it('reconciles an SNS event that arrives before the worker persists its response', async () => {
    const contact = await factories.createContact({projectId});
    const email = await factories.createEmail(projectId, contact.id, {sourceType: EmailSourceType.CAMPAIGN});

    await ReputationControlService.reserveDispatch({projectId, emailId: email.id, campaignId: null});
    await ReputationControlService.recordSesEvent(email.id);
    await ReputationControlService.markAccepted(email.id);
    const reservation = await prisma.reputationReservation.findUnique({where: {emailId: email.id}});

    expect(reservation?.status).toBe(ReputationReservationStatus.ACCEPTED);
    expect(reservation?.acceptedAt).toBeTruthy();
    expect(reservation?.snsEventAt).toBeTruthy();
    expect((await ReputationControlService.getStatus(projectId)).missingSesEvents).toBe(0);
  });

  it('releases un-dispatched campaign capacity when future recipients are cancelled', async () => {
    const campaign = await factories.createCampaign({projectId, status: CampaignStatus.SENDING});
    await ReputationControlService.reserveCampaign(projectId, campaign.id, 12);

    await ReputationControlService.cancelCampaignRun(campaign.id);
    const status = await ReputationControlService.getStatus(projectId);
    const run = await prisma.reputationCampaignRun.findUnique({where: {campaignId: campaign.id}});
    expect(status.campaignAudienceReserved).toBe(0);
    expect(run).toMatchObject({active: false, remainingRecipients: 0, cancelledRecipients: 12});
  });

  it('shares one 100-recipient batch between a campaign and workflow under concurrent reservations', async () => {
    const contact = await factories.createContact({projectId});
    const now = new Date();
    const batchId = `global-v1:${String(now.getTime()).padStart(16, '0')}:${randomUUID()}`;
    const previous = Array.from({length: 99}, () => ({id: randomUUID()}));
    await prisma.email.createMany({
      data: previous.map(({id}) => ({
        id,
        projectId,
        contactId: contact.id,
        subject: 'Isolated batch test',
        body: '<p>Test</p>',
        from: 'test@example.com',
        sourceType: EmailSourceType.WORKFLOW,
        status: EmailStatus.SENT,
        sentAt: now,
      })),
    });
    await prisma.reputationReservation.createMany({
      data: previous.map(({id}) => ({
        projectId,
        emailId: id,
        batchId,
        status: ReputationReservationStatus.ACCEPTED,
        reservedAt: now,
        acceptedAt: now,
        snsEventAt: now,
      })),
    });
    const campaign = await factories.createCampaign({projectId, status: CampaignStatus.SENDING});
    await ReputationControlService.reserveCampaign(projectId, campaign.id, 1);
    const campaignEmail = await factories.createEmail(projectId, contact.id, {campaignId: campaign.id});
    const workflowEmail = await factories.createEmail(projectId, contact.id, {sourceType: EmailSourceType.WORKFLOW});
    const results = await Promise.all([
      ReputationControlService.reserveDispatch({projectId, emailId: campaignEmail.id, campaignId: campaign.id}),
      ReputationControlService.reserveDispatch({projectId, emailId: workflowEmail.id, campaignId: null}),
    ]);
    expect(results.filter(result => result.allowed)).toHaveLength(1);
    expect(results.filter(result => !result.allowed)).toHaveLength(1);
    expect(results.find(result => !result.allowed)).toMatchObject({
      defer: true,
      retryAt: new Date(now.getTime() + 60 * 60 * 1000),
    });
    expect(await prisma.reputationReservation.count({where: {projectId, batchId}})).toBe(100);
    expect((await ReputationControlService.getSettings(projectId))?.paused).toBe(false);
  });

  it('opens the next global batch exactly after 60 minutes without calendar-day reset', async () => {
    await prisma.projectReputationControl.update({where: {projectId}, data: {batchSize: 2}});
    const contact = await factories.createContact({projectId});
    const emails = await Promise.all(Array.from({length: 3}, () => factories.createEmail(projectId, contact.id)));
    const startedAt = new Date();
    vi.useFakeTimers({toFake: ['Date']});
    vi.setSystemTime(startedAt);
    for (const email of emails.slice(0, 2)) {
      expect(
        (await ReputationControlService.reserveDispatch({projectId, emailId: email.id, campaignId: null})).allowed,
      ).toBe(true);
      await ReputationControlService.recordSesEvent(email.id);
    }
    const firstBatch = (await prisma.reputationReservation.findUnique({where: {emailId: emails[0]!.id}}))!.batchId;
    vi.setSystemTime(new Date(startedAt.getTime() + 60 * 60 * 1000 - 1));
    expect(
      await ReputationControlService.reserveDispatch({projectId, emailId: emails[2]!.id, campaignId: null}),
    ).toMatchObject({
      allowed: false,
      defer: true,
      retryAt: new Date(startedAt.getTime() + 60 * 60 * 1000),
    });
    vi.setSystemTime(new Date(startedAt.getTime() + 60 * 60 * 1000));
    expect(
      (await ReputationControlService.reserveDispatch({projectId, emailId: emails[2]!.id, campaignId: null})).allowed,
    ).toBe(true);
    expect((await prisma.reputationReservation.findUnique({where: {emailId: emails[2]!.id}}))!.batchId).not.toBe(
      firstBatch,
    );
    expect((await ReputationControlService.getStatus(projectId)).remainingCapacity).toBe(497);
  });

  it('releases batch capacity before dispatch but retains a slot with an unknown outcome', async () => {
    await prisma.projectReputationControl.update({where: {projectId}, data: {batchSize: 1}});
    const contact = await factories.createContact({projectId});
    const emails = await Promise.all(Array.from({length: 3}, () => factories.createEmail(projectId, contact.id)));
    expect(
      (await ReputationControlService.reserveDispatch({projectId, emailId: emails[0]!.id, campaignId: null})).allowed,
    ).toBe(true);
    await ReputationControlService.releaseDispatch(emails[0]!.id);
    expect(
      (await ReputationControlService.reserveDispatch({projectId, emailId: emails[1]!.id, campaignId: null})).allowed,
    ).toBe(true);
    await ReputationControlService.markUnknown(emails[1]!.id);
    expect(
      await ReputationControlService.reserveDispatch({projectId, emailId: emails[2]!.id, campaignId: null}),
    ).toMatchObject({allowed: false, defer: true});
    expect((await ReputationControlService.getStatus(projectId)).unknownOutcomes).toBe(1);
  });

  it('counts recent legacy batchId=null attempts and keeps aged UNKNOWN in the daily capacity', async () => {
    await prisma.projectReputationControl.update({where: {projectId}, data: {batchSize: 2}});
    const contact = await factories.createContact({projectId});
    const emails = await Promise.all(Array.from({length: 3}, () => factories.createEmail(projectId, contact.id)));
    const now = new Date();
    await prisma.reputationReservation.createMany({
      data: [
        {
          projectId,
          emailId: emails[0]!.id,
          batchId: null,
          status: ReputationReservationStatus.UNKNOWN,
          reservedAt: now,
        },
        {
          projectId,
          emailId: emails[1]!.id,
          batchId: null,
          status: ReputationReservationStatus.ACCEPTED,
          reservedAt: now,
          acceptedAt: now,
          snsEventAt: now,
        },
      ],
    });
    expect(
      await ReputationControlService.reserveDispatch({projectId, emailId: emails[2]!.id, campaignId: null}),
    ).toMatchObject({allowed: false, defer: true});
    await prisma.reputationReservation.update({
      where: {emailId: emails[0]!.id},
      data: {reservedAt: new Date(now.getTime() - 61 * 60 * 1000)},
    });
    expect(
      (await ReputationControlService.reserveDispatch({projectId, emailId: emails[2]!.id, campaignId: null})).allowed,
    ).toBe(true);
    const status = await ReputationControlService.getStatus(projectId);
    expect(status.unknownOutcomes).toBe(1);
    expect(status.remainingCapacity).toBe(497);
  });

  it('expires a legacy batch slot exactly at 60 minutes while retaining its unknown daily capacity', async () => {
    await prisma.projectReputationControl.update({where: {projectId}, data: {batchSize: 1}});
    const contact = await factories.createContact({projectId});
    const legacyEmail = await factories.createEmail(projectId, contact.id);
    const nextEmail = await factories.createEmail(projectId, contact.id);
    const now = new Date();
    vi.useFakeTimers({toFake: ['Date']});
    vi.setSystemTime(now);
    await prisma.reputationReservation.create({data: {
      projectId, emailId: legacyEmail.id, batchId: null, status: ReputationReservationStatus.UNKNOWN,
      reservedAt: new Date(now.getTime() - 60 * 60 * 1000),
    }});
    expect((await ReputationControlService.reserveDispatch({projectId, emailId: nextEmail.id, campaignId: null})).allowed).toBe(true);
    const reservation = await prisma.reputationReservation.findUnique({where: {emailId: nextEmail.id}});
    expect(reservation?.batchId).toContain(String(now.getTime()).padStart(16, '0'));
    expect((await ReputationControlService.getStatus(projectId)).remainingCapacity).toBe(498);
  });

});
