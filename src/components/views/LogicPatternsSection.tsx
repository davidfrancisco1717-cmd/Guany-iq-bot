import type { SessionSnapshot } from '../../../shared/types.ts';
import {
  CommandCandleSection,
  GuanyIntelligenceEngineGrid,
  LogicaDoPrecoBrainSection,
} from '../LogicaDoPrecoBrainSection.tsx';

interface LogicPatternsSectionProps {
  snapshot: SessionSnapshot;
  onOpenRiskThresholds: () => void;
}

export function LogicPatternsSection({
  snapshot,
  onOpenRiskThresholds,
}: LogicPatternsSectionProps) {
  const activeAsset = snapshot.config.activeChartAsset;
  const activeAnalysis = snapshot.latestAnalysis[activeAsset];

  return (
    <div className="space-y-5">
      <GuanyIntelligenceEngineGrid asset={activeAsset} analysis={activeAnalysis} />

      <LogicaDoPrecoBrainSection
        asset={activeAsset}
        logic={activeAnalysis?.logicaDoPreco}
        timeframeSeconds={snapshot.config.timeframeSeconds}
        durationMinutes={snapshot.config.durationMinutes}
      />

      <CommandCandleSection
        asset={activeAsset}
        commandCandle={activeAnalysis?.commandCandle}
        timeframeSeconds={snapshot.config.timeframeSeconds}
        durationMinutes={snapshot.config.durationMinutes}
        onOpenThresholds={onOpenRiskThresholds}
      />
    </div>
  );
}
