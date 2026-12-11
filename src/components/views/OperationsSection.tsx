import { useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, ShieldAlert, X } from 'lucide-react';
import type {
  BlockedOperationRecord,
  ForexPositionRecord,
  SessionSnapshot,
  TradeRecord,
} from '../../../shared/types.ts';
import { EmptyState, KpiCard } from '../ui/TerminalPrimitives.tsx';
import { getRejectionCategoryLabel, getRejectionCategoryTone } from '../../utils/rejectionLabels.ts';

export function OperationsSection({
  snapshot,
  compactTables = false,
  actionBusy = false,
  onCloseForexPosition,
}: {
  snapshot: SessionSnapshot;
  compactTables?: boolean;
  actionBusy?: boolean;
  onCloseForexPosition?: (positionId: string) => void;
}) {
  const [filter, setFilter] = useState<'ALL' | 'OPEN' | 'WIN' | 'LOSS' | 'REJECTED'>('ALL');
  const currency = snapshot.activeBalance?.currency || 'USD';
  const brokerLabel = snapshot.broker === 'QUOTEX' ? 'Quotex' : 'IQ Option';

  const openTrades = useMemo(
    () => snapshot.trades.filter((t) => t.status === 'OPEN'),
    [snapshot.trades],
  );
  const completedTrades = useMemo(
    () => snapshot.trades.filter((t) => t.status !== 'OPEN'),
    [snapshot.trades],
  );
  const blockedOperations = useMemo(
    () => snapshot.blockedOperations || [],
    [snapshot.blockedOperations],
  );

  const filteredCompleted = useMemo(() => {
    if (filter === 'ALL' || filter === 'OPEN') return completedTrades;
    return completedTrades.filter((t) => t.status === filter);
  }, [completedTrades, filter]);

  const totalProfit = completedTrades.reduce((acc, t) => acc + t.profit, 0);

  return (
    <div className="space-y-5">
      {/* Real Broker Operations KPIs */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard
          label="Em Andamento"
          value={String(openTrades.length)}
          detail={`Corretora: ${brokerLabel}`}
          tone={openTrades.length > 0 ? 'warning' : 'neutral'}
        />
        <KpiCard
          label="Concluídas (Sessão)"
          value={String(completedTrades.length)}
          detail={`V: ${completedTrades.filter((t) => t.status === 'WIN').length} · D: ${
            completedTrades.filter((t) => t.status === 'LOSS').length
          }`}
        />
        <KpiCard
          label="Lucro / Prejuízo Acumulado"
          value={`${totalProfit >= 0 ? '+' : ''}${totalProfit.toFixed(2)} ${currency}`}
          tone={totalProfit > 0 ? 'positive' : totalProfit < 0 ? 'negative' : 'neutral'}
          detail="Resultados liquidados reais"
        />
        <KpiCard
          label="Bloqueadas (Indisponibilidade)"
          value={String(blockedOperations.length)}
          tone={blockedOperations.length > 0 ? 'warning' : 'neutral'}
          detail="Registo separado · sem impacto no risco"
        />
      </section>

      {/* Open Operations */}
      {(filter === 'ALL' || filter === 'OPEN') && (
        <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-semibold text-[#EAF7F0]">
                Operações em Andamento ({openTrades.length})
              </h2>
              <p className="text-xs text-[#82958B]">
                Ordens abertas na {brokerLabel} a aguardar expiração e liquidação real.
              </p>
            </div>
          </div>

          {openTrades.length === 0 ? (
            <EmptyState
              title="Sem operações em andamento"
              description="Quando o robô abrir uma ordem válida na corretora, ela será acompanhada aqui até ao fecho da expiração."
            />
          ) : (
            <TradesTable trades={openTrades} currency={currency} compact={compactTables} />
          )}
        </section>
      )}

      {/* Blocked Operations by Unavailability (Separate Record) */}
      <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#EAF7F0] flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[#F5C451]" />
              <span>Operações Bloqueadas por Indisponibilidade ({blockedOperations.length})</span>
            </h2>
            <p className="text-xs text-[#82958B]">
              Registo separado de tentativas bloqueadas antes da compra quando o ativo estava fechado, indisponível ou sem confirmação da {brokerLabel}.
            </p>
          </div>
        </div>

        {blockedOperations.length === 0 ? (
          <EmptyState
            title="Nenhum bloqueio por indisponibilidade registado"
            description="Quando um ativo selecionado estiver fechado, indisponível para a expiração ou em estado desconhecido, o bloqueio será registado aqui com o motivo."
          />
        ) : (
          <BlockedOperationsTable records={blockedOperations} compact={compactTables} />
        )}
      </section>

      {/* Completed Operations */}
      {filter !== 'OPEN' && (
        <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-[#EAF7F0]">
                Operações Concluídas ({filteredCompleted.length})
              </h2>
              <p className="text-xs text-[#82958B]">
                Exclusivamente resultados reais liquidados pela {brokerLabel}.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#101a16] border border-[rgba(85,125,105,0.22)] rounded-lg">
              {(
                [
                  ['ALL', 'Todas'],
                  ['OPEN', 'Em Curso'],
                  ['WIN', 'Vencedoras'],
                  ['LOSS', 'Perdedoras'],
                  ['REJECTED', 'Rejeitadas'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                    filter === key
                      ? 'bg-[#00FF88] text-[#050807] font-semibold'
                      : 'text-[#82958B] hover:text-[#EAF7F0]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {filteredCompleted.length === 0 ? (
            <EmptyState
              title="Sem operações concluídas neste filtro"
              description="Nenhuma operação liquidada encontrada na base de dados para esta conta."
            />
          ) : (
            <TradesTable trades={filteredCompleted} currency={currency} compact={compactTables} />
          )}
        </section>
      )}

      {/* Forex CFD Positions */}
      <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
        <div>
          <h2 className="font-display text-base font-semibold text-[#00FF88]">
            Posições Forex CFD ({(snapshot.forexPositions ?? []).length})
          </h2>
          <p className="text-xs text-[#82958B]">
            Posições BUY/SELL com Stop Loss, Take Profit, volume calculado e acompanhamento de PnL em tempo real.
          </p>
        </div>

        {(snapshot.forexPositions ?? []).length === 0 ? (
          <EmptyState
            title="Sem posições Forex CFD registadas"
            description="Quando o motor Forex CFD abrir uma posição confirmada pela corretora, ela aparecerá aqui."
          />
        ) : (
          <ForexPositionsTable
            positions={snapshot.forexPositions ?? []}
            currency={currency}
            compact={compactTables}
            actionBusy={actionBusy}
            onClose={onCloseForexPosition}
          />
        )}
      </section>
    </div>
  );
}

function BlockedOperationsTable({
  records,
  compact,
}: {
  records: BlockedOperationRecord[];
  compact: boolean;
}) {
  const py = compact ? 'py-2' : 'py-2.5';

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-[rgba(85,125,105,0.22)] text-[#82958B]">
          <tr>
            <th className="py-2.5 pr-3 font-medium">Horário</th>
            <th className="py-2.5 px-3 font-medium">Ativo</th>
            <th className="py-2.5 px-3 font-medium">Direção</th>
            <th className="py-2.5 px-3 font-medium">Etapa</th>
            <th className="py-2.5 px-3 font-medium">Estado</th>
            <th className="py-2.5 pl-3 font-medium">Motivo do Bloqueio</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[rgba(85,125,105,0.16)]">
          {records.map((rec) => {
            const stageLabel =
              rec.stage === 'PRE_ORDER'
                ? 'Pré-ordem'
                : rec.stage === 'BROKER_REJECTED'
                ? 'Rejeição corretora'
                : 'Pré-análise';
            const statusLabel =
              rec.availabilityStatus === 'UNKNOWN' ? 'DESCONHECIDO' : 'INDISPONÍVEL';
            const statusColor =
              rec.availabilityStatus === 'UNKNOWN' ? 'text-[#F5C451]' : 'text-[#FF4655]';

            return (
              <tr key={rec.id} className="hover:bg-[#101a16]/70 transition-colors">
                <td className={`${py} pr-3 font-mono tabular-nums text-[#82958B] whitespace-nowrap`}>
                  {new Date(rec.createdAt).toLocaleString('pt-PT', {
                    day: '2-digit',
                    month: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </td>
                <td className={`${py} px-3 font-mono font-semibold text-[#EAF7F0] whitespace-nowrap`}>
                  {rec.asset}
                  <span className="text-[10px] font-normal text-[#82958B] ml-1.5">
                    {rec.durationMinutes}m · {rec.accountMode}
                  </span>
                </td>
                <td className={`${py} px-3 font-mono whitespace-nowrap`}>
                  {rec.direction ? (
                    <span
                      className={
                        rec.direction === 'CALL'
                          ? 'text-[#00FF88] font-semibold'
                          : rec.direction === 'PUT'
                          ? 'text-[#FF4655] font-semibold'
                          : 'text-[#82958B]'
                      }
                    >
                      {rec.direction}
                    </span>
                  ) : (
                    <span className="text-[#82958B]">—</span>
                  )}
                </td>
                <td className={`${py} px-3 font-mono text-[#EAF7F0] whitespace-nowrap`}>
                  {stageLabel}
                </td>
                <td className={`${py} px-3 font-mono font-semibold whitespace-nowrap ${statusColor}`}>
                  {statusLabel}
                </td>
                <td className={`${py} pl-3 text-[#EAF7F0] min-w-[260px]`}>
                  <div className="space-y-1">
                    {rec.rejectionCategory && (
                      <span
                        className={`inline-block px-2 py-0.5 rounded border font-mono text-[10px] ${getRejectionCategoryTone(
                          rec.rejectionCategory,
                        )}`}
                      >
                        {getRejectionCategoryLabel(rec.rejectionCategory)}
                      </span>
                    )}
                    <p className="text-xs text-[#EAF7F0] leading-snug">{rec.reason}</p>
                    {rec.rawBrokerResponse && (
                      <details className="text-[10px] text-[#82958B]">
                        <summary className="cursor-pointer hover:text-[#EAF7F0] select-none font-mono">
                          Resposta original da corretora
                        </summary>
                        <pre className="mt-1 p-1.5 rounded bg-[#050807] border border-[rgba(85,125,105,0.2)] font-mono text-[10px] text-[#CFE4D8] whitespace-pre-wrap break-all max-w-md">
                          {rec.rawBrokerResponse}
                        </pre>
                      </details>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TradesTable({
  trades,
  currency,
  compact,
}: {
  trades: TradeRecord[];
  currency: string;
  compact: boolean;
}) {
  const py = compact ? 'py-2' : 'py-3';

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-[rgba(85,125,105,0.22)] text-[#82958B]">
          <tr>
            <th className="py-2.5 pr-3 font-medium">Horário</th>
            <th className="py-2.5 px-3 font-medium">Ativo</th>
            <th className="py-2.5 px-3 font-medium">Direção</th>
            <th className="py-2.5 px-3 font-medium text-right">Valor</th>
            <th className="py-2.5 px-3 font-medium text-right">Expiração</th>
            <th className="py-2.5 px-3 font-medium">Resultado</th>
            <th className="py-2.5 pl-3 font-medium text-right">Lucro / Prejuízo</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[rgba(85,125,105,0.16)]">
          {trades.map((trade) => {
            const statusLabel =
              trade.status === 'WIN'
                ? 'GANHO'
                : trade.status === 'LOSS'
                ? 'PERDA'
                : trade.status === 'EQUAL'
                ? 'EMPATE'
                : trade.status === 'REJECTED'
                ? 'REJEITADA'
                : 'EM CURSO';

            const statusColor =
              trade.status === 'WIN'
                ? 'text-[#00FF88]'
                : trade.status === 'LOSS'
                ? 'text-[#FF4655]'
                : trade.status === 'REJECTED'
                ? 'text-[#F5C451]'
                : 'text-[#82958B]';

            return (
              <tr key={trade.id} className="hover:bg-[#101a16]/70 transition-colors">
                <td className={`${py} pr-3 font-mono tabular-nums text-[#82958B] whitespace-nowrap`}>
                  {new Date(trade.openedAt).toLocaleString('pt-PT', {
                    day: '2-digit',
                    month: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </td>
                <td className={`${py} px-3 font-mono font-semibold text-[#EAF7F0] whitespace-nowrap`}>
                  {trade.asset}
                  <span className="text-[10px] font-normal text-[#82958B] ml-1.5">
                    {trade.accountMode}
                  </span>
                </td>
                <td className={`${py} px-3 font-mono font-semibold whitespace-nowrap`}>
                  <span
                    className={`inline-flex items-center gap-1 ${
                      trade.direction === 'CALL' ? 'text-[#00FF88]' : 'text-[#FF4655]'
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
                <td className={`${py} px-3 font-mono tabular-nums text-right text-[#EAF7F0] whitespace-nowrap`}>
                  {trade.amount.toFixed(2)} {currency}
                </td>
                <td className={`${py} px-3 font-mono tabular-nums text-right text-[#82958B] whitespace-nowrap`}>
                  {trade.durationMinutes} min
                </td>
                <td className={`${py} px-3`}>
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5 whitespace-nowrap">
                      <span className={`font-mono font-semibold ${statusColor}`}>{statusLabel}</span>
                      {trade.rejectionCategory && (
                        <span
                          className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${getRejectionCategoryTone(
                            trade.rejectionCategory,
                          )}`}
                        >
                          {getRejectionCategoryLabel(trade.rejectionCategory)}
                        </span>
                      )}
                    </div>
                    {trade.rejectionReason && (
                      <span
                        className="block text-[11px] text-[#82958B] max-w-[260px] truncate"
                        title={trade.rejectionReason}
                      >
                        {trade.rejectionReason}
                      </span>
                    )}
                    {trade.rawBrokerResponse && (
                      <details className="text-[10px] text-[#82958B]">
                        <summary className="cursor-pointer hover:text-[#EAF7F0] select-none font-mono">
                          Resposta original
                        </summary>
                        <pre className="mt-1 p-1.5 rounded bg-[#050807] border border-[rgba(85,125,105,0.2)] font-mono text-[10px] text-[#CFE4D8] whitespace-pre-wrap break-all max-w-xs">
                          {trade.rawBrokerResponse}
                        </pre>
                      </details>
                    )}
                  </div>
                </td>
                <td
                  className={`${py} pl-3 font-mono tabular-nums font-semibold text-right whitespace-nowrap ${
                    trade.profit > 0
                      ? 'text-[#00FF88]'
                      : trade.profit < 0
                      ? 'text-[#FF4655]'
                      : 'text-[#82958B]'
                  }`}
                >
                  {trade.profit > 0 ? '+' : ''}
                  {trade.profit.toFixed(2)} {currency}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ForexPositionsTable({
  positions,
  currency,
  compact,
  actionBusy,
  onClose,
}: {
  positions: ForexPositionRecord[];
  currency: string;
  compact: boolean;
  actionBusy: boolean;
  onClose?: (positionId: string) => void;
}) {
  const py = compact ? 'py-2' : 'py-3';
  const fmt = (v: number | null) =>
    v === null || !Number.isFinite(v) ? '—' : v < 20 ? v.toFixed(5) : v.toFixed(2);

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-[rgba(85,125,105,0.22)] text-[#82958B]">
          <tr>
            <th className="py-2.5 pr-3 font-medium">Horário</th>
            <th className="py-2.5 px-3 font-medium">Par</th>
            <th className="py-2.5 px-3 font-medium">Direção</th>
            <th className="py-2.5 px-3 font-medium">Entrada / Atual</th>
            <th className="py-2.5 px-3 font-medium">SL / TP</th>
            <th className="py-2.5 px-3 font-medium text-right">Volume</th>
            <th className="py-2.5 px-3 font-medium">Estado</th>
            <th className="py-2.5 px-3 font-medium text-right">PnL</th>
            <th className="py-2.5 pl-3 font-medium text-right">Ação</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[rgba(85,125,105,0.16)]">
          {positions.map((pos) => {
            const pnl = pos.status === 'OPEN' ? (pos.unrealizedPnl ?? 0) : pos.realizedPnl;
            const isClosed =
              pos.status === 'CLOSED_TP' ||
              pos.status === 'CLOSED_SL' ||
              pos.status === 'CLOSED_MANUAL' ||
              pos.status === 'CLOSED_AUTO';
            return (
              <tr key={pos.id} className="hover:bg-[#101a16]/70 transition-colors">
                <td className={`${py} pr-3 font-mono tabular-nums text-[#82958B] whitespace-nowrap`}>
                  {new Date(pos.openedAt).toLocaleString('pt-PT', {
                    day: '2-digit',
                    month: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </td>
                <td className={`${py} px-3 font-mono font-semibold text-[#EAF7F0] whitespace-nowrap`}>
                  {pos.asset}
                </td>
                <td className={`${py} px-3 font-mono font-semibold whitespace-nowrap`}>
                  <span className={pos.direction === 'BUY' ? 'text-[#00FF88]' : 'text-[#FF4655]'}>
                    {pos.direction}
                  </span>
                </td>
                <td className={`${py} px-3 font-mono tabular-nums text-[#EAF7F0] whitespace-nowrap`}>
                  {fmt(pos.entryPrice)} / {fmt(isClosed ? pos.closePrice : pos.currentPrice)}
                </td>
                <td className={`${py} px-3 font-mono tabular-nums whitespace-nowrap`}>
                  <span className="text-[#FF4655]">{fmt(pos.stopLoss)}</span>
                  {' / '}
                  <span className="text-[#00FF88]">{fmt(pos.takeProfit)}</span>
                </td>
                <td className={`${py} px-3 font-mono tabular-nums text-right text-[#EAF7F0] whitespace-nowrap`}>
                  {pos.volume.toFixed(2)} {currency} ({pos.leverage}x)
                </td>
                <td
                  className={`${py} px-3`}
                  title={
                    pos.rawBrokerResponse
                      ? `${pos.rejectionReason || ''}\nResposta original: ${pos.rawBrokerResponse}`
                      : pos.rejectionReason || undefined
                  }
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5 whitespace-nowrap">
                      <span
                        className={`font-mono font-semibold ${
                          pos.status === 'OPEN'
                            ? 'text-[#00FF88]'
                            : pos.status === 'REJECTED'
                              ? 'text-[#F5C451]'
                              : 'text-[#82958B]'
                        }`}
                      >
                        {pos.status === 'OPEN'
                          ? 'ABERTA'
                          : pos.status === 'REJECTED'
                            ? 'REJEITADA'
                            : pos.status === 'CLOSED_TP'
                              ? 'FECHADA (TP)'
                              : pos.status === 'CLOSED_SL'
                                ? 'FECHADA (SL)'
                                : 'FECHADA'}
                      </span>
                      {pos.rejectionCategory && (
                        <span
                          className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${getRejectionCategoryTone(
                            pos.rejectionCategory,
                          )}`}
                        >
                          {getRejectionCategoryLabel(pos.rejectionCategory)}
                        </span>
                      )}
                    </div>
                    {pos.rejectionReason && (
                      <span className="block text-[11px] text-[#82958B] max-w-[220px] truncate">
                        {pos.rejectionReason}
                      </span>
                    )}
                  </div>
                </td>
                <td
                  className={`${py} px-3 font-mono tabular-nums font-semibold text-right whitespace-nowrap ${
                    pnl > 0 ? 'text-[#00FF88]' : pnl < 0 ? 'text-[#FF4655]' : 'text-[#82958B]'
                  }`}
                >
                  {pnl > 0 ? '+' : ''}
                  {pnl.toFixed(2)} {currency}
                </td>
                <td className={`${py} pl-3 text-right whitespace-nowrap`}>
                  {pos.status === 'OPEN' && onClose ? (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => onClose(pos.id)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#FF4655]/45 bg-[#FF4655]/12 hover:bg-[#FF4655]/25 text-[#FF8A94] font-mono text-[11px]"
                    >
                      <X className="w-3 h-3" />
                      <span>Fechar</span>
                    </button>
                  ) : (
                    <span className="text-[#82958B]">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
