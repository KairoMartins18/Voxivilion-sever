const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

export function createLogger({ quiet = false } = {}) {
  const out = (level, msg) => {
    if (quiet && level !== 'ERROR') return;
    const line = `[${stamp()}] [${level}] ${msg}`;
    (level === 'ERROR' ? console.error : console.log)(line);
  };
  return {
    info: (m) => out('INFO', m),
    warn: (m) => out('WARN', m),
    error: (m) => out('ERROR', m),
    chat: (m) => out('CHAT', m),
  };
}
