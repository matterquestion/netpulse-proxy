import React from 'react';
import { formatSpeed } from '../../shared/format';

export interface SpeedPoint {
  up: number;
  down: number;
}

interface Props {
  points: SpeedPoint[];
  compact?: boolean;
}

export const SpeedChart: React.FC<Props> = ({ points, compact }) => {
  const width = 440;
  const height = 110;
  const padX = 4;
  const padY = 10;

  const data = points.length >= 2 ? points : [{ up: 0, down: 0 }, { up: 0, down: 0 }];
  const maxVal = Math.max(
    1024 * 20, // min scale 20 KB/s so idle line stays near bottom
    ...data.map((p) => Math.max(p.up, p.down))
  );

  const buildPath = (getter: (p: SpeedPoint) => number) => {
    const stepX = (width - padX * 2) / Math.max(1, data.length - 1);
    return data
      .map((p, idx) => {
        const x = padX + idx * stepX;
        const ratio = Math.min(1, getter(p) / maxVal);
        const y = height - padY - ratio * (height - padY * 2);
        return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  const downLine = buildPath((p) => p.down);
  const upLine = buildPath((p) => p.up);
  const downArea = `${downLine} L${(width - padX).toFixed(1)},${height - padY} L${padX},${height - padY} Z`;

  return (
    <div className="w-full">
      {!compact && <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-cyan-400" />
            下行速率
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-violet-400" />
            上行速率
          </span>
        </div>
        <span className="text-[11px] text-slate-500">峰值刻度 {formatSpeed(maxVal)}</span>
      </div>}
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className={compact ? 'w-full h-14' : 'w-full h-28 overflow-visible'}>
        <defs>
          <linearGradient id="downFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#22d3ee" stopOpacity="0.0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((r) => {
          const y = padY + r * (height - padY * 2);
          return (
            <line
              key={r}
              x1={padX}
              x2={width - padX}
              y1={y}
              y2={y}
              stroke="rgba(148,163,184,0.12)"
              strokeDasharray="3 4"
            />
          );
        })}
        <path d={downArea} fill="url(#downFill)" />
        <path d={downLine} fill="none" stroke="#22d3ee" strokeWidth="2.2" strokeLinecap="round" />
        <path d={upLine} fill="none" stroke="#a78bfa" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    </div>
  );
};
