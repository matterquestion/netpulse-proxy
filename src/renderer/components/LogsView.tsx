import React from 'react';
import { Terminal, Trash2 } from 'lucide-react';
import { LogEntry } from '../../shared/types';

interface Props {
  logs: LogEntry[];
  onClear: () => void;
}

export const LogsView: React.FC<Props> = ({ logs, onClear }) => {
  const [query, setQuery] = React.useState('');
  const [issues, setIssues] = React.useState(false);
  const filtered = logs.filter(log =>
    (!issues || log.level === 'error' || log.level === 'warn') &&
    log.message.toLowerCase().includes(query.trim().toLowerCase())
  );
  const levelClass = (lvl: LogEntry['level']) => {
    if (lvl === 'error') return 'text-rose-400';
    if (lvl === 'warn') return 'text-amber-400';
    if (lvl === 'debug') return 'text-slate-500';
    return 'text-cyan-300';
  };

  return (
    <div className="card-glass rounded-2xl p-5 flex flex-col h-[calc(100vh-140px)] min-h-[420px]">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Terminal className="w-4 h-4 text-cyan-400" />
          <h3 className="text-sm font-semibold text-white">日志 ({filtered.length})</h3>
        </div>
        <button
          onClick={onClear}
          className="px-3 py-1 rounded-lg bg-surface-800 hover:bg-surface-700 text-xs text-slate-300 inline-flex items-center gap-1"
        >
          <Trash2 className="w-3.5 h-3.5" />
          清空
        </button>
      </div>

      <div className="flex gap-2 mb-3">
        <input className="field w-0 flex-1" placeholder="搜索域名或报错" value={query} onChange={e => setQuery(e.target.value)}/>
        <button className="btn" aria-pressed={issues} onClick={() => setIssues(!issues)}>{issues ? '显示全部' : '仅警告和错误'}</button>
      </div>
      <div className="flex-1 overflow-y-auto font-mono text-xs divide-y divide-slate-800">
        {filtered.length === 0 ? (
          <div className="text-slate-500 text-center py-10">暂无匹配日志</div>
        ) : (
          [...filtered].reverse().map((log) => (
            <div key={log.id} className="leading-relaxed break-all py-2">
              <span className="text-slate-500 mr-2">{log.time}</span>
              <span className={`uppercase mr-2 font-semibold ${levelClass(log.level)}`}>
                {log.source === 'core' ? '内核' : '应用'} · {{info:'信息',warn:'警告',error:'错误',debug:'调试'}[log.level]}
              </span>
              <p className="text-slate-200">{log.message}</p>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
