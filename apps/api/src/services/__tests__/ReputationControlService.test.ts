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
});
