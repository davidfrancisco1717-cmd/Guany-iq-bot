import type { BotStatus } from '../../../shared/types.ts';

interface GuanyBotAvatarProps {
  status: BotStatus;
}

export function GuanyBotAvatar({ status }: GuanyBotAvatarProps) {
  const isRunning = status === 'RUNNING';
  const isEmergency = status === 'EMERGENCY_STOP';
  const isPaused = status === 'PAUSED';

  const accent = isEmergency
    ? '#FF4655'
    : isPaused
      ? '#F5C451'
      : isRunning
        ? '#00FF91'
        : '#5C7769';

  return (
    <div className="relative w-28 h-28 sm:w-36 sm:h-36 shrink-0 select-none" aria-hidden="true">
      {/* Ambient radial halo */}
      <div
        className="absolute inset-0 rounded-full transition-opacity duration-300"
        style={{
          background: `radial-gradient(circle, ${accent}2b 0%, ${accent}0d 55%, transparent 74%)`,
        }}
      />

      <svg viewBox="0 0 180 180" fill="none" xmlns="http://www.w3.org/2000/svg" className="w-full h-full">
        <defs>
          <linearGradient id="guany-helm-shell" x1="45" y1="28" x2="135" y2="152" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#1c2a23" />
            <stop offset="50%" stopColor="#0b1510" />
            <stop offset="100%" stopColor="#040907" />
          </linearGradient>
          <linearGradient id="guany-visor-glow" x1="58" y1="84" x2="122" y2="96" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={accent} stopOpacity="0.95" />
            <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.85" />
            <stop offset="100%" stopColor={accent} stopOpacity="0.95" />
          </linearGradient>
          <filter id="guany-hud-glow" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="2.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Outer HUD Segmented Ring */}
        <g className={isRunning ? 'guany-hud-spin origin-center' : ''}>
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
        </g>

        {/* Inner Dark Shield Disc */}
        <circle cx="90" cy="90" r="65" fill="#040b08" stroke={accent} strokeOpacity="0.28" strokeWidth="1" />

        {/* Shoulders / Neck armor */}
        <path
          d="M42 146C47 129 63 120 90 120C117 120 133 129 138 146C125 153 108 156 90 156C72 156 55 153 42 146Z"
          fill="#0a1611"
          stroke={accent}
          strokeOpacity="0.4"
          strokeWidth="1.2"
        />
        <path d="M74 121L78 134H102L106 121" stroke={accent} strokeOpacity="0.55" strokeWidth="1.2" />

        {/* Robotic Helmet Shell */}
        <path
          d="M54 78C54 52 70 36 90 36C110 36 126 52 126 78V96C126 113 111 128 90 128C69 128 54 113 54 96V78Z"
          fill="url(#guany-helm-shell)"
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
        <rect x="46" y="75" width="9" height="26" rx="3" fill="#0d1e16" stroke={accent} strokeOpacity="0.55" strokeWidth="1.2" />
        <rect x="125" y="75" width="9" height="26" rx="3" fill="#0d1e16" stroke={accent} strokeOpacity="0.55" strokeWidth="1.2" />

        {/* Visor Housing */}
        <path
          d="M60 79L76 76H104L120 79L116 99L102 104H78L64 99L60 79Z"
          fill="#030806"
          stroke={accent}
          strokeOpacity="0.45"
          strokeWidth="1"
        />

        {/* Glowing Cyber Visor Eyes */}
        <path
          d="M65 85L86 88L84 93L67 91L65 85Z"
          fill="url(#guany-visor-glow)"
          filter="url(#guany-hud-glow)"
        />
        <path
          d="M115 85L94 88L96 93L113 91L115 85Z"
          fill="url(#guany-visor-glow)"
          filter="url(#guany-hud-glow)"
        />

        {/* Chin Plate Accent */}
        <path d="M75 112H105L99 122H81L75 112Z" fill="#091510" stroke={accent} strokeOpacity="0.45" strokeWidth="1" />
      </svg>
    </div>
  );
}
