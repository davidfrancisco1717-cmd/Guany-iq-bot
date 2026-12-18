import { memo } from 'react';
import type { BotStatus } from '../../../shared/types.ts';
import { useBrokerTheme } from '../../context/ThemeContext.tsx';

interface GuanyBotAvatarProps {
  status: BotStatus;
  className?: string;
}

export const GuanyBotAvatar = memo(function GuanyBotAvatar({
  status,
  className = 'w-16 h-16 sm:w-20 sm:h-20',
}: GuanyBotAvatarProps) {
  const { theme } = useBrokerTheme();
  const isRunning = status === 'RUNNING';
  const isEmergency = status === 'EMERGENCY_STOP';
  const isPaused = status === 'PAUSED';

  const accent = isEmergency
    ? '#FF4655'
    : isPaused
      ? '#F5C451'
      : isRunning
        ? theme.accentNeon
        : theme.accent;

  return (
    <div
      className={`relative shrink-0 select-none ${className}`}
      style={{ contain: 'layout paint' }}
      aria-hidden="true"
    >
      {/* Ambient radial halo (static, zero GPU blur filter) */}
      <div
        className="absolute inset-0 rounded-full"
        style={{
          background: `radial-gradient(circle, ${accent}24 0%, ${accent}0a 56%, transparent 74%)`,
        }}
      />

      {/* Isolated outer HUD rotating ring in its own lightweight SVG (no SVG filters) */}
      <div className={`absolute inset-0 ${isRunning ? 'guany-hud-spin' : ''}`}>
        <svg viewBox="0 0 180 180" fill="none" xmlns="http://www.w3.org/2000/svg" className="w-full h-full">
          <circle
            cx="90"
            cy="90"
            r="82"
            stroke={accent}
            strokeWidth="3.5"
            strokeOpacity={isRunning ? '0.88' : '0.4'}
            strokeDasharray="68 18 36 16 84 22"
            strokeLinecap="round"
          />
          <circle
            cx="90"
            cy="90"
            r="73"
            stroke={accent}
            strokeWidth="1.5"
            strokeOpacity={isRunning ? '0.45' : '0.2'}
            strokeDasharray="24 14 48 18"
          />
        </svg>
      </div>

      {/* Static robot helmet SVG (zero feGaussianBlur filters, dual-stroke crisp visor glow) */}
      <svg
        viewBox="0 0 180 180"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="relative z-10 w-full h-full"
      >
        <defs>
          <linearGradient id={`guany-helm-shell-${theme.id}`} x1="45" y1="28" x2="135" y2="152" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={theme.bgElevated} />
            <stop offset="50%" stopColor={theme.bgPanel} />
            <stop offset="100%" stopColor={theme.bgCanvas} />
          </linearGradient>
          <linearGradient id={`guany-visor-glow-${theme.id}`} x1="58" y1="84" x2="122" y2="96" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={accent} stopOpacity="0.95" />
            <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.88" />
            <stop offset="100%" stopColor={accent} stopOpacity="0.95" />
          </linearGradient>
        </defs>

        {/* Inner Dark Shield Disc */}
        <circle cx="90" cy="90" r="65" fill={theme.bgCanvas} stroke={accent} strokeOpacity="0.28" strokeWidth="1" />

        {/* Shoulders / Neck armor */}
        <path
          d="M42 146C47 129 63 120 90 120C117 120 133 129 138 146C125 153 108 156 90 156C72 156 55 153 42 146Z"
          fill={theme.bgSurface}
          stroke={accent}
          strokeOpacity="0.4"
          strokeWidth="1.2"
        />
        <path d="M74 121L78 134H102L106 121" stroke={accent} strokeOpacity="0.55" strokeWidth="1.2" />

        {/* Robotic Helmet Shell */}
        <path
          d="M54 78C54 52 70 36 90 36C110 36 126 52 126 78V96C126 113 111 128 90 128C69 128 54 113 54 96V78Z"
          fill={`url(#guany-helm-shell-${theme.id})`}
          stroke={accent}
          strokeOpacity="0.55"
          strokeWidth="1.4"
        />

        {/* Helmet Crown Ridge */}
        <path d="M77 38L82 62H98L103 38" stroke={accent} strokeOpacity="0.35" strokeWidth="1.2" />
        <text
          x="90"
          y="71"
          textAnchor="middle"
          fill={accent}
          fillOpacity="0.85"
          fontSize="7.5"
          fontWeight="700"
          letterSpacing="1.6"
          fontFamily="monospace"
        >
          GUANY
        </text>

        {/* Ear Audio Modules */}
        <rect x="46" y="75" width="9" height="26" rx="3" fill={theme.bgElevated} stroke={accent} strokeOpacity="0.55" strokeWidth="1.2" />
        <rect x="125" y="75" width="9" height="26" rx="3" fill={theme.bgElevated} stroke={accent} strokeOpacity="0.55" strokeWidth="1.2" />

        {/* Visor Housing */}
        <path
          d="M60 79L76 76H104L120 79L116 99L102 104H78L64 99L60 79Z"
          fill={theme.bgCanvas}
          stroke={accent}
          strokeOpacity="0.45"
          strokeWidth="1"
        />

        {/* Soft under-glow layer replacing SVG feGaussianBlur */}
        <path
          d="M65 85L86 88L84 93L67 91L65 85Z"
          fill={accent}
          fillOpacity="0.28"
          stroke={accent}
          strokeOpacity="0.32"
          strokeWidth="3.5"
          strokeLinejoin="round"
        />
        <path
          d="M115 85L94 88L96 93L113 91L115 85Z"
          fill={accent}
          fillOpacity="0.28"
          stroke={accent}
          strokeOpacity="0.32"
          strokeWidth="3.5"
          strokeLinejoin="round"
        />

        {/* Crisp Cyber Visor Eyes */}
        <path d="M65 85L86 88L84 93L67 91L65 85Z" fill={`url(#guany-visor-glow-${theme.id})`} />
        <path d="M115 85L94 88L96 93L113 91L115 85Z" fill={`url(#guany-visor-glow-${theme.id})`} />

        {/* Chin Plate Accent */}
        <path d="M75 112H105L99 122H81L75 112Z" fill={theme.bgSurface} stroke={accent} strokeOpacity="0.45" strokeWidth="1" />
      </svg>
    </div>
  );
});
