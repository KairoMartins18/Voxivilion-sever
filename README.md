# Servidor Voxelion

Servidor multiplayer dedicado do Voxelion, em Node.js. Os jogadores se conectam por WebSocket.

- O terreno é gerado por cada jogador a partir da seed. O servidor guarda e distribui só o que
  foi **alterado**: blocos, pinturas, posições, chat e o estado de cada jogador.
- O mundo fica no **mesmo formato do jogo** (`meta.json` + `regions/r.X.Z.vrg`). Dá para levar um
  mundo do singleplayer para o servidor e trazer o do servidor de volta.
- Tem console de admin, ops, bans (por nome e por IP), whitelist, senha opcional, autosave,
  limites contra flood e um `GET /status` para listas de servidores.

O protocolo está em [PROTOCOL.md](PROTOCOL.md). No jogo: menu inicial → **Multiplayer**. Digite
o endereço (`meuservidor.fly.dev` vira `wss://`; `192.168.0.10` ou `localhost` vira `ws://...:7777`),
o seu nome e a senha, se houver.

## Rodando localmente

Precisa do Node **22.15 ou mais novo** (por causa do zstd nativo dos arquivos `.vrg`).

```sh
npm install
cp config.example.json config.json   # opcional; sem ele, valem os padrões
npm start
```

Na primeira execução é criado um mundo novo em `./world`. Para usar um mundo existente do jogo,
copie a pasta dele (Windows: `%APPDATA%\Godot\app_userdata\Voxelion\worlds\<mundo>`) para `./world`
**com o servidor desligado**.

Testes: `npm test`.

## Na nuvem: Railway, Fly.io ou Render

As três rodam o [Dockerfile](Dockerfile) e dão `wss://` (TLS) de graça. Regras para todas:

- **Uma instância só.** O mundo vive na memória do processo; duas réplicas seriam dois mundos.
- **Volume persistente montado em `/srv`.** É onde ficam `world/`, `data/` e o `config.json`
  opcional. Sem volume, o mundo some a cada deploy.
- **`TRUST_PROXY=true`**, porque todas ficam atrás de um proxy (senão os bans por IP pegam o IP do proxy).
- **Primeiro admin:** `OPS=SeuNome` (não há console interativo na nuvem).
- Configure por variáveis de ambiente (tabela abaixo) em vez de `config.json`.

| plataforma | como |
|---|---|
| **Railway** | New Project → Deploy from GitHub repo (este repositório). [railway.json](railway.json) já aponta o Dockerfile e fixa 1 réplica. Em *Settings → Volumes*, crie um volume em `/srv`. Em *Networking*, gere um domínio. |
| **Fly.io** | Ajuste `app` em [fly.toml](fly.toml) e siga os comandos no topo dele (`fly volumes create`, `fly deploy`). A máquina fica sempre ligada. |
| **Render** | New → Blueprint com [render.yaml](render.yaml). Disco persistente só no plano pago; o grátis dorme e perde o mundo. |

No jogo, conecte em `wss://<seu-domínio>` (sem porta).

Variáveis de ambiente aceitas: `PORT`, `SERVER_NAME`, `MOTD`, `MAX_PLAYERS`, `VOXELION_PASSWORD`,
`WHITELIST`, `TRUST_PROXY`, `GAME_VERSION`, `VIEW_DISTANCE`, `WORLD_NAME`, `WORLD_SEED`,
`WORLD_MODE`, `WORLD_TYPE` (essas quatro só valem na criação do mundo) e `OPS` (lista separada por vírgulas).

Para levar um mundo do jogo para a nuvem, copie a pasta dele para `/srv/world` no volume
(Fly: `fly ssh sftp shell`; Railway/Render: pelo shell do serviço) com o servidor parado.

## Numa VPS (Linux)

### Opção 1: systemd

```sh
# Node 22+ (ex.: NodeSource) e um usuário próprio
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt install -y nodejs
sudo useradd --system --home /opt/voxelion-server voxelion
sudo git clone <seu-repo> /opt/voxelion-server   # ou copie esta pasta
cd /opt/voxelion-server
sudo npm ci --omit=dev
sudo cp config.example.json config.json && sudo nano config.json
sudo mkdir -p world data && sudo chown -R voxelion: world data

sudo cp deploy/voxelion.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now voxelion
journalctl -u voxelion -f        # logs
```

