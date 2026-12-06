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
    <section
      className={`bg-[#101512] border border-[#25332B] rounded-lg ${className}`}
    >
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
      ? 'text-[#00D68F]'
      : tone === 'negative'
      ? 'text-[#FF4D5A]'
      : tone === 'warning'
      ? 'text-[#F5C451]'
      : 'text-[#F2F7F4]';

  return (
    <div className="bg-[#101512] border border-[#25332B] rounded-lg p-3.5 sm:p-4 flex flex-col justify-between min-w-0">
      <p className="text-xs text-[#8C9B92] truncate">{label}</p>
      <p className={`font-mono text-lg sm:text-xl font-bold mt-1.5 tabular-nums truncate ${valueColor}`}>
        {value}
      </p>
      {detail && (
        <p className="font-mono text-[11px] text-[#8C9B92] mt-1 tabular-nums truncate" title={detail}>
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
      ? 'bg-[#00D68F]/12 text-[#00D68F] border-[#00D68F]/40'
      : decision === 'PUT'
      ? 'bg-[#FF4D5A]/12 text-[#FF4D5A] border-[#FF4D5A]/40'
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
      ? 'text-[#00D68F]'
      : tone === 'red'
      ? 'text-[#FF4D5A]'
      : tone === 'yellow'
      ? 'text-[#F5C451]'
      : 'text-[#8C9B92]';

  const dotColor =
    tone === 'green'
      ? 'bg-[#00D68F]'
      : tone === 'red'
      ? 'bg-[#FF4D5A]'
      : tone === 'yellow'
      ? 'bg-[#F5C451]'
      : 'bg-[#8C9B92]';

  return (
    <span className={`inline-flex items-center gap-2 text-xs font-medium whitespace-nowrap ${textColor}`}>
      <span
        className={`w-2 h-2 rounded-full shrink-0 ${dotColor} ${
          live ? 'shadow-[0_0_8px_rgba(0,214,143,0.75)]' : ''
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
    <div className="bg-[#161E19]/60 border border-[#25332B] rounded-lg px-5 py-8 text-center space-y-2.5">
      <p className="font-display text-sm font-semibold text-[#F2F7F4]">{title}</p>
      <p className="text-xs text-[#8C9B92] max-w-md mx-auto leading-relaxed">{description}</p>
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
    <section className="bg-[#101512] border border-[#25332B] rounded-lg overflow-hidden">
      <div className="px-4 py-3.5 sm:px-5 flex flex-wrap items-center justify-between gap-3 border-b border-[#25332B]/80">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          className="flex items-center gap-3 text-left min-w-0 flex-1 min-h-[40px]"
        >
          {open ? (
            <ChevronUp className="w-4 h-4 text-[#8C9B92] shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-[#8C9B92] shrink-0" />
          )}
          <div className="min-w-0">
            <h3 className="font-display text-sm sm:text-base font-semibold text-[#F2F7F4] truncate">
              {title}
            </h3>
            {subtitle && (
              <p className="text-xs text-[#8C9B92] truncate mt-0.5">{subtitle}</p>
            )}
          </div>
        </button>
        {rightSlot && <div className="flex items-center gap-2 shrink-0">{rightSlot}</div>}
      </div>
      {open && <div className="p-4 sm:p-5">{children}</div>}
    </section>
  );
}
