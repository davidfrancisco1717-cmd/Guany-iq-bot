import { useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import type { SessionSnapshot, TradeRecord } from '../../../shared/types.ts';
import { EmptyState, KpiCard } from '../ui/TerminalPrimitives.tsx';

export function OperationsSection({
  snapshot,
  compactTables = false,
}: {
  snapshot: SessionSnapshot;
  compactTables?: boolean;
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
          label="Modo de Conta"
          value={snapshot.accountMode}
          tone={snapshot.accountMode === 'REAL' ? 'negative' : 'positive'}
          detail={snapshot.botStatus === 'RUNNING' ? 'Robô ativo' : 'Robô parado'}
        />
      </section>

      {/* Open Operations */}
      {(filter === 'ALL' || filter === 'OPEN') && (
        <section className="bg-[#101512] border border-[#25332B] rounded-lg p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-semibold text-[#F2F7F4]">
                Operações em Andamento ({openTrades.length})
              </h2>
              <p className="text-xs text-[#8C9B92]">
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

      {/* Completed Operations */}
      {filter !== 'OPEN' && (
        <section className="bg-[#101512] border border-[#25332B] rounded-lg p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-[#F2F7F4]">
                Operações Concluídas ({filteredCompleted.length})
              </h2>
              <p className="text-xs text-[#8C9B92]">
                Exclusivamente resultados reais liquidados pela {brokerLabel}.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#161E19] border border-[#25332B] rounded-lg">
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
                      ? 'bg-[#00D68F] text-[#080B0A] font-semibold'
                      : 'text-[#8C9B92] hover:text-[#F2F7F4]'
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
        <thead className="border-b border-[#25332B] text-[#8C9B92]">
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
        <tbody className="divide-y divide-[#25332B]/70">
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
                ? 'text-[#00D68F]'
                : trade.status === 'LOSS'
                ? 'text-[#FF4D5A]'
                : trade.status === 'REJECTED'
                ? 'text-[#F5C451]'
                : 'text-[#8C9B92]';

            return (
              <tr key={trade.id} className="hover:bg-[#161E19]/70 transition-colors">
                <td className={`${py} pr-3 font-mono tabular-nums text-[#8C9B92] whitespace-nowrap`}>
                  {new Date(trade.openedAt).toLocaleString('pt-PT', {
                    day: '2-digit',
                    month: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </td>
                <td className={`${py} px-3 font-mono font-semibold text-[#F2F7F4] whitespace-nowrap`}>
                  {trade.asset}
                  <span className="text-[10px] font-normal text-[#8C9B92] ml-1.5">
                    {trade.accountMode}
                  </span>
                </td>
                <td className={`${py} px-3 font-mono font-semibold whitespace-nowrap`}>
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
                <td className={`${py} px-3 font-mono tabular-nums text-right text-[#F2F7F4] whitespace-nowrap`}>
                  {trade.amount.toFixed(2)} {currency}
                </td>
                <td className={`${py} px-3 font-mono tabular-nums text-right text-[#8C9B92] whitespace-nowrap`}>
                  {trade.durationMinutes} min
                </td>
                <td className={`${py} px-3 whitespace-nowrap`}>
                  <span className={`font-mono font-semibold ${statusColor}`}>{statusLabel}</span>
                  {trade.rejectionReason && (
                    <span
                      className="block text-[11px] text-[#8C9B92] max-w-[200px] truncate"
                      title={trade.rejectionReason}
                    >
                      {trade.rejectionReason}
                    </span>
                  )}
                </td>
                <td
                  className={`${py} pl-3 font-mono tabular-nums font-semibold text-right whitespace-nowrap ${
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
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
