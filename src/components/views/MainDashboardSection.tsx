import {
  AlertOctagon,
  ArrowDownRight,
  ArrowUpRight,
  Pause,
  Play,
  RefreshCw,
  Square,
} from 'lucide-react';
import type { SessionSnapshot, TradeRecord } from '../../../shared/types.ts';
import type { TerminalSectionId, TerminalVisualPrefs } from '../../types/navigation.ts';
import { CandlestickChart } from '../CandlestickChart.tsx';
import {
  CollapsiblePanel,
  DecisionBadge,
  EmptyState,
  KpiCard,
} from '../ui/TerminalPrimitives.tsx';

interface MainDashboardSectionProps {
  snapshot: SessionSnapshot;
  actionBusy: boolean;
  visualPrefs: TerminalVisualPrefs;
  onControlBot: (action: 'start' | 'pause' | 'stop' | 'emergency_stop') => void;
  onChangeChartAsset: (asset: string) => void;
  onChangeTimeframe: (tf: number) => void;
  onChangeDuration: (dur: number) => void;
  onRefreshAnalysis: (asset: string) => void;
  onNavigate: (section: TerminalSectionId) => void;
}

function fmtPrice(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—';
  return value < 5 ? value.toFixed(5) : value < 200 ? value.toFixed(3) : value.toFixed(2);
}

