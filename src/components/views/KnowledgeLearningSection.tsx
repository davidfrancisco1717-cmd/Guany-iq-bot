import { useState } from 'react';
import { Info, Search } from 'lucide-react';
import type { KnowledgeConceptEntry, PatternPerformanceStat } from '../../../shared/types.ts';
import { KnowledgeBaseSection, PatternPerformanceSection } from '../LogicaDoPrecoBrainSection.tsx';
import { EmptyState } from '../ui/TerminalPrimitives.tsx';

const MODULE_SHORTCUTS: Array<{ label: string; conceptId: string }> = [
  { label: 'Primeiro Registo', conceptId: 'primeiro-registo' },
  { label: 'Dupla Posição', conceptId: 'dupla-posicao' },
  { label: 'Tripla Posição', conceptId: 'tripla-posicao' },
  { label: 'Velas de Comando', conceptId: 'vela-comando' },
  { label: 'Defesas', conceptId: 'defesas' },
  { label: 'Lotes', conceptId: 'lotes-divisoes' },
  { label: 'Pressão', conceptId: 'pressao-alta-baixa' },
  { label: 'Velas de Força', conceptId: 'velas-forca' },
  { label: 'Transferência', conceptId: 'transferencia' },
  { label: 'Desinstalação', conceptId: 'desinstalacao' },
  { label: 'Liquidez dos Pavios', conceptId: 'liquidez-pavios' },
];

export function KnowledgeLearningSection({
  concepts,
  patternStats,
}: {
  concepts: KnowledgeConceptEntry[];
  patternStats?: PatternPerformanceStat[];
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedConceptId, setSelectedConceptId] = useState<string | null>(null);

  return (
    <div className="space-y-5">
      {/* Module Quick Selector & Transparency Note */}
      <section className="bg-[#101512] border border-[#25332B] rounded-lg p-4 sm:p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F2F7F4]">
              BASE DE CONHECIMENTO — A Lógica do Preço
            </h2>
            <p className="text-xs text-[#8C9B92] mt-0.5">
              Consulte as regras matemáticas, condições de validação e exemplos utilizados pelo motor de análise.
            </p>
          </div>

          <div className="relative w-full md:w-72">
            <Search className="w-4 h-4 text-[#8C9B92] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSelectedConceptId(null);
                setSearchQuery(e.target.value);
              }}
              placeholder="Pesquisar conceito ou regra..."
              className="w-full min-h-[40px] pl-9 pr-3 py-2 rounded-lg bg-[#161E19] border border-[#25332B] text-xs text-[#F2F7F4] placeholder-[#8C9B92]"
            />
          </div>
        </div>

        {/* Module Shortcuts */}
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedConceptId(null)}
            className={`px-3 py-1.5 rounded text-xs font-medium border transition-colors ${
              selectedConceptId === null
                ? 'bg-[#00D68F] text-[#080B0A] border-[#00D68F] font-semibold'
                : 'bg-[#161E19] text-[#8C9B92] border-[#25332B] hover:text-[#F2F7F4]'
            }`}
          >
            Todos os Módulos
          </button>
          {MODULE_SHORTCUTS.map((item) => (
            <button
              key={item.conceptId}
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedConceptId(item.conceptId);
              }}
              className={`px-3 py-1.5 rounded text-xs font-medium border transition-colors ${
                selectedConceptId === item.conceptId
                  ? 'bg-[#00D68F] text-[#080B0A] border-[#00D68F] font-semibold'
                  : 'bg-[#161E19] text-[#8C9B92] border-[#25332B] hover:text-[#F2F7F4]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* Honest learning scope note */}
        <div className="p-3 rounded-lg bg-[#161E19] border border-[#25332B] flex items-start gap-2.5 text-xs text-[#8C9B92]">
          <Info className="w-4 h-4 text-[#F5C451] shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            <span className="text-[#F2F7F4] font-medium">Transparência do Sistema: </span>
            As estatísticas abaixo registam o desempenho real dos padrões após liquidação na corretora. O robô não altera automaticamente a metodologia nem simula autoaprendizagem autónoma.
          </p>
        </div>
      </section>

      {concepts.length === 0 ? (
        <EmptyState
          title="Base de conhecimento a carregar"
          description="Os conceitos da metodologia A Lógica do Preço estão a ser sincronizados com o servidor."
        />
      ) : (
        <KnowledgeBaseSection
          concepts={concepts}
          searchQuery={searchQuery}
          selectedConceptId={selectedConceptId}
        />
      )}

      <PatternPerformanceSection stats={patternStats} />
    </div>
  );
}
