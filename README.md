# Servidor Voxelion

Servidor multiplayer dedicado do Voxelion, em Node.js. Os jogadores se conectam por WebSocket.

- O terreno é gerado por cada jogador a partir da seed. O servidor guarda e distribui só o que
  foi **alterado**: blocos, pinturas, posições, chat e o estado de cada jogador.
- O mundo fica no **mesmo formato do jogo** (`meta.json` + `regions/r.X.Z.vrg`). Dá para levar um
  mundo do singleplayer para o servidor e trazer o do servidor de volta.
- **Vários mundos** (`worlds/<id>/`), com lobby, portais entre eles e `/world <id>`.
- **Painel de administração** web em `/admin`: jogadores, mundos (criar por preset, enviar e
  baixar `.zip`, spawn, portais, proteção), minigames, moderação, console ao vivo e configurações.
- **Minigames prontos:** Build Battle, OneBlock, Skyblock e um mundo de sobrevivência com plots.
- **Placar lateral com o logo do Voxelion** para cada jogador (editável no painel, com cores e variáveis).
- Ops, bans (por nome e por IP), whitelist, senha opcional, autosave, limites contra flood e
  `GET /status` para listas de servidores.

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

Na primeira execução é criado um mundo normal em `./worlds/world`. Uma pasta `./world` de versões
anteriores continua sendo carregada, e os jogadores mantêm o token e a posição.

Testes: `npm test`.

## Painel de administração

Defina uma senha e abra `http://<servidor>:7777/admin`:

```sh
ADMIN_PASSWORD=uma-senha-forte npm start     # ou "admin": { "password": "..." } no config.json
```

Sem senha, o painel fica desligado. O que for mudado nele (nome, MOTD, vagas, senha, whitelist,
mundo de entrada) é gravado em `data/settings.json` e vale sobre o `config.json`.

### Mundos e lobby

- **Novo mundo:** escolha um preset: *Mundo normal*, *Superplano*, *Vazio* (só uma plataforma),
  *Lobby* (praça protegida com 3 portais), *Build Battle*, *OneBlock*, *Skyblock* ou
  *Sobrevivência com plots*.
- **Lobby personalizado:** construa no singleplayer, zipe a pasta do mundo e envie em *Mundos →
  Enviar mundo (.zip)* marcando **usar como lobby**. Ele vira o mundo de entrada e fica protegido
  (só ops constroem). Depois ajuste o spawn (ou use `/setworldspawn` lá dentro) e os portais.
- **Portais:** caixas (min/max) que levam a outro mundo quando o jogador entra nelas.
- Todo login começa no **mundo de entrada**; em cada mundo vale a última posição e o inventário
  daquele mundo.
- Apagar ou substituir um mundo guarda o anterior em `worlds/.lixeira/`.
- No `.zip` só entram `meta.json` e `regions/r.X.Z.vrg|bin`; o resto é ignorado.

### Minigames

- **Build Battle:** com 2 jogadores (configurável) começa uma contagem. Cada um ganha um lote e o
  mesmo tema, sorteado da lista. Quando o tempo acaba, todos visitam os lotes e votam de 1 a 5 no
  chat. Vence a maior média, e os lotes são limpos para a próxima rodada. No painel dá para mudar
  tempos, temas e mínimo de jogadores, e começar na hora.
- **OneBlock:** cada jogador ganha uma ilha de um bloco só, que volta sempre que é quebrado, sorteado
  de 8 fases (Planície → Floresta → Subsolo → Deserto → Cavernas → Oceano → Inferno → O Fim).
  O progresso fica salvo no mundo. `/ilha` volta para ela; cair no vazio também.
- **Skyblock:** cada jogador ganha a ilha clássica em "L" no vazio: terra, areia, uma árvore e uma
  fonte de água e uma de lava presas na terra (para montar o gerador de pedregulho). O nível da ilha
  sobe a cada 50 blocos colocados (configurável). `/ilha` volta para ela e `/ilha reiniciar
  confirmar` apaga tudo e começa do zero.
