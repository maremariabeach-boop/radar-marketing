import {
  CampaignStatus,
  EmailStatus,
  ReputationReservationStatus,
  TemplateType,
  type Prisma,
} from '@plunk/db';
import {randomUUID} from 'node:crypto';

import {prisma} from '../database/prisma.js';
import {redis} from '../database/redis.js';
import {HttpException} from '../exceptions/index.js';
import {Keys} from './keys.js';
import {evaluateBouncePolicy, MARE_MARIA_PROJECT_ID} from './ReputationPolicy.js';

const WINDOW_24_HOURS_MS = 24 * 60 * 60 * 1000;
const WINDOW_7_DAYS_MS = 7 * WINDOW_24_HOURS_MS;
const SES_EVENT_GRACE_MS = 15 * 60 * 1000;
const TEST_SEND_WINDOW_MS = WINDOW_24_HOURS_MS;
const TEST_SEND_LIMIT = 5;
const COMMERCIAL_BATCH_PREFIX = 'global-v1:';

const RESERVE_TEST_SEND_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
if redis.call('ZCARD', key) >= limit then
  return 0
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window + 1000)
return 1
`;

export const DEFAULT_REPUTATION_SETTINGS = {
  dailyLimit: 500,
  batchSize: 100,
  batchIntervalMinutes: 60,
  automaticIncrease: false,
} as const;

type Transaction = Prisma.TransactionClient;

type Usage = {
  accepted: number;
  reserved: number;
  unknown: number;
  campaignReserved: number;
};

export interface ReputationControlStatus {
  configured: boolean;
  enabled: boolean;
  paused: boolean;
  pauseReason: string | null;
  pausedAt: Date | null;
  dailyLimit: number;
  remainingCapacity: number;
  batchSize: number;
  batchIntervalMinutes: number;
  automaticIncrease: boolean;
  acceptedLast24Hours: number;
  observedAccepted24Hours: number;
  hardBouncesReserved24Hours: number;
  latestSesAcceptedAt: Date | null;
  latestDeliveredAt: Date | null;
  latestSnsProcessedAt: Date | null;
  reservedInProgress: number;
  unknownOutcomes: number;
  campaignAudienceReserved: number;
  hardBounces24Hours: number;
  hardBounces7Days: number;
  complaints24Hours: number;
  complaints7Days: number;
  bounceRate24Hours: number;
  missingSesEvents: number;
  pendingEmails: number;
  failedBeforeDispatch: number;
  nextBatchAt: Date | null;
  deliveredLast24Hours: number;
  opensLast24Hours: number;
  clicksLast24Hours: number;
  softBounces24Hours: number;
  unsubscribes24Hours: number;
  selectedRecipients24Hours: number;
  cancelledBeforeDispatch24Hours: number;
  dailyHistory: Array<{date: Date; accepted: number}>;
  warning: string | null;
}

/**
 * Persistent, project-wide controls at the final send boundary. PostgreSQL row
 * locks serialize reservations across workers, campaigns, workflows and API sends.
 */
export class ReputationControlService {
  /**
   * Dispatch an explicitly tagged preview under a small rolling test quota.
   * Test mail stays outside the commercial warm-up count, but remains visible to
   * the SES configuration set and is never allowed from a disabled project.
   * The Redis script atomically reserves a slot across API instances. A slot is
   * retained after an ambiguous provider error because SES may have accepted it.
   */
  public static async dispatchTest<T>(projectId: string, dispatch: (project: {name: string}) => Promise<T>): Promise<T> {
    const project = await prisma.project.findUnique({
      where: {id: projectId},
      select: {name: true, disabled: true},
    });

    if (!project) {
      throw new HttpException(404, 'Project not found');
    }

    if (project.disabled) {
      throw new HttpException(403, 'Project is disabled');
    }

    const now = Date.now();
    const reserved = await redis.eval(
      RESERVE_TEST_SEND_LUA,
      1,
      Keys.Reputation.testSendQuota(projectId),
      now,
      TEST_SEND_WINDOW_MS,
      TEST_SEND_LIMIT,
      `${now}:${randomUUID()}`,
    );

    if (Number(reserved) !== 1) {
      throw new HttpException(429, 'Campaign test send limit reached (5 per rolling 24 hours)');
    }

    return dispatch(project);
  }

  private static async lockProject(tx: Transaction, projectId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{id: string}>>`
      SELECT "id"
      FROM "project_reputation_controls"
      WHERE "projectId" = ${projectId}
      FOR UPDATE
    `;

    return rows.length > 0;
  }

  private static async readUsage(tx: Transaction, projectId: string, now: Date): Promise<Usage> {
    const cutoff = new Date(now.getTime() - WINDOW_24_HOURS_MS);
    const [accepted, reserved, unknown, campaign] = await Promise.all([
      tx.reputationReservation.count({
        where: {
          projectId,
          status: ReputationReservationStatus.ACCEPTED,
          acceptedAt: {gte: cutoff},
        },
      }),
      tx.reputationReservation.count({
        where: {projectId, status: ReputationReservationStatus.RESERVED},
      }),
      tx.reputationReservation.count({
        where: {
          projectId,
          status: ReputationReservationStatus.UNKNOWN,
          reservedAt: {gte: cutoff},
        },
      }),
      tx.reputationCampaignRun.aggregate({
        where: {projectId, active: true, remainingRecipients: {gt: 0}},
        _sum: {remainingRecipients: true},
      }),
    ]);

    return {
      accepted,
      reserved,
      unknown,
      campaignReserved: campaign._sum.remainingRecipients || 0,
    };
  }

  private static usageTotal(usage: Usage): number {
    return usage.accepted + usage.reserved + usage.unknown + usage.campaignReserved;
  }

  public static async getSettings(projectId: string) {
    return prisma.projectReputationControl.findUnique({where: {projectId}});
  }

  /** Create/adjust settings; enabled is one-way so the panel cannot bypass the guard. */
  public static async configure(projectId: string, params: {dailyLimit?: number; paused?: boolean}) {
    if (
      params.dailyLimit !== undefined &&
      (!Number.isInteger(params.dailyLimit) || params.dailyLimit < 1 || params.dailyLimit > 2_147_483_647)
    ) {
      throw new HttpException(400, 'O limite diário deve caber em um inteiro positivo do banco de dados.');
    }

    return prisma.$transaction(async tx => {
      const existing = await tx.projectReputationControl.findUnique({where: {projectId}});
      const data = {
        ...(params.dailyLimit === undefined ? {} : {dailyLimit: params.dailyLimit}),
        ...(params.paused === undefined
          ? {}
          : {
              paused: params.paused,
              pausedAt: params.paused ? new Date() : null,
              pauseReason: params.paused ? 'Pausado pela equipe.' : null,
            }),
      };

      if (!existing) {
        return tx.projectReputationControl.create({
          data: {
            projectId,
            ...DEFAULT_REPUTATION_SETTINGS,
            ...data,
            enabled: true,
          },
        });
      }

      return tx.projectReputationControl.update({where: {projectId}, data});
    });
  }

  public static async getStatus(projectId: string): Promise<ReputationControlStatus> {
    const now = new Date();
    const cutoff24h = new Date(now.getTime() - WINDOW_24_HOURS_MS);
    const cutoff7d = new Date(now.getTime() - WINDOW_7_DAYS_MS);
    const control = await prisma.projectReputationControl.findUnique({where: {projectId}});
    const [acceptedLast24Hours, reservedInProgress, unknownOutcomes, campaign, hardBounces24Rows, hardBounces7Rows,
      hardBouncesForRateRows, complaints24Hours, complaints7Days, pendingEmails, failedBeforeDispatch, missingSesEvents,
      dailyHistory, observedAccepted, latestAccepted, latestDelivery, latestSns] =
      await Promise.all([
        prisma.reputationReservation.count({
          where: {projectId, status: ReputationReservationStatus.ACCEPTED, acceptedAt: {gte: cutoff24h}},
        }),
        prisma.reputationReservation.count({where: {projectId, status: ReputationReservationStatus.RESERVED}}),
        prisma.reputationReservation.count({
          where: {projectId, status: ReputationReservationStatus.UNKNOWN, reservedAt: {gte: cutoff24h}},
        }),
        prisma.reputationCampaignRun.aggregate({
          where: {projectId, active: true, remainingRecipients: {gt: 0}},
          _sum: {remainingRecipients: true},
        }),
        prisma.$queryRaw<Array<{count: bigint}>>`
          SELECT COUNT(DISTINCT e."id")::bigint AS count
          FROM "emails" e
          WHERE e."projectId" = ${projectId}
            AND e."simulated" = false
            AND e."bouncedAt" >= ${cutoff24h}
            AND EXISTS (
              SELECT 1 FROM "events" ev
              WHERE ev."projectId" = e."projectId"
                AND ev."name" = 'email.bounce'
                AND ev."emailId" = e."id"
                AND ev."data"->>'bounceType' = 'Permanent'
            )
        `,
        prisma.$queryRaw<Array<{count: bigint}>>`
          SELECT COUNT(DISTINCT e."id")::bigint AS count
          FROM "emails" e
          WHERE e."projectId" = ${projectId}
            AND e."simulated" = false
            AND e."bouncedAt" >= ${cutoff7d}
            AND EXISTS (
              SELECT 1 FROM "events" ev
              WHERE ev."projectId" = e."projectId"
                AND ev."name" = 'email.bounce'
                AND ev."emailId" = e."id"
                AND ev."data"->>'bounceType' = 'Permanent'
            )
        `,
        prisma.$queryRaw<Array<{count: bigint}>>`
          SELECT COUNT(DISTINCT e."id")::bigint AS count
          FROM "emails" e
          INNER JOIN "reputation_reservations" r ON r."emailId" = e."id"
          WHERE e."projectId" = ${projectId}
            AND e."simulated" = false
            AND e."bouncedAt" >= ${cutoff24h}
            AND r."status" = 'ACCEPTED'
            AND r."acceptedAt" >= ${cutoff24h}
            AND EXISTS (
              SELECT 1 FROM "events" ev
              WHERE ev."projectId" = e."projectId"
                AND ev."name" = 'email.bounce'
                AND ev."emailId" = e."id"
                AND ev."data"->>'bounceType' = 'Permanent'
            )
        `,
        prisma.email.count({where: {projectId, simulated: false, complainedAt: {gte: cutoff24h}}}),
        prisma.email.count({where: {projectId, simulated: false, complainedAt: {gte: cutoff7d}}}),
        prisma.email.count({where: {projectId, status: EmailStatus.PENDING, createdAt: {gte: cutoff24h}}}),
        prisma.email.count({
          where: {
            projectId,
            status: EmailStatus.FAILED,
            sentAt: null,
            createdAt: {gte: cutoff24h},
            reputationReservation: {is: null},
          },
        }),
        control?.enabled
          ? prisma.reputationReservation.count({
              where: {
                projectId,
                status: ReputationReservationStatus.ACCEPTED,
                acceptedAt: {lte: new Date(now.getTime() - SES_EVENT_GRACE_MS)},
                snsEventAt: null,
              },
            })
          : Promise.resolve(0),
        control?.enabled
          ? prisma.$queryRaw<Array<{date: Date; accepted: bigint}>>`
              SELECT date_trunc('day', "acceptedAt") AS date, COUNT(*)::bigint AS accepted
              FROM "reputation_reservations"
              WHERE "projectId" = ${projectId}
                AND "status" = 'ACCEPTED'
                AND "acceptedAt" >= ${cutoff7d}
              GROUP BY date_trunc('day', "acceptedAt")
              ORDER BY date_trunc('day', "acceptedAt")
            `
          : Promise.resolve([]),
        prisma.email.count({where: {projectId, sentAt: {gte: cutoff24h}, simulated: false}}),
        prisma.email.findFirst({where: {projectId, messageId: {not: null}, sentAt: {not: null}}, orderBy: {sentAt: 'desc'}, select: {sentAt: true}}),
        prisma.email.findFirst({where: {projectId, deliveredAt: {not: null}}, orderBy: {deliveredAt: 'desc'}, select: {deliveredAt: true}}),
        prisma.reputationReservation.findFirst({where: {projectId, snsEventAt: {not: null}}, orderBy: {snsEventAt: 'desc'}, select: {snsEventAt: true}}),
      ]);

    const hardBounces24Hours = Number(hardBounces24Rows[0]?.count ?? 0);
    const hardBounces7Days = Number(hardBounces7Rows[0]?.count ?? 0);
    const hardBouncesForRate = Number(hardBouncesForRateRows[0]?.count ?? 0);

    const [selected, cancelledRuns, releasedReservations, deliveredLast24Hours, opensLast24Hours, clicksLast24Hours,
      softBounceRows, unsubscribeRows] = await Promise.all([
      prisma.reputationCampaignRun.aggregate({
        where: {projectId, createdAt: {gte: cutoff24h}},
        _sum: {totalRecipients: true},
      }),
      prisma.reputationCampaignRun.aggregate({
        where: {projectId, createdAt: {gte: cutoff24h}},
        _sum: {cancelledRecipients: true},
      }),
      prisma.reputationReservation.count({
        where: {projectId, status: ReputationReservationStatus.RELEASED, reservedAt: {gte: cutoff24h}},
      }),
      prisma.email.count({where: {projectId, deliveredAt: {gte: cutoff24h}}}),
      prisma.email.count({where: {projectId, openedAt: {gte: cutoff24h}}}),
      prisma.email.count({where: {projectId, clickedAt: {gte: cutoff24h}}}),
      prisma.$queryRaw<Array<{count: bigint}>>`
        SELECT COUNT(DISTINCT "emailId")::bigint AS count
        FROM "events"
        WHERE "projectId" = ${projectId}
          AND "name" = 'email.bounce'
          AND "createdAt" >= ${cutoff24h}
          AND "data"->>'transientBounce' = 'true'
      `,
      prisma.event.count({where: {projectId, name: 'contact.unsubscribed', createdAt: {gte: cutoff24h}}}),
    ]);

    const settings = {
      configured: Boolean(control),
      enabled: control?.enabled ?? false,
      paused: control?.paused ?? false,
      pauseReason: control?.pauseReason ?? null,
      pausedAt: control?.pausedAt ?? null,
      dailyLimit: control?.dailyLimit ?? DEFAULT_REPUTATION_SETTINGS.dailyLimit,
      batchSize: control?.batchSize ?? DEFAULT_REPUTATION_SETTINGS.batchSize,
      batchIntervalMinutes: control?.batchIntervalMinutes ?? DEFAULT_REPUTATION_SETTINGS.batchIntervalMinutes,
      automaticIncrease: control?.automaticIncrease ?? DEFAULT_REPUTATION_SETTINGS.automaticIncrease,
      nextBatchAt: control?.nextBatchAt ?? null,
    };
    const campaignAudienceReserved = campaign._sum.remainingRecipients || 0;
    const totalUsage = acceptedLast24Hours + reservedInProgress + unknownOutcomes + campaignAudienceReserved;
    const bounceRate24Hours = observedAccepted > 0 ? (hardBounces24Hours / observedAccepted) * 100 : 0;

    let warning: string | null = null;
    if (missingSesEvents > 0) {
      warning = 'Há envios aceitos sem evento SES recebido após 15 minutos.';
    } else if (complaints24Hours > 0) {
      warning = 'Uma reclamação recente exige revisão antes de novos lotes.';
    } else if (projectId === MARE_MARIA_PROJECT_ID && evaluateBouncePolicy(hardBounces24Hours, observedAccepted).pause) {
      warning = 'Taxa de hard bounce de pelo menos 2% exige revisão.';
    } else if (projectId !== MARE_MARIA_PROJECT_ID && hardBounces24Hours >= 2) {
      warning = 'Dois ou mais hard bounces em 24 horas exigem revisão.';
    } else if (hardBounces24Hours > 0) {
      warning = 'Hard bounce recente: reavalie os contatos antes do próximo lote.';
    } else if (acceptedLast24Hours > 0 && bounceRate24Hours > 0.2) {
      warning = 'A taxa de hard bounce ultrapassou 0,2% nas últimas 24 horas.';
    }

    return {
      ...settings,
      remainingCapacity: Math.max(0, settings.dailyLimit - totalUsage),
      acceptedLast24Hours,
      observedAccepted24Hours: observedAccepted,
      hardBouncesReserved24Hours: hardBouncesForRate,
      latestSesAcceptedAt: latestAccepted?.sentAt ?? null,
      latestDeliveredAt: latestDelivery?.deliveredAt ?? null,
      latestSnsProcessedAt: latestSns?.snsEventAt ?? null,
      selectedRecipients24Hours: selected._sum.totalRecipients || 0,
      cancelledBeforeDispatch24Hours: (cancelledRuns._sum.cancelledRecipients || 0) + releasedReservations,
      deliveredLast24Hours,
      opensLast24Hours,
      clicksLast24Hours,
      softBounces24Hours: Number(softBounceRows[0]?.count || 0),
      unsubscribes24Hours: unsubscribeRows,
      reservedInProgress,
      unknownOutcomes,
      campaignAudienceReserved,
      hardBounces24Hours,
      hardBounces7Days,
      complaints24Hours,
      complaints7Days,
      bounceRate24Hours,
      missingSesEvents,
      pendingEmails,
      failedBeforeDispatch,
      dailyHistory: dailyHistory.map(item => ({date: item.date, accepted: Number(item.accepted)})),
      warning,
    };
  }

  /** Reserve a full, deliberately selected campaign audience before it enters the queue. */
  public static async reserveCampaign(projectId: string, campaignId: string, recipientCount: number): Promise<boolean> {
    return prisma.$transaction(async tx => {
      if (!(await this.lockProject(tx, projectId))) return false;

      const control = await tx.projectReputationControl.findUnique({where: {projectId}});
      if (!control?.enabled) return false;
      const project = await tx.project.findUnique({where: {id: projectId}, select: {disabled: true}});
      if (!project || project.disabled) {
        throw new HttpException(423, 'O projeto está desativado e não pode iniciar uma campanha comercial.');
      }

      const previous = await tx.reputationCampaignRun.findUnique({where: {campaignId}});
      const campaign = await tx.campaign.findUnique({where: {id: campaignId}, select: {status: true}});
      if (previous?.active) return true;
      if (previous && campaign?.status !== CampaignStatus.DRAFT && campaign?.status !== CampaignStatus.SCHEDULED) return true;
      if (control.paused) {
        throw new HttpException(423, control.pauseReason || 'O envio comercial está pausado no Controle de Reputação.');
      }
      if (recipientCount > control.dailyLimit) {
        throw new HttpException(
          429,
          `A audiência tem ${recipientCount} contatos, acima do limite diário de ${control.dailyLimit}. Selecione um público menor.`,
        );
      }

      const usage = await this.readUsage(tx, projectId, new Date());
      const available = Math.max(0, control.dailyLimit - this.usageTotal(usage));
      if (recipientCount > available) {
        throw new HttpException(
          429,
          `Há capacidade para ${available} destinatários neste período de 24 horas; a campanha selecionou ${recipientCount}.`,
        );
      }

      if (previous) {
        await tx.reputationCampaignRun.update({
          where: {campaignId},
          data: {
            totalRecipients: recipientCount,
            remainingRecipients: recipientCount,
            active: recipientCount > 0,
            createdAt: new Date(),
          },
        });
      } else {
        await tx.reputationCampaignRun.create({
          data: {
            campaignId,
            projectId,
            totalRecipients: recipientCount,
            remainingRecipients: recipientCount,
            active: recipientCount > 0,
          },
        });
      }
      return true;
    });
  }

  /**
   * Atomically transfer one campaign slot into an email reservation, or reserve
   * one API/workflow send against the project's shared rolling 24-hour capacity.
   */
  public static async reserveDispatch(params: {
    projectId: string;
    emailId: string;
    campaignId: string | null;
  }): Promise<{enabled: boolean; allowed: boolean; defer?: boolean; reason?: string; retryAt?: Date}> {
    return prisma.$transaction(async tx => {
      if (!(await this.lockProject(tx, params.projectId))) {
        return {enabled: false, allowed: true};
      }

      const control = await tx.projectReputationControl.findUnique({where: {projectId: params.projectId}});
      if (!control?.enabled) return {enabled: false, allowed: true};

      const now = new Date();
      const staleCutoff = new Date(now.getTime() - SES_EVENT_GRACE_MS);
      const orphaned = await tx.reputationReservation.updateMany({
        where: {
          projectId: params.projectId,
          status: ReputationReservationStatus.RESERVED,
          reservedAt: {lte: staleCutoff},
        },
        data: {status: ReputationReservationStatus.UNKNOWN},
      });
      if (orphaned.count > 0) {
        const reason = 'Há despachos sem resultado após reinício ou interrupção do worker; capacidade retida por segurança.';
        await tx.projectReputationControl.update({
          where: {projectId: params.projectId},
          data: {paused: true, pausedAt: now, pauseReason: reason},
        });
        return {enabled: true, allowed: false, defer: true, reason};
      }

      if (control.paused) {
        return {enabled: true, allowed: false, defer: true, reason: control.pauseReason || 'Envio comercial pausado.'};
      }

      const prior = await tx.reputationReservation.findUnique({where: {emailId: params.emailId}});
      if (prior && prior.status !== ReputationReservationStatus.RELEASED) {
        return {enabled: true, allowed: false, defer: false, reason: 'Este e-mail já possui uma reserva de envio.'};
      }

      const project = await tx.project.findUnique({where: {id: params.projectId}, select: {disabled: true}});
      if (!project || project.disabled) {
        return {enabled: true, allowed: false, defer: true, reason: 'O projeto está desativado.'};
      }

      const eventGaps = await tx.reputationReservation.count({
        where: {
          projectId: params.projectId,
          status: ReputationReservationStatus.ACCEPTED,
          acceptedAt: {lte: new Date(now.getTime() - SES_EVENT_GRACE_MS)},
          snsEventAt: null,
        },
      });
      if (eventGaps > 0) {
        const preventivePauseReason = 'Eventos SES não foram recebidos em até 15 minutos; novos envios comerciais pausados.';
        await tx.projectReputationControl.update({
          where: {projectId: params.projectId},
          data: {paused: true, pausedAt: now, pauseReason: preventivePauseReason},
        });
        return {enabled: true, allowed: false, defer: true, reason: preventivePauseReason};
      }

      const usage = await this.readUsage(tx, params.projectId, now);
      const campaignRun = params.campaignId
        ? await tx.reputationCampaignRun.findUnique({where: {campaignId: params.campaignId}})
        : null;
      const campaignHasReservedSlot = Boolean(campaignRun?.active && campaignRun.remainingRecipients > 0);
      const totalUsage = this.usageTotal(usage);
      if (totalUsage > control.dailyLimit) {
        return {
          enabled: true,
          allowed: false,
          defer: true,
          reason: 'O limite diário foi reduzido abaixo da capacidade já reservada.',
        };
      }
      if (totalUsage >= control.dailyLimit && !campaignHasReservedSlot) {
        const acceptedAndInFlight = usage.accepted + usage.reserved + usage.unknown;
        if (acceptedAndInFlight >= control.dailyLimit) {
          const reason = 'Limite diário alcançado; envios comerciais pausados até revisão da equipe.';
          await tx.projectReputationControl.update({
            where: {projectId: params.projectId},
            data: {paused: true, pausedAt: now, pauseReason: reason},
          });
          return {enabled: true, allowed: false, defer: true, reason};
        }
        return {
          enabled: true,
          allowed: false,
          defer: false,
          reason: 'A capacidade diária está reservada para outra campanha selecionada.',
        };
      }

      // Shared final-boundary gate: campaign scheduling alone cannot constrain workflows.
      const batch = await this.reserveCommercialBatchSlot(tx, params.projectId, control, now);
      if (!batch.batchId) {
        return {
          enabled: true,
          allowed: false,
          defer: true,
          retryAt: batch.retryAt,
          reason: 'O lote comercial global atingiu sua capacidade; aguardando o intervalo entre lotes.',
        };
      }

      let campaignId: string | null = null;
      if (params.campaignId) {
        const run = campaignRun;
        if (run?.active && run.remainingRecipients > 0) {
          await tx.reputationCampaignRun.update({
            where: {campaignId: params.campaignId},
            data: {
              remainingRecipients: {decrement: 1},
              ...(run.remainingRecipients === 1 ? {active: false} : {}),
            },
          });
          campaignId = params.campaignId;
        } else if (run) {
          return {enabled: true, allowed: false, defer: false, reason: 'A reserva de audiência desta campanha foi esgotada.'};
        }
      }

      // A campaign reservation already holds the audience capacity. Otherwise this
      // email consumes one previously unreserved slot from the common project cap.
      if (!campaignId && this.usageTotal(usage) + 1 > control.dailyLimit) {
        return {enabled: true, allowed: false, defer: false, reason: 'Não há capacidade diária disponível para este envio.'};
      }

      if (prior?.status === ReputationReservationStatus.RELEASED) {
        await tx.reputationReservation.update({
          where: {emailId: params.emailId},
          data: {
            projectId: params.projectId,
            campaignId,
            batchId: batch.batchId,
            status: ReputationReservationStatus.RESERVED,
            reservedAt: now,
            acceptedAt: null,
            snsEventAt: null,
          },
        });
      } else {
        await tx.reputationReservation.create({
          data: {
            emailId: params.emailId,
            projectId: params.projectId,
            campaignId,
            batchId: batch.batchId,
            status: ReputationReservationStatus.RESERVED,
            reservedAt: now,
          },
        });
      }

      return {enabled: true, allowed: true};
    }, {maxWait: 5_000, timeout: 20_000}).catch((error: unknown) => {
      // No SES request has been started at this boundary. An expired transaction is
      // rolled back; keep the original queued job pending rather than marking it failed.
      // Any surviving reservation is still checked by the existing idempotency guard.
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2028') {
        return {enabled: true, allowed: false, defer: true, reason: 'Controle de reputação ocupado; nova verificação em breve.'};
      }
      throw error;
    });
  }

  /**
   * Reuses the reservation ledger and caller's project row lock. A versioned
   * batch id carries its stable opening time through release/retry/reconciliation.
   * There is no independent counter, Redis limiter or migration.
   */
  private static async reserveCommercialBatchSlot(
    tx: Transaction,
    projectId: string,
    control: {batchSize: number; batchIntervalMinutes: number},
    now: Date,
  ): Promise<{batchId?: string; retryAt?: Date}> {
    const intervalMs = control.batchIntervalMinutes * 60 * 1000;
    const recentCutoff = new Date(now.getTime() - intervalMs);
    const heldStatuses = [
      ReputationReservationStatus.RESERVED,
      ReputationReservationStatus.ACCEPTED,
      ReputationReservationStatus.UNKNOWN,
    ];
    const latestBatch = await tx.reputationReservation.findFirst({
      where: {projectId, batchId: {startsWith: COMMERCIAL_BATCH_PREFIX}},
      orderBy: {batchId: 'desc'},
      select: {batchId: true},
    });

    // Legacy workers did not stamp batchId. Count their recent attempts too,
    // and require a full interval after the latest legacy attempt before opening
    // another batch. Older UNKNOWN rows still hold daily capacity via readUsage.
    const legacy = await tx.reputationReservation.findMany({
      where: {
        projectId,
        status: {in: heldStatuses},
        AND: [
          {OR: [{batchId: null}, {batchId: {not: {startsWith: COMMERCIAL_BATCH_PREFIX}}}]},
          {OR: [{reservedAt: {gt: recentCutoff}}, {acceptedAt: {gt: recentCutoff}}]},
        ],
      },
      select: {reservedAt: true, acceptedAt: true},
    });
    const legacyStart = legacy.reduce(
      (latest, row) => Math.max(latest, row.reservedAt.getTime(), row.acceptedAt?.getTime() || 0),
      0,
    );
    const encodedStart = latestBatch?.batchId?.slice(COMMERCIAL_BATCH_PREFIX.length).split(':')[0];
    const existingStart = encodedStart ? Number(encodedStart) : 0;
    const existingEnd = existingStart ? Math.max(existingStart + intervalMs, legacyStart + intervalMs) : 0;
    const reuseBatch = Boolean(latestBatch?.batchId && existingEnd > now.getTime());
    const startsAt = reuseBatch ? existingStart : legacyStart || now.getTime();
    const currentBatchCount = reuseBatch
      ? await tx.reputationReservation.count({
          where: {projectId, batchId: latestBatch!.batchId, status: {in: heldStatuses}},
        })
      : 0;

    if (currentBatchCount + legacy.length >= control.batchSize) {
      return {retryAt: new Date(Math.max(startsAt + intervalMs, legacyStart + intervalMs))};
    }
    return {
      batchId: reuseBatch
        ? latestBatch!.batchId!
        : `${COMMERCIAL_BATCH_PREFIX}${String(startsAt).padStart(16, '0')}:${randomUUID()}`,
    };
  }

  public static async markAccepted(emailId: string, acceptedAt = new Date()): Promise<void> {
    await prisma.reputationReservation.updateMany({
      where: {emailId, status: ReputationReservationStatus.RESERVED},
      data: {status: ReputationReservationStatus.ACCEPTED, acceptedAt},
    });
  }

  /** Provider errors are ambiguous; retain the reservation as UNKNOWN for the full window. */
  public static async markUnknown(emailId: string): Promise<void> {
    await prisma.reputationReservation.updateMany({
      where: {emailId, status: ReputationReservationStatus.RESERVED},
      data: {status: ReputationReservationStatus.UNKNOWN, reservedAt: new Date()},
    });
  }

  /** Release capacity only when no SES request was started. */
  public static async releaseDispatch(emailId: string): Promise<void> {
    await prisma.$transaction(async tx => {
      const reservation = await tx.reputationReservation.findUnique({where: {emailId}});
      if (!reservation || reservation.status !== ReputationReservationStatus.RESERVED) return;

      await this.lockProject(tx, reservation.projectId);
      await tx.reputationReservation.update({
        where: {emailId},
        data: {status: ReputationReservationStatus.RELEASED},
      });
      if (reservation.campaignId) {
        await this.restoreCampaignSlot(tx, reservation.campaignId);
      }
    });
  }

  private static async restoreCampaignSlot(tx: Transaction, campaignId: string): Promise<void> {
    const run = await tx.reputationCampaignRun.findUnique({where: {campaignId}});
    if (!run?.active) return;
    const remainingRecipients = run.remainingRecipients + 1;
    await tx.reputationCampaignRun.update({
      where: {campaignId},
      data: {remainingRecipients, active: true},
    });
  }

  public static async releaseCampaignRecipients(campaignId: string, count: number): Promise<void> {
    if (count <= 0) return;
    await prisma.$transaction(async tx => {
      const initialRun = await tx.reputationCampaignRun.findUnique({where: {campaignId}});
      if (!initialRun) return;
      await this.lockProject(tx, initialRun.projectId);
      const run = await tx.reputationCampaignRun.findUnique({where: {campaignId}});
      if (!run?.active) return;
      const released = Math.min(count, run.remainingRecipients);
      const remainingRecipients = run.remainingRecipients - released;
      await tx.reputationCampaignRun.update({
        where: {campaignId},
        data: {remainingRecipients, active: remainingRecipients > 0},
      });
    });
  }

  public static async cancelCampaignRun(campaignId: string): Promise<void> {
    await prisma.$transaction(async tx => {
      const initialRun = await tx.reputationCampaignRun.findUnique({where: {campaignId}});
      if (!initialRun) return;
      await this.lockProject(tx, initialRun.projectId);
      const run = await tx.reputationCampaignRun.findUnique({where: {campaignId}});
      if (!run?.active) return;
      await tx.reputationCampaignRun.update({
        where: {campaignId},
        data: {
          active: false,
          remainingRecipients: 0,
          cancelledRecipients: {increment: run.remainingRecipients},
        },
      });
    });
  }

  public static async reserveNextBatchAt(projectId: string): Promise<Date> {
    return prisma.$transaction(async tx => {
      if (!(await this.lockProject(tx, projectId))) return new Date();
      const control = await tx.projectReputationControl.findUnique({where: {projectId}});
      if (!control?.enabled) return new Date();

      const now = new Date();
      const startsAt = control.nextBatchAt && control.nextBatchAt > now ? control.nextBatchAt : now;
      const nextBatchAt = new Date(startsAt.getTime() + control.batchIntervalMinutes * 60 * 1000);
      await tx.projectReputationControl.update({where: {projectId}, data: {nextBatchAt}});
      return startsAt;
    });
  }

  public static async recordSesEvent(emailId: string): Promise<void> {
    const now = new Date();
    const email = await prisma.email.findUnique({where: {id: emailId}, select: {sentAt: true}});
    const acceptedAt = email?.sentAt ?? now;

    await prisma.$transaction(async tx => {
      // An SNS event proves SES accepted the message even if the worker died before
      // persisting the provider response. Resolve that reservation instead of leaving
      // a false in-progress slot after a worker restart.
      await tx.reputationReservation.updateMany({
        where: {
          emailId,
          status: {in: [ReputationReservationStatus.RESERVED, ReputationReservationStatus.UNKNOWN]},
        },
        data: {
          status: ReputationReservationStatus.ACCEPTED,
          acceptedAt,
          snsEventAt: now,
        },
      });
      await tx.reputationReservation.updateMany({
        where: {emailId, status: ReputationReservationStatus.ACCEPTED, snsEventAt: null},
        data: {snsEventAt: now},
      });
    });
  }

  /** A complaint or a material hard-bounce rate latches a pause until manual review. */
  public static async evaluateReputation(projectId: string): Promise<void> {
    await prisma.$transaction(async tx => {
      if (!(await this.lockProject(tx, projectId))) return;
      const control = await tx.projectReputationControl.findUnique({where: {projectId}});
      if (!control?.enabled || control.paused) return;

      const cutoff24h = new Date(Date.now() - WINDOW_24_HOURS_MS);
      const [complaints, bounceRows, accepted] = await Promise.all([
        tx.email.count({where: {projectId, simulated: false, complainedAt: {gte: cutoff24h}}}),
        tx.$queryRaw<Array<{count: bigint}>>`
          SELECT COUNT(DISTINCT e."id")::bigint AS count
          FROM "emails" e
          WHERE e."projectId" = ${projectId}
            AND e."simulated" = false
            AND e."bouncedAt" >= ${cutoff24h}
            AND EXISTS (
              SELECT 1 FROM "events" ev
              WHERE ev."projectId" = e."projectId"
                AND ev."name" = 'email.bounce'
                AND ev."emailId" = e."id"
                AND ev."data"->>'bounceType' = 'Permanent'
            )
        `,
        tx.email.count({where: {projectId, sentAt: {gte: cutoff24h}, simulated: false}}),
      ]);
      const bounces = Number(bounceRows[0]?.count ?? 0);
      const reason =
        complaints > 0
          ? 'Reclamação SES recente; novos envios comerciais pausados para revisão.'
          : projectId === MARE_MARIA_PROJECT_ID
            ? evaluateBouncePolicy(bounces, accepted).pause
              ? 'Taxa de hard bounce de pelo menos 2% em 24 horas, com dois ou mais eventos; revisão necessária.'
              : null
            : bounces >= 2 ? 'Dois ou mais hard bounces em 24 horas; novos envios comerciais pausados.' : null;
      if (reason) {
        await tx.projectReputationControl.update({
          where: {projectId},
          data: {paused: true, pausedAt: new Date(), pauseReason: reason},
        });
      }
    });
  }

}
