import React from 'react';

interface VectorSymbolProps {
  className?: string;
  tone?: 'dark' | 'light' | 'cobalt';
  size?: number;
}

/**
 * Original Vector convergence emblem:
 * Three calibrated directional trajectories entering an open coordinate frame
 * and aligning onto a single signature cobalt datum coordinate.
 */
export function VectorSymbol({
  className,
  tone = 'light',
  size = 24,
}: VectorSymbolProps) {
  const stroke =
    tone === 'dark' ? '#141820' : tone === 'cobalt' ? '#ECEEF1' : '#ECEEF1';
  const accent = tone === 'cobalt' ? '#FFFFFF' : '#2548E8';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Open architectural datum frame corners */}
      <path
        d="M2.5 8.5V3.5H7.5M20.5 3.5H25.5V8.5M25.5 19.5V24.5H20.5M7.5 24.5H2.5V19.5"
        stroke={stroke}
        strokeOpacity="0.42"
        strokeWidth="1.2"
      />
      {/* Three independent directional vector trajectories converging to the datum */}
      <path
        d="M4.5 6.5L14 14L23.5 6.5"
        stroke={stroke}
        strokeWidth="1.75"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      <path
        d="M6.5 19.5L14 14L21.5 19.5"
        stroke={stroke}
        strokeOpacity="0.62"
        strokeWidth="1.35"
        strokeLinecap="square"
      />
      {/* Vertical projection axis */}
      <path
        d="M14 14V23.5"
        stroke={accent}
        strokeWidth="1.85"
        strokeLinecap="square"
      />
      {/* Calibrated convergence datum */}
      <rect x="12.25" y="12.25" width="3.5" height="3.5" fill={accent} />
    </svg>
  );
}

interface VectorWordmarkProps {
  className?: string;
  tone?: 'dark' | 'light' | 'paper';
  monumental?: boolean;
}

/**
 * Custom optically engineered VECTOR wordmark rendered as crisp vector geometry
 * so header lockups and the edge-to-edge monumental footer share identical letterforms.
 */
export function VectorWordmark({
  className,
  tone = 'light',
  monumental = false,
}: VectorWordmarkProps) {
  const fill =
    tone === 'dark' ? '#141820' : tone === 'paper' ? '#ECEEF1' : '#FFFFFF';

  return (
    <svg
      viewBox="0 0 640 96"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role={monumental ? 'img' : undefined}
      aria-label={monumental ? 'VECTOR' : undefined}
      aria-hidden={monumental ? undefined : true}
      preserveAspectRatio="xMidYMid meet"
    >
      {/* V — engineered angled precision terminals */}
      <path
        d="M2 6H25.5L54.5 76.5L83.5 6H106.5L65.5 92H43.5L2 6Z"
        fill={fill}
      />
      {/* E — crisp horizontal bars with optical upper/middle calibration */}
      <path
        d="M124 6H202V23.5H145V40.5H194V57.5H145V74.5H204V92H124V6Z"
        fill={fill}
      />
      {/* C — geometric open aperture */}
      <path
        d="M274.5 94C244 94 221 75.5 221 49C221 22.5 244 4 274.5 4C295.5 4 312.5 13 321.5 28.5L302.5 38.5C296.5 28 286.8 22.2 274.5 22.2C256 22.2 243 33.2 243 49C243 64.8 256 75.8 274.5 75.8C287 75.8 297 69.8 303 59L322 69C313 84.8 295.5 94 274.5 94Z"
        fill={fill}
      />
      {/* T — balanced architectural crossbar */}
      <path
        d="M329 6H415V23.8H382.5V92H361.5V23.8H329V6Z"
        fill={fill}
      />
      {/* O — calibrated geometric counter */}
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M477 94C446.5 94 423.5 75.5 423.5 49C423.5 22.5 446.5 4 477 4C507.5 4 530.5 22.5 530.5 49C530.5 75.5 507.5 94 477 94ZM477 75.8C495.5 75.8 508.5 64.8 508.5 49C508.5 33.2 495.5 22.2 477 22.2C458.5 22.2 445.5 33.2 445.5 49C445.5 64.8 458.5 75.8 477 75.8Z"
        fill={fill}
      />
      {/* R — structured diagonal leg */}
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M551 6H598.5C619.8 6 634 17.2 634 34.5C634 47.4 626 56.8 613 60.6L637.5 92H613.2L591.2 62.5H572V92H551V6ZM572 23.2V46H596.5C606.8 46 612.8 41.6 612.8 34.6C612.8 27.6 606.8 23.2 596.5 23.2H572Z"
        fill={fill}
      />
    </svg>
  );
}
