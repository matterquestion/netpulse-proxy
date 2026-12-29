import type { LogEntry } from './types';

export function parseMobileLog(raw: string) {
  const match = raw.match(/^(\d+) (\d\d:\d\d:\d\d) (.*)$/);
  const message = match?.[3] ?? raw;
  const tag = message.match(/\blevel=(warning|warn|info|error|debug|fatal)\b/i)?.[1] ?? message.split(/[: ]/)[0];
  const level: LogEntry['level'] = /^(error|err|fatal)$/i.test(tag) ? 'error' :
    /^warn/i.test(tag) ? 'warn' : /^debug$/i.test(tag) ? 'debug' : 'info';
  return {
    seq: Number(match?.[1] ?? 0),
    time: match?.[2],
    level,
    message: message.replace(/^time="[^"]+" level=\w+ msg="(.*)"$/, '$1')
  };
}
