const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const BACKLOG = 500;

/** Logger com histórico recente e assinantes (o console do painel acompanha ao vivo). */
export function createLogger({ quiet = false } = {}) {
  const backlog = [];
  const subs = new Set();
  const out = (level, msg) => {
    const line = `[${stamp()}] [${level}] ${msg}`;
    backlog.push(line);
    if (backlog.length > BACKLOG) backlog.shift();
    for (const fn of subs) fn(line);
    if (quiet && level !== 'ERROR') return;
    (level === 'ERROR' ? console.error : console.log)(line);
  };
  return {
    info: (m) => out('INFO', m),
    warn: (m) => out('WARN', m),
    error: (m) => out('ERROR', m),
    chat: (m) => out('CHAT', m),
    backlog: () => [...backlog],
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}
