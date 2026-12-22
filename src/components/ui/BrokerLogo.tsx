import { memo } from 'react';
import { getBrokerLabel, getBrokerLogoUrl } from '../../../shared/market.ts';
import type { BrokerId } from '../../../shared/types.ts';

export type BrokerLogoSize = 'xs' | 'sm' | 'md' | 'lg' | 'card';

interface BrokerLogoProps {
  broker: BrokerId | undefined;
  size?: BrokerLogoSize;
  className?: string;
}

const SIZE_CLASSES: Record<BrokerLogoSize, { box: string; wideBox: string }> = {
  xs: { box: 'w-4 h-4', wideBox: 'h-4 w-7' },
  sm: { box: 'w-5 h-5', wideBox: 'h-5 w-9' },
  md: { box: 'w-6 h-6', wideBox: 'h-6 w-11' },
  lg: { box: 'w-8 h-8', wideBox: 'h-8 w-14' },
  card: { box: 'w-9 h-9', wideBox: 'h-9 w-20' },
};

/**
 * Renders the authentic logo image for each supported broker.
 * Preserves aspect ratio and ensures clean contrast on dark backgrounds.
 */
export const BrokerLogo = memo(function BrokerLogo({
  broker,
  size = 'sm',
  className = '',
}: BrokerLogoProps) {
  const resolved: BrokerId = broker ?? 'IQ_OPTION';
  const src = getBrokerLogoUrl(resolved);
  const label = getBrokerLabel(resolved);
  const dims = SIZE_CLASSES[size];

  if (resolved === 'IQ_OPTION') {
    // Crop cleanly into the orange circle so the outer checkerboard in the JPG is completely hidden.
    return (
      <span
        className={`inline-flex items-center justify-center rounded-full overflow-hidden bg-[#F26B21] shrink-0 ${dims.box} ${className}`}
        title={label}
      >
        <img
          src={src}
          alt={`Logo ${label}`}
          className="w-full h-full object-cover scale-[1.16]"
          draggable={false}
        />
      </span>
    );
  }

  if (resolved === 'POLARIUM') {
    return (
      <span
        className={`inline-flex items-center justify-center rounded-md overflow-hidden bg-black shrink-0 ${dims.box} ${className}`}
        title={label}
      >
        <img
          src={src}
          alt={`Logo ${label}`}
          className="w-full h-full object-contain"
          draggable={false}
        />
      </span>
    );
  }

  if (resolved === 'QUOTEX') {
    return (
      <span
        className={`inline-flex items-center justify-center rounded-md overflow-hidden bg-white/95 p-0.5 shrink-0 ${dims.box} ${className}`}
        title={label}
      >
        <img
          src={src}
          alt={`Logo ${label}`}
          className="w-full h-full object-contain"
          draggable={false}
        />
      </span>
    );
  }

  if (resolved === 'BULLEX') {
    return (
      <span
        className={`inline-flex items-center justify-center rounded-md overflow-hidden bg-black shrink-0 ${
          size === 'card' ? dims.wideBox : dims.box
        } ${className}`}
        title={label}
      >
        <img
          src={src}
          alt={`Logo ${label}`}
          className="w-full h-full object-contain px-0.5"
          draggable={false}
        />
      </span>
    );
  }

  if (resolved === 'EXNOVA' || resolved === 'POCKET_OPTION') {
    return (
      <span
        className={`inline-flex items-center justify-center rounded-md overflow-hidden bg-white shrink-0 ${dims.wideBox} ${className}`}
        title={label}
      >
        <img
          src={src}
          alt={`Logo ${label}`}
          className="w-full h-full object-contain p-0.5"
          draggable={false}
        />
      </span>
    );
  }

  if (resolved === 'DERIV') {
    return (
      <span
        className={`inline-flex items-center justify-center rounded-md overflow-hidden bg-white shrink-0 ${dims.wideBox} ${className}`}
        title={label}
      >
        <img
          src={src}
          alt={`Logo ${label}`}
          className="w-full h-full object-cover"
          draggable={false}
        />
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center justify-center rounded-md overflow-hidden bg-black shrink-0 ${dims.box} ${className}`}
      title={label}
    >
      <img
        src={src}
        alt={`Logo ${label}`}
        className="w-full h-full object-contain"
        draggable={false}
      />
    </span>
  );
});
