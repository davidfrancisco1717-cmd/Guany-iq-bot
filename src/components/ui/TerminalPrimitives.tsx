import { useState, type ReactNode } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Clock,
} from 'lucide-react';
import type { TradeDirection } from '../../../shared/types.ts';

export function PanelCard({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`terminal-panel ${className}`}>
      {children}
    </section>
  );
}

export function KpiCard({
  label,
  value,
  detail,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  detail?: string;
  tone?: 'neutral' | 'positive' | 'negative' | 'warning';
}) {
  const valueColor =
    tone === 'positive'
      ? 'text-[#00FF88]'
      : tone === 'negative'
      ? 'text-[#FF4655]'
      : tone === 'warning'
      ? 'text-[#F5C451]'
      : 'text-[var(--theme-text-primary)]';

  return (
    <div className="terminal-panel p-3.5 sm:p-4 flex flex-col justify-between min-w-0">
      <p className="text-xs text-[var(--theme-text-secondary)] truncate">{label}</p>
      <p className={`font-mono text-lg sm:text-xl font-bold mt-1.5 tabular-nums truncate ${valueColor}`}>
        {value}
      </p>
      {detail && (
        <p className="font-mono text-[11px] text-[var(--theme-text-secondary)] mt-1 tabular-nums truncate" title={detail}>
          {detail}
        </p>
      )}
    </div>
  );
}

export function DecisionBadge({
  decision,
  size = 'md',
}: {
  decision: TradeDirection | 'AGUARDAR';
  size?: 'sm' | 'md' | 'lg';
}) {
  const styles =
    decision === 'CALL'
      ? 'bg-[#00FF88]/12 text-[#00FF88] border-[#00FF88]/40'
      : decision === 'PUT'
      ? 'bg-[#FF4655]/12 text-[#FF4655] border-[#FF4655]/40'
      : 'bg-[#F5C451]/12 text-[#F5C451] border-[#F5C451]/40';

  const sizeClass =
    size === 'lg'
      ? 'px-3.5 py-1.5 text-sm gap-2'
      : size === 'sm'
      ? 'px-2 py-0.5 text-[11px] gap-1'
      : 'px-2.5 py-1 text-xs gap-1.5';

  return (
    <span
      className={`inline-flex items-center font-mono font-semibold rounded border whitespace-nowrap shrink-0 ${styles} ${sizeClass}`}
    >
      {decision === 'CALL' && <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />}
      {decision === 'PUT' && <ArrowDownRight className="w-3.5 h-3.5 shrink-0" />}
      {decision === 'AGUARDAR' && <Clock className="w-3.5 h-3.5 shrink-0" />}
      <span>{decision}</span>
    </span>
  );
}

export function StatusIndicator({
  label,
  tone,
  live = false,
}: {
  label: string;
  tone: 'green' | 'red' | 'yellow' | 'muted';
  live?: boolean;
}) {
  const textColor =
    tone === 'green'
      ? 'text-[#00FF88]'
      : tone === 'red'
      ? 'text-[#FF4655]'
      : tone === 'yellow'
      ? 'text-[#F5C451]'
      : 'text-[var(--theme-text-secondary)]';

  const dotColor =
    tone === 'green'
      ? 'bg-[#00FF88]'
      : tone === 'red'
      ? 'bg-[#FF4655]'
      : tone === 'yellow'
      ? 'bg-[#F5C451]'
      : 'bg-[var(--theme-text-muted)]';

  return (
    <span className={`inline-flex items-center gap-2 text-xs font-medium whitespace-nowrap ${textColor}`}>
      <span
        className={`w-2 h-2 rounded-full shrink-0 ${dotColor} ${
          live ? 'shadow-[0_0_8px_rgba(0,255,136,0.75)]' : ''
        }`}
        aria-hidden="true"
      />
      <span>{label}</span>
    </span>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="bg-[var(--theme-bg-surface)]/80 border border-[var(--theme-border-muted)] rounded-xl px-5 py-7 text-center space-y-2">
      <p className="font-display text-sm font-semibold text-[var(--theme-text-primary)]">{title}</p>
      <p className="text-xs text-[var(--theme-text-secondary)] max-w-md mx-auto leading-relaxed">{description}</p>
      {action && <div className="pt-2">{action}</div>}
    </div>
  );
}

export function CollapsiblePanel({
  title,
  subtitle,
  rightSlot,
  defaultOpen = true,
  children,
}: {
  title: string;
  subtitle?: string;
  rightSlot?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className="terminal-panel overflow-hidden">
      <div className="px-4 py-3 sm:px-5 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--theme-border-muted)]">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          className="flex items-center gap-2.5 text-left min-w-0 flex-1 min-h-[38px]"
        >
          {open ? (
            <ChevronUp className="w-4 h-4 text-[var(--theme-accent-neon)] shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-[var(--theme-text-secondary)] shrink-0" />
          )}
          <div className="min-w-0">
            <h3 className="font-display text-sm font-semibold text-[var(--theme-text-primary)] truncate">
              {title}
            </h3>
            {subtitle && (
              <p className="text-xs text-[var(--theme-text-secondary)] truncate mt-0.5">{subtitle}</p>
            )}
          </div>
        </button>
        {rightSlot && <div className="flex items-center gap-2 shrink-0">{rightSlot}</div>}
      </div>
      {open && <div className="p-4 sm:p-5">{children}</div>}
    </section>
  );
}
