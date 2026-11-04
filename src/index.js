#!/usr/bin/env node
import readline from 'node:readline';
import { runCommand } from './commands.js';
import { loadConfig } from './config.js';
import { createLogger } from './log.js';
import { GameServer } from './server.js';

const log = createLogger();
const cfg = loadConfig();
if (!cfg._file) log.warn('config.json não encontrado: usando os padrões (copie config.example.json para personalizar).');

const server = new GameServer(cfg, log);
try {
  await server.start();
} catch (err) {
  log.error(`Não foi possível iniciar: ${err.message}`);
  process.exit(1);
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`${signal} recebido.`);
  try {
    await server.stop();
    process.exit(0);
  } catch (err) {
    log.error(`Erro ao desligar: ${err.stack ?? err}`);
    process.exit(1);
  }
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (err) => log.error(`Promessa rejeitada sem tratamento: ${err?.stack ?? err}`));

// Console do admin (stdin). Sob systemd o stdin é vazio e o console simplesmente não aparece.
if (process.stdin.isTTY) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
  rl.on('line', async (line) => {
    const cmd = line.trim().replace(/^\//, '');
    if (cmd) await runCommand(server, null, cmd);
    rl.prompt();
  });
  rl.on('SIGINT', () => shutdown('SIGINT'));
  log.info('Digite "help" para ver os comandos.');
  rl.prompt();
}