`systemctl stop voxelion` salva o mundo antes de sair. Sob systemd não há console interativo: use os
comandos pelo chat do jogo com um op. Para virar op pela primeira vez, rode uma vez à mão
(`sudo -u voxelion node src/index.js`) e digite `op SeuNome`, ou adicione o nome em `data/ops.json`:
`[{ "key": "seunome" }]`.

### Opção 2: Docker

```sh
docker build -t voxelion-server .
docker run -dit --name voxelion -p 7777:7777 -v voxelion-data:/srv --restart unless-stopped voxelion-server
docker attach voxelion           # console (sai com Ctrl+P Ctrl+Q)
```

O volume `/srv` guarda `config.json`, `world/` e `data/`.

### Firewall e TLS

- Abra a porta: `sudo ufw allow 7777/tcp`.
- Para `wss://` (recomendado se for publicar), use o exemplo em [deploy/nginx.conf](deploy/nginx.conf),
  com `"host": "127.0.0.1"` e `"trustProxy": true` no `config.json`.

## Configuração (`config.json`)

| chave | padrão | |
|---|---|---|
| `port` / `host` | `7777` / `0.0.0.0` | também via variável `PORT` |
| `serverName`, `motd` | | aparecem no `/status` e no login |
| `maxPlayers` | `20` | |
| `password` | `""` | senha para entrar; também via `VOXELION_PASSWORD` |
| `whitelist` | `false` | só quem está em `data/whitelist.json` (e ops) |
| `trustProxy` | `false` | lê o IP de `X-Forwarded-For` (só atrás de proxy!) |
| `gameVersion`, `strictVersion` | `1.1.0`, `true` | recusa clientes de outra versão maior.menor |
| `world.dir` | `./world` | pasta do mundo |
| `world.name`, `seed`, `mode`, `type` | | só ao **criar** o mundo. mode 0 = sobrevivência, 1 = criativo; type 0 = normal, 1 = plano, 2 = cidade |
| `viewDistance` | `8` | chunks: alcance para pedir alterações e receber edições |
| `entityDistance` | `6` | chunks: alcance para ver outros jogadores |
| `reach` | `10` | blocos: alcance de edição |
| `maxSpeed` | `60` | blocos/s antes de corrigir a posição |
| `dayMinutes` | `15` | duração do dia, como no jogo |
| `autosaveSeconds` | `120` | |
| `limits.*` | | anti-flood (edições/s, chat/s, chunks/s, tamanho de mensagem) |

O arquivo de configuração pode ser outro: `VOXELION_CONFIG=/caminho/config.json npm start`.

## Comandos

No console (sem `/`) ou no chat (com `/`, só ops, exceto os públicos):

| comando | |
|---|---|
| `help`, `list`, `msg <jogador> <texto>` | públicos |
| `say <texto>` | aviso para todos |
| `kick <jogador> [motivo]` | |
| `ban <jogador> [motivo]`, `ban-ip <jogador\|ip> [motivo]`, `unban <jogador\|ip>` | |
| `op <jogador>`, `deop <jogador>` | |
| `whitelist on\|off\|add\|remove\|list [jogador]` | |
| `tp <jogador> <destino \| x y z>` | aceita `~` relativo |
| `setspawn [x y z]` | ponto de nascimento de jogadores novos |
| `time set\|add <0..1 \| day \| noon \| night \| midnight>` | |
| `resetauth <jogador>` | libera o nome se o jogador perdeu o token |
| `save`, `stop` | |

## Limites conhecidos

- **Sobrevivência não é validada no servidor**: ele não confere se o jogador tem o bloco que coloca
  (inventário, drops, receitas e mobs rodam em cada cliente). Valida alcance, velocidade e taxa.
- **Cada jogador simula sozinho:** líquidos, neve/gelo do clima, mobs, drops, fornalhas e elevadores
  rodam em cada cliente e podem divergir entre jogadores. A água, por exemplo, sai do mesmo bloco
  e segue as mesmas regras, mas não é conferida. Árvores caindo são enviadas por quem as derrubou.
- **Outros jogadores** aparecem com uma das skins embutidas (escolhida pelo nome). Skins
  personalizadas ainda não passam pela rede, e não há combate entre jogadores.
- **Distância de visão** fica limitada à `viewDistance` do servidor.
- **Mundos importados** (com regiões base `.bin`) funcionam só se cada jogador tiver os mesmos `.bin`;
  o servidor sincroniza só as alterações `.vrg`.
- Tutorial e história não rodam no multiplayer.
