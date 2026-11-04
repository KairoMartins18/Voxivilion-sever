// Base comum dos minigames (separada do index.js para não haver importação circular).

/** Base com o que todo minigame usa. */
export class Minigame {
  constructor(server, world, defaults) {
    this.server = server;
    this.world = world;
    // opções: padrões do jogo + o que estiver no meta.json (o painel edita lá)
    this.cfg = world.settings.minigame;
    for (const [k, v] of Object.entries(defaults)) if (this.cfg[k] === undefined) this.cfg[k] = structuredClone(v);
    this.stopped = false;
  }

  get players() {
    return this.server.playersIn(this.world);
  }

  say(text) {
    this.server.broadcastWorld(this.world, { t: 'chat', sys: true, m: text });
  }

  titleAll(text, sub = '', seconds = 3) {
    for (const s of this.players) s.title(text, sub, seconds);
  }

  async setBlocks(list) {
    for (let i = 0; i < list.length; i += 4096) await this.server.applyBlocks(this.world, list.slice(i, i + 4096));
  }

  onJoin() {}
  onLeave() {}
  tick() {}
  status() {
    return {};
  }
  stop() {
    this.stopped = true;
  }
}
