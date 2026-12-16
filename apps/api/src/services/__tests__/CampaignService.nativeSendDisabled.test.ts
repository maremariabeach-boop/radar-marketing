import {beforeEach, describe, expect, it, vi} from 'vitest';
import {CampaignStatus} from '@plunk/db';
import {ErrorCode} from '../../exceptions/index.js';
import {CampaignService} from '../CampaignService.js';
import {QueueService} from '../QueueService.js';
import {factories, getPrismaClient} from '../../../../../test/helpers';

const {sendRawEmailMock} = vi.hoisted(() => ({sendRawEmailMock: vi.fn()}));
vi.mock('../SESService.js', () => ({sendRawEmail: sendRawEmailMock}));
vi.mock('../../app/constants.js', async () => ({
  ...(await vi.importActual('../../app/constants.js')),
  PLUNK_NATIVE_CAMPAIGN_SEND_ENABLED: false,
}));

describe('native campaign sending disabled', () => {
  const prisma = getPrismaClient();
  let projectId: string;
  const scheduleCampaign = vi.spyOn(QueueService, 'scheduleCampaign');
  const queueCampaignBatch = vi.spyOn(QueueService, 'queueCampaignBatch');

  beforeEach(async () => {
    const {project} = await factories.createUserWithProject();
    projectId = project.id;
    scheduleCampaign.mockClear();
    queueCampaignBatch.mockClear();
  });

  it.each([
    ['immediate send', undefined],
    ['schedule', new Date(Date.now() + 60_000)],
  ])('rejects %s before campaign state or queues change', async (_label, scheduledFor) => {
    const campaign = await factories.createCampaign({projectId, status: CampaignStatus.DRAFT});

    await expect(CampaignService.send(projectId, campaign.id, scheduledFor as Date | undefined)).rejects.toMatchObject({
      code: 409,
      errorCode: ErrorCode.NATIVE_CAMPAIGN_SEND_DISABLED,
    });

    expect(await prisma.campaign.findUniqueOrThrow({where: {id: campaign.id}})).toMatchObject({
      status: CampaignStatus.DRAFT,
      scheduledFor: null,
    });
    expect(scheduleCampaign).not.toHaveBeenCalled();
    expect(queueCampaignBatch).not.toHaveBeenCalled();
  });

  it('does not let the scheduled processor start a campaign', async () => {
    const campaign = await factories.createCampaign({
      projectId,
      status: CampaignStatus.SCHEDULED,
      scheduledFor: new Date(Date.now() + 60_000),
    });

    await expect(CampaignService.startSending(projectId, campaign.id)).rejects.toMatchObject({
      code: 409,
      errorCode: ErrorCode.NATIVE_CAMPAIGN_SEND_DISABLED,
    });

    expect(await prisma.campaign.findUniqueOrThrow({where: {id: campaign.id}})).toMatchObject({
      status: CampaignStatus.SCHEDULED,
      sentAt: null,
    });
    expect(scheduleCampaign).not.toHaveBeenCalled();
    expect(queueCampaignBatch).not.toHaveBeenCalled();
  });

  it('keeps individual test sends available while campaign sending is disabled', async () => {
    await factories.createDomain({projectId, domain: 'example.com', verified: true});
    const campaign = await factories.createCampaign({projectId, from: 'campaign@example.com'});
    sendRawEmailMock.mockReset().mockResolvedValue({messageId: 'preview-test'});

    await CampaignService.sendTest(projectId, campaign.id, 'preview@example.net');

    expect(sendRawEmailMock).toHaveBeenCalledOnce();
    expect((await prisma.campaign.findUniqueOrThrow({where: {id: campaign.id}})).status).toBe(CampaignStatus.DRAFT);
  });
});
