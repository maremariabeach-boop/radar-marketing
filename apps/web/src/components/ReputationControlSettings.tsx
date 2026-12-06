import {Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input} from '@plunk/ui';
import {AlertTriangle, CheckCircle2, Pause, Play, Save, Shield} from 'lucide-react';
import {useEffect, useState} from 'react';
import useSWR from 'swr';
import {z} from 'zod';

import {network} from '../lib/network';

const UpdateSchema = z.object({dailyLimit: z.number().int().min(1).max(2_147_483_647).optional(), paused: z.boolean().optional()});

interface ReputationStatus {
  configured: boolean;
  enabled: boolean;
  paused: boolean;
  pauseReason: string | null;
  pausedAt: string | null;
  dailyLimit: number;
  remainingCapacity: number;
  batchSize: number;
  batchIntervalMinutes: number;
  automaticIncrease: boolean;
  acceptedLast24Hours: number;
  selectedRecipients24Hours: number;
  cancelledBeforeDispatch24Hours: number;
  deliveredLast24Hours: number;
  opensLast24Hours: number;
  clicksLast24Hours: number;
  softBounces24Hours: number;
  reservedInProgress: number;
  unknownOutcomes: number;
  campaignAudienceReserved: number;
  hardBounces24Hours: number;
  hardBounces7Days: number;
  complaints24Hours: number;
  complaints7Days: number;
  unsubscribes24Hours: number;
  bounceRate24Hours: number;
  missingSesEvents: number;
  pendingEmails: number;
  failedBeforeDispatch: number;
  nextBatchAt: string | null;
  dailyHistory: Array<{date: string; accepted: number}>;
  warning: string | null;
}

interface ReputationControlSettingsProps {
  projectId: string;
  canManage: boolean;
}

