import { useEffect, useState } from 'react';
import type { Candle, SessionSnapshot, TradeSignalAnalysis } from '../shared/types.ts';
import { apiClient } from './api/client.ts';
import { DashboardView } from './components/DashboardView.tsx';
import { LoginView } from './components/LoginView.tsx';

export default function App() {
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [wsDisconnected, setWsDisconnected] = useState(false);
  const [restoringSession, setRestoringSession] = useState(() => {
    return Boolean(apiClient.restoreStoredToken());
  });

  useEffect(() => {
    const storedToken = apiClient.getToken();
    if (!storedToken) {
      setRestoringSession(false);
      return;
    }
    let active = true;
    apiClient
      .getState()
      .then((restored) => {
        if (active && restored?.authenticated && restored?.config) {
          setSnapshot(restored);
        }
      })
      .catch(() => {
        apiClient.clearStoredToken();
      })
      .finally(() => {
        if (active) setRestoringSession(false);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!snapshot?.authenticated || !apiClient.getToken()) return;
    let hadDisconnect = false;

    const cleanup = apiClient.connectWebSocket(
      (nextSnapshot) => {
        if (nextSnapshot && nextSnapshot.config) {
          setWsDisconnected(false);
          setSnapshot(nextSnapshot);
        }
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
        hadDisconnect = true;
        setWsDisconnected(true);
      },
      () => {
        setWsDisconnected(false);
        if (hadDisconnect) {
          hadDisconnect = false;
          void apiClient
            .getState()
            .then((fresh) => {
              if (fresh && fresh.config) setSnapshot(fresh);
            })
            .catch(() => {});
        }
      },
    );

    return cleanup;
  }, [snapshot?.authenticated]);

  if (restoringSession) {
    return (
      <div className="min-h-screen bg-[#020805] text-[#EAF7F0] flex flex-col items-center justify-center px-4">
        <div className="w-10 h-10 rounded-full border-2 border-[#00FF91]/25 border-t-[#00FF91] animate-spin mb-4" />
        <p className="font-display text-sm font-semibold tracking-wide text-[#EAF7F0]">
          GUANY IQ BOT
        </p>
        <p className="text-xs text-[#82958B] mt-1">
          A restaurar sessão autenticada no servidor...
        </p>
      </div>
    );
  }

  if (!snapshot || !snapshot.config) {
    return (
      <LoginView
        onAuthenticated={(initial) => {
          if (initial && initial.config) {
            setSnapshot(initial);
          }
        }}
      />
    );
  }

  return (
    <DashboardView
      snapshot={snapshot}
      wsDisconnected={wsDisconnected}
      onSnapshotChange={(next) => {
        if (next && next.config) {
          setSnapshot(next);
        }
      }}
      onLoggedOut={() => {
        apiClient.clearStoredToken();
        setSnapshot(null);
      }}
    />
  );
}
