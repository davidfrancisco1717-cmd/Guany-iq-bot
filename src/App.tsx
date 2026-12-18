import { useCallback, useEffect, useRef, useState } from 'react';
import type { Candle, SessionSnapshot, TradeSignalAnalysis } from '../shared/types.ts';
import { apiClient } from './api/client.ts';
import { DashboardView } from './components/DashboardView.tsx';
import { LoginView } from './components/LoginView.tsx';
import { PanelErrorBoundary } from './components/ui/PanelErrorBoundary.tsx';
import { ThemeProvider } from './context/ThemeContext.tsx';

export default function App() {
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [wsDisconnected, setWsDisconnected] = useState(false);
  const [restoringSession, setRestoringSession] = useState(() => {
    return Boolean(apiClient.restoreStoredToken());
  });
  const lastStateVersionRef = useRef<number>(0);
  const lastSyncSeqRef = useRef<number>(0);
  const lastSyncSessionIdRef = useRef<string | null>(null);

  const applyAuthoritativeSnapshot = useCallback((next: SessionSnapshot | null | undefined) => {
    if (!next || !next.config) return;
    const incomingSessionId = next.syncSessionId ?? next.syncStatus?.sessionId ?? null;
    if (incomingSessionId && lastSyncSessionIdRef.current !== incomingSessionId) {
      lastSyncSessionIdRef.current = incomingSessionId;
      lastSyncSeqRef.current = 0;
      lastStateVersionRef.current = 0;
    }

    const incomingSeq = next.syncSeq ?? next.syncStatus?.seq ?? 0;
    if (
      lastSyncSeqRef.current > 0 &&
      incomingSeq > 0 &&
      incomingSeq < lastSyncSeqRef.current
    ) {
      return;
    }

    const incomingVersion =
      next.stateVersion ?? next.executionStateSnapshot?.stateVersion ?? 0;
    if (
      lastStateVersionRef.current > 0 &&
      incomingVersion > 0 &&
      incomingVersion < lastStateVersionRef.current
    ) {
      return;
    }
    if (incomingSeq > lastSyncSeqRef.current) {
      lastSyncSeqRef.current = incomingSeq;
    }
    if (incomingVersion > lastStateVersionRef.current) {
      lastStateVersionRef.current = incomingVersion;
    }
    setSnapshot(next);
  }, []);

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
          applyAuthoritativeSnapshot(restored);
        }
      })
      .catch(() => {
        lastStateVersionRef.current = 0;
        lastSyncSeqRef.current = 0;
        lastSyncSessionIdRef.current = null;
        apiClient.clearStoredToken();
      })
      .finally(() => {
        if (active) setRestoringSession(false);
      });

    return () => {
      active = false;
    };
  }, [applyAuthoritativeSnapshot]);

  useEffect(() => {
    if (!snapshot?.authenticated || !apiClient.getToken()) return;
    let active = true;
    let hadDisconnect = false;
    let lastAnalysisCommitAt = 0;

    const cleanup = apiClient.connectWebSocket(
      (nextSnapshot) => {
        if (!active) return;
        if (nextSnapshot && nextSnapshot.config) {
          setWsDisconnected(false);
          applyAuthoritativeSnapshot(nextSnapshot);
        }
      },
      (payload) => {
        if (!active) return;
        const update = payload as {
          asset?: string;
          market?: 'BINARY' | 'FOREX';
          candle?: Candle;
          analysis?: TradeSignalAnalysis;
          forexAnalysis?: SessionSnapshot['latestForexAnalysis'][string];
          internalEngineStatus?: SessionSnapshot['internalEngineStatus'];
          serverTimestampMs?: number;
          syncSessionId?: string;
        };
        if (!update.asset || (!update.analysis && !update.forexAnalysis)) return;
        if (
          update.syncSessionId &&
          lastSyncSessionIdRef.current &&
          update.syncSessionId !== lastSyncSessionIdRef.current
        ) {
          return;
        }

        const now = Date.now();
        setSnapshot((prev) => {
          if (!prev) return prev;

          if (update.market === 'FOREX' && update.forexAnalysis) {
            const displayedFx = prev.config.forexConfig?.activeForexAsset || null;
            if (displayedFx && update.asset !== displayedFx) {
              return prev;
            }
            const existingFx = prev.latestForexAnalysis[update.asset!];
            const nextFx = update.forexAnalysis;
            const scoreChanged =
              existingFx?.technicalScore !== nextFx.technicalScore ||
              existingFx?.scoreEvaluation?.status !== nextFx.scoreEvaluation?.status ||
              existingFx?.direction !== nextFx.direction ||
              existingFx?.scoreEvaluation?.closedCandleTime !==
                nextFx.scoreEvaluation?.closedCandleTime;
            if (!scoreChanged && now - lastAnalysisCommitAt < 250) {
              return prev;
            }
            lastAnalysisCommitAt = now;
            return {
              ...prev,
              serverTimestampMs: update.serverTimestampMs ?? prev.serverTimestampMs,
              latestForexAnalysis: {
                ...prev.latestForexAnalysis,
                [update.asset!]: nextFx,
              },
            };
          }

          if (!update.analysis) return prev;
          const displayedAsset =
            prev.diagnostics?.autoSelectedAsset ||
            prev.currentlyAnalyzingAsset ||
            prev.config.activeChartAsset ||
            null;
          if (displayedAsset && update.asset !== displayedAsset) {
            return prev;
          }

          const existingAnalysis = prev.latestAnalysis[update.asset!];
          const nextAnalysis = update.analysis;
          const unchangedWithinThrottle =
            existingAnalysis &&
            existingAnalysis.direction === nextAnalysis.direction &&
            existingAnalysis.technicalScore === nextAnalysis.technicalScore &&
            existingAnalysis.scoreEvaluation?.status === nextAnalysis.scoreEvaluation?.status &&
            existingAnalysis.scoreEvaluation?.stageLabel ===
              nextAnalysis.scoreEvaluation?.stageLabel &&
            existingAnalysis.confirmedModules?.length ===
              nextAnalysis.confirmedModules?.length &&
            existingAnalysis.conflictingModules?.length ===
              nextAnalysis.conflictingModules?.length &&
            existingAnalysis.closedCandleTime === nextAnalysis.closedCandleTime &&
            now - lastAnalysisCommitAt < 250;

          if (unchangedWithinThrottle) {
            return prev;
          }

          lastAnalysisCommitAt = now;
          const prevSeries = prev.chartCandles[update.asset!] ?? [];
          let nextSeries = prevSeries;
          if (update.candle && prevSeries.length > 0) {
            const last = prevSeries[prevSeries.length - 1];
            if (last.from === update.candle.from) {
              nextSeries = [...prevSeries.slice(0, -1), update.candle];
            } else if (update.candle.from > last.from) {
              nextSeries = [...prevSeries, update.candle].slice(-120);
            }
          }

          return {
            ...prev,
            serverTimestampMs: update.serverTimestampMs ?? prev.serverTimestampMs,
            chartCandles:
              nextSeries !== prevSeries
                ? { ...prev.chartCandles, [update.asset!]: nextSeries }
                : prev.chartCandles,
            latestAnalysis: {
              ...prev.latestAnalysis,
              [update.asset!]: nextAnalysis,
            },
            internalEngineStatus:
              update.internalEngineStatus ?? prev.internalEngineStatus,
          };
        });
      },
      () => {
        if (!active) return;
        hadDisconnect = true;
        setWsDisconnected(true);
      },
      () => {
        if (!active) return;
        setWsDisconnected(false);
        if (hadDisconnect) {
          hadDisconnect = false;
        }
        void apiClient
          .getState()
          .then((fresh) => {
            if (active && fresh && fresh.config) {
              applyAuthoritativeSnapshot(fresh);
            }
          })
          .catch(() => {});
      },
    );

    return () => {
      active = false;
      cleanup();
    };
  }, [snapshot?.authenticated, applyAuthoritativeSnapshot]);

  const handleSnapshotChange = useCallback(
    (next: SessionSnapshot) => {
      applyAuthoritativeSnapshot(next);
    },
    [applyAuthoritativeSnapshot],
  );

  const handleLoggedOut = useCallback(() => {
    lastStateVersionRef.current = 0;
    lastSyncSeqRef.current = 0;
    lastSyncSessionIdRef.current = null;
    apiClient.clearStoredToken();
    setSnapshot(null);
  }, []);

  return (
    <ThemeProvider activeBroker={snapshot?.broker}>
      {restoringSession ? (
        <div className="min-h-screen bg-[var(--theme-bg-canvas)] text-[var(--theme-text-primary)] flex flex-col items-center justify-center px-4">
          <div className="w-10 h-10 rounded-full border-2 border-[var(--theme-accent-border)] border-t-[var(--theme-accent-primary)] animate-spin mb-4" />
          <p className="font-display text-sm font-semibold tracking-wide text-[var(--theme-text-primary)]">
            GUANY IQ BOT
          </p>
          <p className="text-xs text-[var(--theme-text-secondary)] mt-1">
            A restaurar sessão autenticada no servidor...
          </p>
        </div>
      ) : !snapshot || !snapshot.config ? (
        <PanelErrorBoundary label="Autenticação">
          <LoginView
            onAuthenticated={(initial) => {
              lastStateVersionRef.current = 0;
              lastSyncSeqRef.current = 0;
              lastSyncSessionIdRef.current = null;
              applyAuthoritativeSnapshot(initial);
            }}
          />
        </PanelErrorBoundary>
      ) : (
        <PanelErrorBoundary label="Terminal Principal">
          <DashboardView
            snapshot={snapshot}
            wsDisconnected={wsDisconnected}
            onSnapshotChange={handleSnapshotChange}
            onLoggedOut={handleLoggedOut}
          />
        </PanelErrorBoundary>
      )}
    </ThemeProvider>
  );
}

