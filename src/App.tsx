import { useEffect, useState } from 'react';
import type { Candle, SessionSnapshot, TradeSignalAnalysis } from '../shared/types.ts';
import { apiClient } from './api/client.ts';
import { DashboardView } from './components/DashboardView.tsx';
import { LoginView } from './components/LoginView.tsx';

export default function App() {
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);

  useEffect(() => {
    if (!snapshot?.authenticated || !apiClient.getToken()) return;

    const cleanup = apiClient.connectWebSocket(
      (nextSnapshot) => {
        setSnapshot(nextSnapshot);
      },
      (payload) => {
        const update = payload as {
          asset?: string;
          candle?: Candle;
          analysis?: TradeSignalAnalysis;
        };
        if (!update.asset || !update.candle) return;

        setSnapshot((prev) => {
          if (!prev) return prev;
          const existing = prev.chartCandles[update.asset!] || [];
          const nextList = [...existing];
          const last = nextList[nextList.length - 1];
          if (last && last.from === update.candle!.from) {
            nextList[nextList.length - 1] = update.candle!;
          } else if (!last || update.candle!.from > last.from) {
            nextList.push(update.candle!);
            if (nextList.length > 140) nextList.shift();
          }

          return {
            ...prev,
            chartCandles: {
              ...prev.chartCandles,
              [update.asset!]: nextList,
            },
            latestAnalysis: update.analysis
              ? {
                  ...prev.latestAnalysis,
                  [update.asset!]: update.analysis,
                }
              : prev.latestAnalysis,
          };
        });
      },
      () => {
        // WebSocket reconnects automatically inside apiClient
      },
    );

    return cleanup;
  }, [snapshot?.authenticated]);

  if (!snapshot) {
    return <LoginView onAuthenticated={(initial) => setSnapshot(initial)} />;
  }

  return (
    <DashboardView
      snapshot={snapshot}
      onSnapshotChange={(next) => setSnapshot(next)}
      onLoggedOut={() => setSnapshot(null)}
    />
  );
}