export function MainDashboardSection({
  snapshot,
  actionBusy,
  visualPrefs,
  onControlBot,
  onChangeChartAsset,
  onChangeTimeframe,
  onChangeDuration,
  onRefreshAnalysis,
  onNavigate,
}: MainDashboardSectionProps) {
  const activeAsset = snapshot.config.activeChartAsset;
  const activeCandles = snapshot.chartCandles[activeAsset] || [];
  const activeAnalysis = snapshot.latestAnalysis[activeAsset];
  const activeBalance = snapshot.activeBalance;
  const currency = activeBalance?.currency || 'USD';

  const lastCandle = activeCandles[activeCandles.length - 1];
  const prevCandle = activeCandles[activeCandles.length - 2];
  const currentPrice = lastCandle?.close ?? activeAnalysis?.entryPrice;
  const priceChangePct =
    lastCandle && prevCandle && prevCandle.close > 0
      ? ((lastCandle.close - prevCandle.close) / prevCandle.close) * 100
      : null;

  const stats = snapshot.riskStats;
  const hasSettledTrades = stats.winsToday + stats.lossesToday > 0;

  const logic = activeAnalysis?.logicaDoPreco;
  const patternsDetected: string[] = [];
  if (logic) {
    if (logic.commandCandleEbook.detected) {
      patternsDetected.push(`Vela de Comando (${logic.commandCandleEbook.direction})`);
    }
    if (logic.firstRecord.identified && logic.firstRecord.activeRecord) {
      patternsDetected.push(
        `Primeiro Registo (${logic.firstRecord.activeRecord.direction} · ${logic.firstRecord.activeRecord.state})`,
      );
    }
    if (logic.doublePositionDetail?.identified) {
      patternsDetected.push(`Dupla Posição (${logic.doublePositionDetail.type})`);
    }
    if (logic.triplePosition.detected) {
      patternsDetected.push(`Tripla Posição`);
    }
    if (logic.finalRateCandle.detected) {
      patternsDetected.push(`Final de Taxa (${logic.finalRateCandle.side})`);
    }
    if (logic.deinstallTransfer.transferDetected) {
      patternsDetected.push(`Transferência (${logic.deinstallTransfer.transferDirection})`);
    }
    if (logic.deinstallTransfer.deinstallationDetected) {
      patternsDetected.push(`Desinstalação`);
    }
  }

  const confirmations = activeAnalysis
    ? activeAnalysis.confirmedIndicators.length > 0
      ? activeAnalysis.confirmedIndicators
      : logic
      ? activeAnalysis.direction === 'PUT'
        ? logic.confluencesBear
        : logic.confluencesBull
      : []
    : [];

  const contradictions = activeAnalysis
    ? [...activeAnalysis.rejectionReasons, ...(logic?.conflicts ?? [])]
    : [];

  const analysisMoment = activeAnalysis
    ? new Date(activeAnalysis.timestamp).toLocaleTimeString('pt-PT')
    : '—';

  const signalValidityLabel = !activeAnalysis
    ? 'Sem leitura'
    : !activeAnalysis.dataFresh
    ? 'Dados desatualizados — entrada bloqueada'
    : !logic?.expirationCompatible || !activeAnalysis.commandCandle.expirationCompatible
    ? 'Expiração incompatível com a leitura'
    : activeAnalysis.direction === 'AGUARDAR'
    ? 'Em espera — aguardar confluência'
    : `Válido · Expiração ${activeAnalysis.durationMinutes} min`;

  return (
    <div className="space-y-5">
      {/* Robot Execution Control Bar */}
      <section className="bg-[#101512] border border-[#25332B] rounded-lg p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-display font-semibold text-[#F2F7F4]">
              Controlo de Execução Automática
            </span>
            <span className="text-[#8C9B92]" aria-hidden="true">·</span>
            <span
              className={`font-mono font-semibold ${
                snapshot.botStatus === 'RUNNING'
                  ? 'text-[#00D68F]'
                  : snapshot.botStatus === 'PAUSED'
                  ? 'text-[#F5C451]'
                  : snapshot.botStatus === 'EMERGENCY_STOP'
                  ? 'text-[#FF4D5A]'
                  : 'text-[#8C9B92]'
              }`}
            >
              {snapshot.botStatus === 'RUNNING'
                ? 'EM EXECUÇÃO'
                : snapshot.botStatus === 'PAUSED'
                ? 'PAUSADO'
                : snapshot.botStatus === 'EMERGENCY_STOP'
                ? 'PARAGEM DE EMERGÊNCIA'
                : 'PARADO'}
            </span>
            <span className="text-[#8C9B92]" aria-hidden="true">·</span>
            <span className="font-mono text-[#8C9B92] tabular-nums">
              Entrada fixa: {snapshot.config.stakeAmount.toFixed(2)} {currency}
            </span>
          </div>
          {snapshot.botStopReason && (
            <p className="text-xs text-[#F5C451] truncate" title={snapshot.botStopReason}>
              {snapshot.botStopReason}
            </p>
          )}
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={actionBusy || snapshot.botStatus === 'RUNNING'}
            onClick={() => onControlBot('start')}
            className="min-h-[42px] px-4 py-2 rounded-lg bg-[#00D68F] hover:bg-[#00A86B] disabled:opacity-40 text-xs font-bold text-[#080B0A] flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Iniciar Robô</span>
          </button>
          <button
            type="button"
            disabled={actionBusy || snapshot.botStatus !== 'RUNNING'}
            onClick={() => onControlBot('pause')}
            className="min-h-[42px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] hover:border-[#F5C451]/60 disabled:opacity-40 text-xs font-semibold text-[#F5C451] flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Pause className="w-3.5 h-3.5" />
            <span>Pausar</span>
          </button>
          <button
            type="button"
            disabled={actionBusy || snapshot.botStatus === 'STOPPED'}
            onClick={() => onControlBot('stop')}
            className="min-h-[42px] px-3.5 py-2 rounded-lg bg-[#161E19] border border-[#25332B] hover:border-[#8C9B92] disabled:opacity-40 text-xs font-semibold text-[#F2F7F4] flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Square className="w-3.5 h-3.5" />
            <span>Parar</span>
          </button>
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => onControlBot('emergency_stop')}
            className="min-h-[42px] px-3.5 py-2 rounded-lg bg-[#FF4D5A]/12 border border-[#FF4D5A]/50 hover:bg-[#FF4D5A]/20 text-xs font-semibold text-[#FF4D5A] flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <AlertOctagon className="w-3.5 h-3.5" />
            <span>Emergência</span>
          </button>
        </div>
      </section>

      {/* 6 Information Cards (Real Data Only, Clean Empty States) */}
      <section aria-label="Indicadores principais" className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
        <KpiCard
          label={`Saldo Disponível (${snapshot.accountMode})`}
          value={activeBalance ? `${activeBalance.amount.toFixed(2)} ${currency}` : '—'}
          detail={snapshot.broker === 'QUOTEX' ? 'Quotex' : 'IQ Option'}
        />
        <KpiCard
          label="Lucro / Prejuízo do Dia"
          value={`${stats.dailyProfitLoss >= 0 ? '+' : ''}${stats.dailyProfitLoss.toFixed(2)} ${currency}`}
          tone={
            stats.dailyProfitLoss > 0
              ? 'positive'
              : stats.dailyProfitLoss < 0
              ? 'negative'
              : 'neutral'
          }
          detail={stats.totalTradesToday > 0 ? 'Resultado real de hoje' : 'Sem operações hoje'}
        />
        <KpiCard
          label="Total de Operações"
          value={stats.totalTradesToday > 0 ? String(stats.totalTradesToday) : '0'}
          detail={stats.openTradesCount > 0 ? `${stats.openTradesCount} em aberto` : 'Sessão diária'}
        />
        <KpiCard
          label="Operações Vencedoras"
          value={String(stats.winsToday)}
          tone={stats.winsToday > 0 ? 'positive' : 'neutral'}
          detail={stats.totalTradesToday === 0 ? 'A aguardar fecho' : `Empates: ${stats.drawsToday}`}
        />
        <KpiCard
          label="Operações Perdedoras"
          value={String(stats.lossesToday)}
          tone={stats.lossesToday > 0 ? 'negative' : 'neutral'}
          detail={`Seq. perdas: ${stats.consecutiveLosses}/${snapshot.config.maxConsecutiveLosses}`}
        />
        <KpiCard
          label="Taxa de Acerto Real"
          value={hasSettledTrades ? `${stats.winRatePercent.toFixed(1)}%` : '—'}
          tone={
            !hasSettledTrades
              ? 'neutral'
              : stats.winRatePercent >= 60
              ? 'positive'
              : stats.winRatePercent >= 50
              ? 'warning'
              : 'negative'
          }
          detail={
            hasSettledTrades
              ? `${stats.winsToday}V em ${stats.winsToday + stats.lossesToday} liquidadas`
              : 'Sem dados liquidados'
          }
        />
      </section>

      {/* Market Area + Decision Area */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* Market Area (Chart + Market Strip) */}
        <section className="xl:col-span-8 bg-[#101512] border border-[#25332B] rounded-lg overflow-hidden flex flex-col">
          {/* Market strip */}
          <div className="px-4 py-3 border-b border-[#25332B] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 sm:gap-4 text-xs">
              <div>
                <span className="text-[#8C9B92] block text-[11px]">Ativo</span>
                <span className="font-mono font-bold text-[#F2F7F4]">{activeAsset}</span>
              </div>
              <div>
                <span className="text-[#8C9B92] block text-[11px]">Preço Atual</span>
                <span className="font-mono font-bold text-[#F2F7F4] tabular-nums">
                  {fmtPrice(currentPrice)}
                </span>
              </div>
              <div>
                <span className="text-[#8C9B92] block text-[11px]">Variação</span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    priceChangePct === null
                      ? 'text-[#8C9B92]'
                      : priceChangePct >= 0
                      ? 'text-[#00D68F]'
                      : 'text-[#FF4D5A]'
                  }`}
                >
                  {priceChangePct === null
                    ? '—'
                    : `${priceChangePct >= 0 ? '+' : ''}${priceChangePct.toFixed(3)}%`}
                </span>
              </div>
              <div>
                <span className="text-[#8C9B92] block text-[11px]">Estado da Análise</span>
                <span className="font-mono text-[#F2F7F4]">
                  {snapshot.currentlyAnalyzingAsset === activeAsset
                    ? 'A analisar...'
                    : activeAnalysis?.dataFresh
                    ? 'Atualizada'
                    : 'A aguardar'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Ativo selecionado"
                value={activeAsset}
                onChange={(e) => onChangeChartAsset(e.target.value)}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#161E19] border border-[#25332B] text-xs font-mono text-[#F2F7F4]"
              >
                {snapshot.config.selectedAssets.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>

              <select
                aria-label="Tempo gráfico"
                value={snapshot.config.timeframeSeconds}
                onChange={(e) => onChangeTimeframe(Number(e.target.value))}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#161E19] border border-[#25332B] text-xs font-mono text-[#F2F7F4]"
              >
                <option value={60}>M1 (1m)</option>
                <option value={120}>M2 (2m)</option>
                <option value={300}>M5 (5m)</option>
              </select>

              <select
                aria-label="Tempo de expiração"
                value={snapshot.config.durationMinutes}
                onChange={(e) => onChangeDuration(Number(e.target.value))}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#161E19] border border-[#25332B] text-xs font-mono text-[#F2F7F4]"
              >
                <option value={1}>Exp. 1m</option>
                <option value={2}>Exp. 2m</option>
                <option value={5}>Exp. 5m</option>
                <option value={15}>Exp. 15m</option>
              </select>

              <button
                type="button"
                onClick={() => onRefreshAnalysis(activeAsset)}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#25332B] bg-[#161E19] hover:border-[#00D68F] text-xs font-medium text-[#F2F7F4] flex items-center gap-1.5 transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[#00D68F]" />
                <span>Atualizar</span>
              </button>
            </div>
          </div>

          <div className="flex-1">
            <CandlestickChart
              asset={activeAsset}
              broker={snapshot.broker}
              candles={activeCandles}
              indicators={activeAnalysis?.indicators}
              priceAction={activeAnalysis?.priceAction}
              logicaDoPreco={activeAnalysis?.logicaDoPreco}
              visualPrefs={visualPrefs}
            />
          </div>
        </section>

        {/* Decision Area */}
        <section className="xl:col-span-4 bg-[#101512] border border-[#25332B] rounded-lg p-4 sm:p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-semibold text-[#F2F7F4]">
                  Decisão do Motor
                </h2>
                <p className="text-xs text-[#8C9B92] mt-0.5">
                  {activeAsset} · M{snapshot.config.timeframeSeconds / 60} · Exp.{' '}
                  {snapshot.config.durationMinutes} min
                </p>
              </div>
              <DecisionBadge decision={activeAnalysis?.direction ?? 'AGUARDAR'} size="lg" />
            </div>

            {!activeAnalysis ? (
              <EmptyState
                title="Sem análise concluída para este ativo"
                description="Clique em Atualizar ou aguarde a sincronização das velas reais da corretora."
              />
            ) : (
              <div className="space-y-3 text-xs">
                <div className="p-3 rounded-lg bg-[#161E19] border border-[#25332B] space-y-1">
                  <span className="text-[11px] font-medium text-[#8C9B92] block">Motivo</span>
                  <p className="text-[#F2F7F4] leading-relaxed font-medium">
                    {activeAnalysis.direction === 'AGUARDAR'
                      ? activeAnalysis.rejectionReasons[0] ||
                        activeAnalysis.logicaDoPreco?.explanation ||
                        activeAnalysis.priceAction.explanation.decisionSummary
                      : activeAnalysis.logicaDoPreco?.explanation ||
                        activeAnalysis.priceAction.explanation.decisionSummary}
                  </p>
                </div>

                <div className="p-3 rounded-lg bg-[#161E19] border border-[#25332B] space-y-1.5">
                  <span className="text-[11px] font-medium text-[#8C9B92] block">
                    Padrões Identificados ({patternsDetected.length})
                  </span>
                  {patternsDetected.length === 0 ? (
                    <p className="text-[#8C9B92]">Nenhum padrão ativo confirmado nesta vela.</p>
                  ) : (
                    <ul className="space-y-0.5 text-[#F2F7F4] font-mono text-[11px]">
                      {patternsDetected.map((p, i) => (
                        <li key={i}>• {p}</li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-2.5">
                  <div className="p-3 rounded-lg bg-[#161E19] border border-[#25332B] space-y-1">
                    <span className="text-[11px] font-medium text-[#00D68F] block">
                      Confirmações ({confirmations.length})
                    </span>
                    {confirmations.length === 0 ? (
                      <p className="text-[#8C9B92]">Sem confirmações suficientes.</p>
                    ) : (
                      <ul className="space-y-0.5 text-[#F2F7F4] text-[11px]">
                        {confirmations.slice(0, 3).map((c, i) => (
                          <li key={i}>• {c}</li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="p-3 rounded-lg bg-[#161E19] border border-[#25332B] space-y-1">
                    <span className="text-[11px] font-medium text-[#F5C451] block">
                      Contradições / Bloqueios ({contradictions.length})
                    </span>
                    {contradictions.length === 0 ? (
                      <p className="text-[#00D68F] text-[11px]">Sem contradições ativas.</p>
                    ) : (
                      <ul className="space-y-0.5 text-[#8C9B92] text-[11px]">
                        {contradictions.slice(0, 3).map((c, i) => (
                          <li key={i}>• {c}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-[#161E19] border border-[#25332B] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                  <div>
                    <span className="text-[#8C9B92] block">Momento da Análise</span>
                    <span className="text-[#F2F7F4] tabular-nums">{analysisMoment}</span>
                  </div>
                  <div className="text-right">
                    <span className="text-[#8C9B92] block">Validade do Sinal</span>
                    <span
                      className={
                        !activeAnalysis.dataFresh
                          ? 'text-[#FF4D5A]'
                          : activeAnalysis.direction === 'AGUARDAR'
                          ? 'text-[#F5C451]'
                          : 'text-[#00D68F]'
                      }
                    >
                      {signalValidityLabel}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-[#25332B] flex items-center justify-between gap-3 text-xs">
            <button
              type="button"
              onClick={() => onNavigate('analise')}
              className="text-[#00D68F] hover:underline font-medium"
            >
              Ver etapas da análise →
            </button>
            <button
              type="button"
              onClick={() => onNavigate('padroes')}
              className="text-[#8C9B92] hover:text-[#F2F7F4] font-medium"
            >
              Abrir Engine →
            </button>
          </div>
        </section>
      </div>

      {/* Recent Operations (Collapsible on mobile & desktop) */}
      <CollapsiblePanel
        title="Operações Recentes"
        subtitle="Execuções reais sincronizadas com a corretora"
        rightSlot={
          <button
            type="button"
            onClick={() => onNavigate('operacoes')}
            className="text-xs font-medium text-[#00D68F] hover:underline whitespace-nowrap"
          >
            Ver todas →
          </button>
        }
      >
        <RecentTradesTable trades={snapshot.trades.slice(0, 8)} currency={currency} />
      </CollapsiblePanel>
    </div>
  );
}

function RecentTradesTable({ trades, currency }: { trades: TradeRecord[]; currency: string }) {
  if (trades.length === 0) {
    return (
      <EmptyState
        title="Sem operações registadas"
        description="As operações executadas na sua conta aparecerão aqui em tempo real com resultado e lucro/prejuízo liquidado pela corretora."
      />
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-[#25332B] text-[#8C9B92]">
          <tr>
            <th className="py-2.5 pr-3 font-medium">Horário</th>
            <th className="py-2.5 px-3 font-medium">Ativo</th>
            <th className="py-2.5 px-3 font-medium">Direção</th>
            <th className="py-2.5 px-3 font-medium text-right">Valor</th>
            <th className="py-2.5 px-3 font-medium text-right">Exp.</th>
            <th className="py-2.5 px-3 font-medium">Estado</th>
            <th className="py-2.5 pl-3 font-medium text-right">Resultado</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#25332B]/70">
          {trades.map((trade) => (
            <tr key={trade.id} className="hover:bg-[#161E19]/60 transition-colors">
              <td className="py-2.5 pr-3 font-mono tabular-nums text-[#8C9B92] whitespace-nowrap">
                {new Date(trade.openedAt).toLocaleTimeString('pt-PT')}
              </td>
              <td className="py-2.5 px-3 font-mono font-semibold text-[#F2F7F4] whitespace-nowrap">
                {trade.asset}
              </td>
              <td className="py-2.5 px-3 font-mono font-semibold whitespace-nowrap">
                <span
                  className={`inline-flex items-center gap-1 ${
                    trade.direction === 'CALL' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                  }`}
                >
                  {trade.direction === 'CALL' ? (
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  ) : (
                    <ArrowDownRight className="w-3.5 h-3.5" />
                  )}
                  {trade.direction}
                </span>
              </td>
              <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#F2F7F4] whitespace-nowrap">
                {trade.amount.toFixed(2)} {currency}
              </td>
              <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#8C9B92] whitespace-nowrap">
                {trade.durationMinutes}m
              </td>
              <td className="py-2.5 px-3 font-mono text-xs whitespace-nowrap">
                <span
                  className={
                    trade.status === 'WIN'
                      ? 'text-[#00D68F]'
                      : trade.status === 'LOSS'
                      ? 'text-[#FF4D5A]'
                      : trade.status === 'REJECTED'
                      ? 'text-[#F5C451]'
                      : 'text-[#8C9B92]'
                  }
                >
                  {trade.status === 'OPEN'
                    ? 'EM CURSO'
                    : trade.status === 'WIN'
                    ? 'GANHO'
                    : trade.status === 'LOSS'
                    ? 'PERDA'
                    : trade.status === 'EQUAL'
                    ? 'EMPATE'
                    : 'REJEITADA'}
                </span>
              </td>
              <td
                className={`py-2.5 pl-3 font-mono tabular-nums font-semibold text-right whitespace-nowrap ${
                  trade.profit > 0
                    ? 'text-[#00D68F]'
                    : trade.profit < 0
                    ? 'text-[#FF4D5A]'
                    : 'text-[#8C9B92]'
                }`}
              >
                {trade.profit > 0 ? '+' : ''}
                {trade.profit.toFixed(2)} {currency}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
