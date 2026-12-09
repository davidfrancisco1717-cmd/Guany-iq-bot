import { useMemo, useState } from 'react';
import { Check, RefreshCw, Search } from 'lucide-react';
import type { AssetMarketInfo, SessionSnapshot, TradingEngineMode } from '../../../shared/types.ts';
import { DecisionBadge, EmptyState } from '../ui/TerminalPrimitives.tsx';

interface MarketSectionProps {
  snapshot: SessionSnapshot;
  onToggleAsset: (assetName: string) => void;
  onToggleForexAsset?: (assetName: string) => void;
  onOpenAssetInChart: (assetName: string) => void;
  onSelectForexPair?: (assetName: string) => void;
  onAnalyzeAsset: (assetName: string, engine?: TradingEngineMode) => void;
}

export function MarketSection({
  snapshot,
  onToggleAsset,
  onToggleForexAsset,
  onOpenAssetInChart,
  onSelectForexPair,
  onAnalyzeAsset,
}: MarketSectionProps) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'ALL' | AssetMarketInfo['category'] | 'CFD_ONLY'>('ALL');

  const brokerLabel = snapshot.broker === 'QUOTEX' ? 'Quotex' : 'IQ Option';
  const selectedForex = snapshot.config.forexConfig?.selectedForexAssets ?? [];

  const filteredAssets = useMemo(() => {
    return snapshot.availableAssets.filter((asset) => {
      if (category === 'CFD_ONLY') {
        if (!(asset.cfdSupported === true && asset.cfdAvailabilityStatus === 'AVAILABLE')) return false;
      } else if (category !== 'ALL' && asset.category !== category) {
        return false;
      }
      if (search.trim() && !asset.name.toLowerCase().includes(search.trim().toLowerCase())) {
        return false;
      }
      return true;
    });
  }, [snapshot.availableAssets, category, search]);

  const analysisList = Object.values(snapshot.latestAnalysis);

  const availabilityCounts = useMemo(() => {
    let available = 0;
    let digitalAvailable = 0;
    let unavailable = 0;
    let unknown = 0;
    let cfdAvailable = 0;
    for (const a of snapshot.availableAssets) {
      if (a.availabilityStatus === 'AVAILABLE') available += 1;
      else if (a.availabilityStatus === 'UNAVAILABLE') unavailable += 1;
      else unknown += 1;

      if (a.digitalOpen === true) digitalAvailable += 1;
      if (a.cfdSupported === true && a.cfdAvailabilityStatus === 'AVAILABLE') {
        cfdAvailable += 1;
      }
    }
    return { available, digitalAvailable, unavailable, unknown, cfdAvailable };
  }, [snapshot.availableAssets]);

  return (
    <div className="space-y-5">
      {/* Asset Watchlist & Binary/CFD Capability Matrix */}
      <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#EAF7F0]">
              Ativos Financeiros ({brokerLabel})
            </h2>
            <p className="text-xs text-[#82958B] mt-0.5">
              Suporte separado e validado em tempo real para Turbo, Binárias, Digital Options e Forex CFD.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 font-mono text-xs tabular-nums">
            <span className="text-[#00FF88]">{availabilityCounts.available} Binárias</span>
            <span className="text-[#00FF88]">{availabilityCounts.digitalAvailable} Digital</span>
            <span className={availabilityCounts.cfdAvailable > 0 ? 'text-[#00FF88]' : 'text-[#F5C451]'}>
              {availabilityCounts.cfdAvailable} Forex CFD
            </span>
            <span className="text-[#FF4655]">{availabilityCounts.unavailable} indisponíveis</span>
            {availabilityCounts.unknown > 0 && (
              <span className="text-[#F5C451]">{availabilityCounts.unknown} desconhecidos</span>
            )}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-[#82958B] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Pesquisar ativo (ex: EURUSD, OTC, BTC)..."
              className="w-full min-h-[40px] pl-9 pr-3 py-2 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] text-xs text-[#EAF7F0] placeholder-[#82958B]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#101a16] border border-[rgba(85,125,105,0.22)] rounded-lg">
            {(
              [
                ['ALL', 'Todos'],
                ['FOREX', 'Forex'],
                ['CFD_ONLY', 'CFD Ativos'],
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
                    ? 'bg-[#00FF88] text-[#050807] font-semibold'
                    : 'text-[#82958B] hover:text-[#EAF7F0]'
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
              const selectedBinary = snapshot.config.selectedAssets.includes(asset.name);
              const selectedCfd = selectedForex.includes(asset.name);
              const isChartActive = snapshot.config.activeChartAsset === asset.name;
              const binaryStatus = asset.availabilityStatus ?? (asset.isOpen ? 'AVAILABLE' : 'UNKNOWN');
              const binaryLabel =
                binaryStatus === 'AVAILABLE'
                  ? 'Disponível'
                  : binaryStatus === 'UNAVAILABLE'
                    ? 'Indisponível'
                    : 'Desconhecido';
              const binaryTone =
                binaryStatus === 'AVAILABLE'
                  ? 'text-[#00FF88]'
                  : binaryStatus === 'UNAVAILABLE'
                    ? 'text-[#FF4655]'
                    : 'text-[#F5C451]';

              const cfdAvailable =
                asset.cfdSupported === true && asset.cfdAvailabilityStatus === 'AVAILABLE';
              const cfdLabel = cfdAvailable
                ? 'CFD Ativo'
                : snapshot.broker === 'QUOTEX'
                  ? 'Não suportado'
                  : asset.cfdAvailabilityStatus === 'UNAVAILABLE'
                    ? 'CFD Indisponível'
                    : 'CFD Desconhecido';
              const cfdTone = cfdAvailable
                ? 'text-[#00FF88]'
                : asset.cfdAvailabilityStatus === 'UNKNOWN'
                  ? 'text-[#F5C451]'
                  : 'text-[#82958B]';

              return (
                <div
                  key={asset.name}
                  className={`p-3 rounded-lg border transition-colors flex flex-col justify-between gap-2.5 ${
                    selectedBinary || (cfdAvailable && selectedCfd)
                      ? 'bg-[#101a16] border-[#00f5a0]/45'
                      : 'bg-[#050807]/70 border-[rgba(85,125,105,0.22)]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <span className="font-mono text-xs font-bold text-[#EAF7F0] block truncate">
                        {asset.name}
                      </span>
                      <span className="block text-[11px] text-[#82958B]">
                        Opções:{' '}
                        <span className={binaryTone} title={asset.availabilityReason}>
                          {binaryLabel}
                        </span>
                      </span>
                      <div className="flex flex-wrap items-center gap-1 text-[10px] font-mono">
                        {asset.turboOpen && (
                          <span className="px-1.5 py-0.5 rounded bg-[#00FF88]/10 text-[#00FF88]">TURBO</span>
                        )}
                        {asset.binaryOpen && (
                          <span className="px-1.5 py-0.5 rounded bg-[#00FF88]/10 text-[#00FF88]">BIN</span>
                        )}
                        {asset.digitalOpen && (
                          <span className="px-1.5 py-0.5 rounded bg-[#00FF88]/12 text-[#00FF88]">DIGITAL</span>
                        )}
                        {(asset.otc || asset.category === 'OTC') && (
                          <span className="px-1.5 py-0.5 rounded bg-[#F5C451]/12 text-[#F5C451]">OTC</span>
                        )}
                      </div>
                      <span className="block text-[11px] text-[#82958B]">
                        Forex CFD:{' '}
                        <span className={cfdTone} title={asset.cfdReason}>
                          {cfdLabel}
                        </span>
                      </span>
                    </div>
                    <span className="font-mono text-xs font-semibold text-[#EAF7F0] tabular-nums shrink-0">
                      {asset.payoutPercent !== null ? `${asset.payoutPercent}%` : '—'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[rgba(85,125,105,0.18)]">
                    <button
                      type="button"
                      onClick={() => onToggleAsset(asset.name)}
                      className={`flex-1 min-h-[32px] px-2 py-1 rounded text-[11px] font-medium flex items-center justify-center gap-1 transition-colors ${
                        selectedBinary
                          ? 'bg-[#00FF88]/12 text-[#00FF88] border border-[#00f5a0]/40'
                          : 'bg-[#0a100e] text-[#82958B] border border-[rgba(85,125,105,0.22)] hover:text-[#EAF7F0]'
                      }`}
                    >
                      {selectedBinary && <Check className="w-3 h-3" />}
                      <span>{selectedBinary ? 'Binárias' : '+ Binárias'}</span>
                    </button>

                    {cfdAvailable && onToggleForexAsset && (
                      <button
                        type="button"
                        onClick={() => onToggleForexAsset(asset.name)}
                        className={`flex-1 min-h-[32px] px-2 py-1 rounded text-[11px] font-medium flex items-center justify-center gap-1 transition-colors ${
                          selectedCfd
                            ? 'bg-[#00FF88]/12 text-[#00FF88] border border-[#00f5a0]/40'
                            : 'bg-[#0a100e] text-[#82958B] border border-[rgba(85,125,105,0.22)] hover:text-[#EAF7F0]'
                        }`}
                      >
                        {selectedCfd && <Check className="w-3 h-3" />}
                        <span>{selectedCfd ? 'CFD' : '+ CFD'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        cfdAvailable && onSelectForexPair
                          ? onSelectForexPair(asset.name)
                          : onOpenAssetInChart(asset.name)
                      }
                      className={`min-h-[32px] px-2.5 py-1 rounded text-[11px] font-medium border transition-colors ${
                        isChartActive
                          ? 'border-[#00f5a0] text-[#00FF88]'
                          : 'border-[rgba(85,125,105,0.22)] text-[#82958B] hover:text-[#EAF7F0]'
                      }`}
                    >
                      Abrir
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Multi-Asset Live Readings Table */}
      <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-[#EAF7F0]">
              Leitura Técnica Multi-Ativo
            </h3>
            <p className="text-xs text-[#82958B]">
              Estado mais recente calculado a partir das velas reais de cada ativo analisado.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onAnalyzeAsset(snapshot.config.activeChartAsset, 'BINARY')}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[rgba(85,125,105,0.22)] bg-[#101a16] hover:border-[#00f5a0] text-xs font-medium text-[#EAF7F0] flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#00FF88]" />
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
              <thead className="border-b border-[rgba(85,125,105,0.22)] text-[#82958B]">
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
              <tbody className="divide-y divide-[rgba(85,125,105,0.16)]">
                {analysisList.map((item) => (
                  <tr key={item.asset} className="hover:bg-[#101a16]/70 transition-colors">
                    <td className="py-2.5 pr-3 font-mono font-semibold text-[#EAF7F0] whitespace-nowrap">
                      {item.asset}
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#EAF7F0]">
                      {item.entryPrice.toFixed(item.entryPrice < 5 ? 5 : 2)}
                    </td>
                    <td className="py-2.5 px-3 text-[#82958B] whitespace-nowrap">
                      {item.logicaDoPreco?.marketCycleLabel || item.priceAction.marketState}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[#EAF7F0] whitespace-nowrap">
                      {item.indicators.volatilityState}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <DecisionBadge decision={item.direction} size="sm" />
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#EAF7F0]">
                      {item.confidenceScore}/100
                    </td>
                    <td
                      className="py-2.5 pl-3 text-[#82958B] max-w-xs truncate"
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
