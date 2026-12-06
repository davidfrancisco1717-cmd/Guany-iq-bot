import { useMemo, useState } from 'react';
import { Check, RefreshCw, Search } from 'lucide-react';
import type { AssetMarketInfo, SessionSnapshot } from '../../../shared/types.ts';
import { DecisionBadge, EmptyState } from '../ui/TerminalPrimitives.tsx';

interface MarketSectionProps {
  snapshot: SessionSnapshot;
  onToggleAsset: (assetName: string) => void;
  onOpenAssetInChart: (assetName: string) => void;
  onAnalyzeAsset: (assetName: string) => void;
}

export function MarketSection({
  snapshot,
  onToggleAsset,
  onOpenAssetInChart,
  onAnalyzeAsset,
}: MarketSectionProps) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'ALL' | AssetMarketInfo['category']>('ALL');

  const brokerLabel = snapshot.broker === 'QUOTEX' ? 'Quotex' : 'IQ Option';

  const filteredAssets = useMemo(() => {
    return snapshot.availableAssets.filter((asset) => {
      if (category !== 'ALL' && asset.category !== category) return false;
      if (search.trim() && !asset.name.toLowerCase().includes(search.trim().toLowerCase())) {
        return false;
      }
      return true;
    });
  }, [snapshot.availableAssets, category, search]);

  const analysisList = Object.values(snapshot.latestAnalysis);

  return (
    <div className="space-y-5">
      {/* Asset Watchlist & Payout Matrix */}
      <section className="bg-[#101512] border border-[#25332B] rounded-lg p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F2F7F4]">
              Ativos Financeiros ({brokerLabel})
            </h2>
            <p className="text-xs text-[#8C9B92] mt-0.5">
              Estado de abertura e payout em tempo real. Ative os ativos que o robô deve acompanhar.
            </p>
          </div>
          <span className="font-mono text-xs text-[#00D68F] tabular-nums">
            {snapshot.config.selectedAssets.length} selecionados
          </span>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-[#8C9B92] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Pesquisar ativo (ex: EURUSD, OTC, BTC)..."
              className="w-full min-h-[40px] pl-9 pr-3 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-xs text-[#F2F7F4] placeholder-[#8C9B92]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#161E19] border border-[#25332B] rounded-lg">
            {(
              [
                ['ALL', 'Todos'],
                ['FOREX', 'Forex'],
                ['OTC', 'OTC'],
                ['CRYPTO', 'Cripto'],
                ['COMMODITIES', 'Matérias'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setCategory(key)}
                className={`px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                  category === key
                    ? 'bg-[#00D68F] text-[#080B0A] font-semibold'
                    : 'text-[#8C9B92] hover:text-[#F2F7F4]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filteredAssets.length === 0 ? (
          <EmptyState
            title="Nenhum ativo encontrado"
            description="Ajuste os filtros ou aguarde a sincronização de instrumentos da corretora."
          />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2.5">
            {filteredAssets.map((asset) => {
              const selected = snapshot.config.selectedAssets.includes(asset.name);
              const isChartActive = snapshot.config.activeChartAsset === asset.name;
              return (
                <div
                  key={asset.name}
                  className={`p-3 rounded-lg border transition-colors flex flex-col justify-between gap-2.5 ${
                    selected
                      ? 'bg-[#161E19] border-[#00D68F]/50'
                      : 'bg-[#080B0A] border-[#25332B]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-mono text-xs font-bold text-[#F2F7F4] block truncate">
                        {asset.name}
                      </span>
                      <span className="text-[11px] text-[#8C9B92]">
                        {asset.category} ·{' '}
                        <span className={asset.isOpen ? 'text-[#00D68F]' : 'text-[#8C9B92]'}>
                          {asset.isOpen ? 'Aberto' : 'Fechado'}
                        </span>
                      </span>
                    </div>
                    <span className="font-mono text-xs font-semibold text-[#F2F7F4] tabular-nums shrink-0">
                      {asset.payoutPercent !== null ? `${asset.payoutPercent}%` : '—'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 pt-1 border-t border-[#25332B]/70">
                    <button
                      type="button"
                      onClick={() => onToggleAsset(asset.name)}
                      className={`flex-1 min-h-[34px] px-2.5 py-1 rounded text-[11px] font-medium flex items-center justify-center gap-1 transition-colors ${
                        selected
                          ? 'bg-[#00D68F]/15 text-[#00D68F] border border-[#00D68F]/40'
                          : 'bg-[#101512] text-[#8C9B92] border border-[#25332B] hover:text-[#F2F7F4]'
                      }`}
                    >
                      {selected && <Check className="w-3 h-3" />}
                      <span>{selected ? 'Ativo no Robô' : 'Selecionar'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenAssetInChart(asset.name)}
                      className={`min-h-[34px] px-2.5 py-1 rounded text-[11px] font-medium border transition-colors ${
                        isChartActive
                          ? 'border-[#00D68F] text-[#00D68F]'
                          : 'border-[#25332B] text-[#8C9B92] hover:text-[#F2F7F4]'
                      }`}
                    >
                      Gráfico
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Multi-Asset Live Readings Table */}
      <section className="bg-[#101512] border border-[#25332B] rounded-lg p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-[#F2F7F4]">
              Leitura Técnica Multi-Ativo
            </h3>
            <p className="text-xs text-[#8C9B92]">
              Estado mais recente calculado a partir das velas reais de cada ativo analisado.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onAnalyzeAsset(snapshot.config.activeChartAsset)}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#25332B] bg-[#161E19] hover:border-[#00D68F] text-xs font-medium text-[#F2F7F4] flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#00D68F]" />
            <span>Analisar {snapshot.config.activeChartAsset}</span>
          </button>
        </div>

        {analysisList.length === 0 ? (
          <EmptyState
            title="Sem leituras multi-ativo disponíveis"
            description="Inicie o robô ou solicite a atualização do ativo para visualizar as leituras reais de mercado."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#25332B] text-[#8C9B92]">
                <tr>
                  <th className="py-2.5 pr-3 font-medium">Ativo</th>
                  <th className="py-2.5 px-3 font-medium text-right">Preço</th>
                  <th className="py-2.5 px-3 font-medium">Ciclo / Estrutura</th>
                  <th className="py-2.5 px-3 font-medium">Volatilidade</th>
                  <th className="py-2.5 px-3 font-medium">Decisão</th>
                  <th className="py-2.5 px-3 font-medium text-right">Confluência</th>
                  <th className="py-2.5 pl-3 font-medium">Motivo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#25332B]/70">
                {analysisList.map((item) => (
                  <tr key={item.asset} className="hover:bg-[#161E19]/70 transition-colors">
                    <td className="py-2.5 pr-3 font-mono font-semibold text-[#F2F7F4] whitespace-nowrap">
                      {item.asset}
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#F2F7F4]">
                      {item.entryPrice.toFixed(item.entryPrice < 5 ? 5 : 2)}
                    </td>
                    <td className="py-2.5 px-3 text-[#8C9B92] whitespace-nowrap">
                      {item.logicaDoPreco?.marketCycleLabel || item.priceAction.marketState}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[#F2F7F4] whitespace-nowrap">
                      {item.indicators.volatilityState}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <DecisionBadge decision={item.direction} size="sm" />
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#F2F7F4]">
                      {item.confidenceScore}/100
                    </td>
                    <td
                      className="py-2.5 pl-3 text-[#8C9B92] max-w-xs truncate"
                      title={item.priceAction.explanation.decisionSummary}
                    >
                      {item.priceAction.explanation.decisionSummary}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