export function ReputationControlSettings({projectId, canManage}: ReputationControlSettingsProps) {
  const [dailyLimit, setDailyLimit] = useState('500');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const {data, error: loadError, isLoading, mutate} = useSWR<{success: boolean; data: ReputationStatus}>(
    projectId ? `/projects/${projectId}/reputation` : null,
    {refreshInterval: 60_000, revalidateOnFocus: true},
  );
  const status = data?.data;

  useEffect(() => {
    if (status) setDailyLimit(String(status.dailyLimit));
  }, [status?.dailyLimit]);

  const update = async (values: z.infer<typeof UpdateSchema>, message: string) => {
    setIsSaving(true);
    setError(null);
    setSuccess(null);
    try {
      await network.fetch<void, typeof UpdateSchema>('PATCH', `/projects/${projectId}/reputation`, values);
      await mutate();
      setSuccess(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível atualizar o controle.');
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Controle de Reputação</CardTitle>
          <CardDescription>Limites e eventos de envio comercial do projeto.</CardDescription>
        </CardHeader>
        <CardContent><p className="text-sm text-neutral-500">Carregando…</p></CardContent>
      </Card>
    );
  }

  if (loadError || !status) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Controle de Reputação</CardTitle>
          <CardDescription>Limites e eventos de envio comercial do projeto.</CardDescription>
        </CardHeader>
        <CardContent><p className="text-sm text-red-600">Não foi possível carregar os indicadores.</p></CardContent>
      </Card>
    );
  }

  const used = Math.max(0, status.dailyLimit - status.remainingCapacity);
  const usagePercent = Math.min(100, (used / Math.max(1, status.dailyLimit)) * 100);

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="rounded-lg bg-blue-50 p-2"><Shield className="h-5 w-5 text-blue-700" /></div>
              <div>
                <CardTitle>Controle de Reputação</CardTitle>
                <CardDescription>Proteção global para os envios comerciais do projeto.</CardDescription>
              </div>
            </div>
            <Badge variant={status.paused ? 'destructive' : status.enabled ? 'default' : 'outline'}>
              {status.paused ? 'Pausado' : status.enabled ? 'Aquecimento ativo' : 'Não configurado'}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          {!status.configured ? (
            <Alert>
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Ative o controle deste projeto</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>O limite inicial é 500 envios por 24 horas, em lotes de até 100.</span>
                {canManage && (
                  <Button size="sm" disabled={isSaving} onClick={() => void update({dailyLimit: Number(dailyLimit)}, 'Controle ativado.')}>
                    Ativar controle
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          ) : null}

          {status.warning && (
            <Alert variant="warning">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Atenção à reputação</AlertTitle>
              <AlertDescription>{status.warning}</AlertDescription>
            </Alert>
          )}

          {status.paused && (
            <Alert variant="destructive">
              <Pause className="h-4 w-4" />
              <AlertTitle>Novos envios comerciais estão pausados</AlertTitle>
              <AlertDescription>{status.pauseReason || 'Pausa solicitada pela equipe.'}</AlertDescription>
            </Alert>
          )}

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Metric label="Destinatários selecionados" value={status.selectedRecipients24Hours} />
            <Metric label="Enviados em 24h" value={status.acceptedLast24Hours} />
            <Metric label="Capacidade restante" value={status.remainingCapacity} />
            <Metric label="Em andamento" value={status.reservedInProgress + status.campaignAudienceReserved} />
          </div>

          <div>
            <div className="mb-2 flex justify-between text-sm">
              <span className="text-neutral-600">Limite móvel de 24 horas</span>
              <span className="font-medium text-neutral-900">{used.toLocaleString('pt-BR')} / {status.dailyLimit.toLocaleString('pt-BR')}</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-neutral-100" role="progressbar" aria-valuenow={used} aria-valuemin={0} aria-valuemax={status.dailyLimit}>
              <div className={`h-full rounded-full ${usagePercent >= 90 ? 'bg-amber-500' : 'bg-blue-600'}`} style={{width: `${usagePercent}%`}} />
            </div>
          </div>

          <div className="grid gap-4 border-t border-neutral-100 pt-4 sm:grid-cols-[1fr_auto] sm:items-end">
            <label className="block max-w-xs space-y-1.5 text-sm font-medium text-neutral-700">
              Limite diário de e-mails comerciais
              <Input
                type="number"
                min={1}
                max={2_147_483_647}
                value={dailyLimit}
                disabled={!canManage || !status.configured || isSaving}
                onChange={event => setDailyLimit(event.target.value)}
              />
              <span className="block text-xs font-normal text-neutral-500">
                Lotes de até {status.batchSize} destinatários, com intervalo mínimo de {status.batchIntervalMinutes} minutos.
                Aumento automático: {status.automaticIncrease ? 'ativo' : 'desativado'}.
              </span>
            </label>
            <div className="flex flex-wrap gap-2">
              {canManage && status.configured && (
                <>
                  <Button
                    variant="outline"
                    disabled={isSaving || !Number.isInteger(Number(dailyLimit)) || Number(dailyLimit) < 1}
                    onClick={() => void update({dailyLimit: Number(dailyLimit)}, 'Limite diário salvo.')}
                  >
                    <Save className="mr-2 h-4 w-4" /> Salvar limite
                  </Button>
                  <Button
                    variant={status.paused ? 'default' : 'destructive'}
                    disabled={isSaving}
                    onClick={() => void update({paused: !status.paused}, status.paused ? 'Envios retomados.' : 'Novos envios pausados.')}
                  >
                    {status.paused ? <Play className="mr-2 h-4 w-4" /> : <Pause className="mr-2 h-4 w-4" />}
                    {status.paused ? 'Retomar envios' : 'Pausar envios'}
                  </Button>
                </>
              )}
            </div>
          </div>

          <div className="grid gap-3 border-t border-neutral-100 pt-4 sm:grid-cols-2 lg:grid-cols-4">
            <Metric label="Hard bounces · 24h / 7d" value={`${status.hardBounces24Hours} / ${status.hardBounces7Days}`} />
            <Metric label="Soft bounces · 24h" value={status.softBounces24Hours} />
            <Metric label="Complaints · 24h / 7d" value={`${status.complaints24Hours} / ${status.complaints7Days}`} />
            <Metric label="Descadastros · 24h" value={status.unsubscribes24Hours} />
          </div>
          <div className="grid gap-3 border-t border-neutral-100 pt-4 sm:grid-cols-2 lg:grid-cols-4">
            <Metric label="Entregues · 24h" value={status.deliveredLast24Hours} />
            <Metric label="Aberturas · 24h" value={status.opensLast24Hours} />
            <Metric label="Cliques · 24h" value={status.clicksLast24Hours} />
            <Metric label="Cancelados antes do envio" value={status.cancelledBeforeDispatch24Hours} />
          </div>
          <div className="grid gap-3 border-t border-neutral-100 pt-4 sm:grid-cols-2 lg:grid-cols-4">
            <Metric label="Resultado desconhecido" value={status.unknownOutcomes} />
            <Metric label="Fila pendente" value={status.pendingEmails} />
            <Metric label="Falhas antes do envio" value={status.failedBeforeDispatch} />
            <Metric label="Hard bounce rate · 24h" value={`${status.bounceRate24Hours.toFixed(2)}%`} />
          </div>

          {status.missingSesEvents > 0 && (
            <div className="flex items-center gap-2 text-sm text-red-700">
              <AlertTriangle className="h-4 w-4" /> {status.missingSesEvents} eventos SES aguardados há mais de 15 minutos.
            </div>
          )}

          {status.nextBatchAt && (
            <p className="text-sm text-neutral-600">
              Próximo horário disponível para lote: {new Date(status.nextBatchAt).toLocaleString('pt-BR')}.
            </p>
          )}

          {status.dailyHistory.length > 0 && (
            <div className="border-t border-neutral-100 pt-4">
              <h3 className="mb-3 text-sm font-medium text-neutral-900">Envios aceitos por dia</h3>
              <div className="flex items-end gap-2" aria-label="Histórico de envios aceitos nos últimos sete dias">
                {status.dailyHistory.map(day => {
                  const peak = Math.max(1, ...status.dailyHistory.map(item => item.accepted));
                  return (
                    <div key={day.date} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                      <span className="text-xs text-neutral-600">{day.accepted}</span>
                      <div className="flex h-16 w-full items-end rounded bg-neutral-50">
                        <div className="w-full rounded bg-blue-500" style={{height: `${Math.max(4, (day.accepted / peak) * 100)}%`}} />
                      </div>
                      <span className="text-[10px] text-neutral-500">{new Date(day.date).toLocaleDateString('pt-BR', {day: '2-digit', month: '2-digit'})}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {(error || success) && (
            <div className={`flex items-center gap-2 text-sm ${error ? 'text-red-700' : 'text-green-700'}`}>
              {error ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
              {error || success}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Metric({label, value}: {label: string; value: string | number}) {
  return (
    <div className="rounded-lg border border-neutral-100 bg-neutral-50 px-3 py-3">
      <p className="text-xs text-neutral-500">{label}</p>
      <p className="mt-1 text-lg font-semibold text-neutral-900">{typeof value === 'number' ? value.toLocaleString('pt-BR') : value}</p>
    </div>
  );
}