- **Sobrevivência com plots:** superplano em modo sobrevivência, dividido em terrenos de 32×32 com
  ruas de 6 blocos. `/plot auto` dá o terreno livre mais perto do spawn (com uma árvore, porque o
  superplano não tem madeira). Só o dono e quem ele liberar (`/plot add <jogador>`) constroem nele.
  Ruas e terrenos livres são protegidos, e a borda fica vermelha quando o terreno tem dono. Cada
  jogador pode ter 2 terrenos (configurável; ops sem limite). Outros comandos: `/plot pegar` (o
  terreno onde você está), `/plot casa [n]`, `/plot info`, `/plot remove <jogador>`,
  `/plot limpar confirmar` e `/plot largar confirmar`. Tamanho do terreno e da rua só valem na
  criação do mundo.

### Placar dos jogadores

Todo jogador vê na lateral da tela um placar com o logo do Voxelion. Fora dos minigames ele mostra
o que estiver em *Configurações → Placar dos jogadores* (com prévia ao vivo). Nos minigames, as
linhas são as do jogo (fase, nível da ilha, tema, terreno...), e o logo e o rodapé continuam.

- Variáveis: `{player}`, `{world}`, `{worldId}`, `{online}`, `{max}`, `{here}` (no mesmo mundo),
  `{mode}`, `{time}`, `{x}`, `{y}`, `{z}` e `{server}`.
- Cores: `&b` ciano, `&d` rosa, `&5` roxo, `&e` amarelo, `&6` dourado, `&a` verde, `&c` vermelho,
  `&9` azul, `&7` cinza, `&f` branco e `&r` volta ao normal.
- Ao entrar no servidor aparece um título com o logo, o nome do servidor e o MOTD (dá para desligar).

## Na nuvem: Railway, Fly.io ou Render

As três rodam o [Dockerfile](Dockerfile) e dão `wss://` (TLS) de graça. Regras para todas:

- **Uma instância só.** O mundo vive na memória do processo; duas réplicas seriam dois mundos.
- **Volume persistente montado em `/srv`.** É onde ficam `worlds/`, `data/` e o `config.json`
  opcional. Sem volume, os mundos somem a cada deploy.
- **`ADMIN_PASSWORD`** para o painel em `https://<seu-domínio>/admin`.
- **`TRUST_PROXY=true`**, porque todas ficam atrás de um proxy (senão os bans por IP pegam o IP do proxy).
- **Primeiro admin:** `OPS=SeuNome` (não há console interativo na nuvem).
- Configure por variáveis de ambiente (tabela abaixo) em vez de `config.json`.

| plataforma | como |
|---|---|
| **Railway** | New Project → Deploy from GitHub repo (este repositório). [railway.json](railway.json) já aponta o Dockerfile e fixa 1 réplica. Em *Settings → Volumes*, crie um volume em `/srv`. Em *Networking*, gere um domínio. |
| **Fly.io** | Ajuste `app` em [fly.toml](fly.toml) e siga os comandos no topo dele (`fly volumes create`, `fly deploy`). A máquina fica sempre ligada. |
| **Render** | New → Blueprint com [render.yaml](render.yaml). Disco persistente só no plano pago; o grátis dorme e perde o mundo. |

No jogo, conecte em `wss://<seu-domínio>` (sem porta).

Variáveis de ambiente aceitas: `ADMIN_PASSWORD`, `DEFAULT_WORLD`, `PORT`, `SERVER_NAME`, `MOTD`, `MAX_PLAYERS`, `VOXELION_PASSWORD`,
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
| `world [list \| <id>]`, `lobby` | públicos: lista os mundos, vai para um, volta à entrada |
| `ilha [reiniciar]` (OneBlock, Skyblock), `nota <1-5>` (Build Battle), `plot ...` (plots) | públicos, dentro do minigame |
| `say <texto>` | aviso para todos |
| `kick <jogador> [motivo]` | |
| `ban <jogador> [motivo]`, `ban-ip <jogador\|ip> [motivo]`, `unban <jogador\|ip>` | |
| `op <jogador>`, `deop <jogador>` | |
| `whitelist on\|off\|add\|remove\|list [jogador]` | |
| `tp <jogador> <destino \| x y z>` | aceita `~` relativo |
| `setworldspawn [x y z] [mundo]` | spawn do mundo (sem coordenadas: onde você está; também `setspawn`). No singleplayer o jogo tem o mesmo comando |
| `world create <id> <preset>`, `world delete <id>`, `send <jogador> <mundo>` | mundos |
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
