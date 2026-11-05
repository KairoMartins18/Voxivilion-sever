# Servidor Voxelion

Servidor multiplayer dedicado do Voxelion, em Node.js. Os jogadores se conectam por WebSocket.

- O terreno é gerado por cada jogador a partir da seed. O servidor guarda e distribui só o que
  foi **alterado**: blocos, pinturas, posições, chat e o estado de cada jogador.
- O mundo fica no **mesmo formato do jogo** (`meta.json` + `regions/r.X.Z.vrg`). Dá para levar um
  mundo do singleplayer para o servidor e trazer o do servidor de volta.
- **Vários mundos** (`worlds/<id>/`), com lobby, portais entre eles e `/world <id>`.
- **Painel de administração** web em `/admin`: jogadores, mundos (criar por preset, enviar e
  baixar `.zip`, spawn, portais, proteção), minigames, moderação, console ao vivo e configurações.
- **Lobby grande** com o logo do Voxelion em blocos, lojinhas, quiosques, jardins, parkour e portais.
- **Contas com senha obrigatória** num banco **SQLite** embutido (`data/voxelion.db`): no primeiro
  login o jogador cria a senha (`/registrar`), depois entra com `/login` ou com a *Senha da conta*
  da lista de servidores; ninguém usa o nome de outro.
- **Exportar/restaurar a configuração** num `.zip` (com mundos e contas, se quiser), para remontar o
  servidor depois de uma atualização sem configurar tudo de novo.
- **Moedas, loja e perfil:** emblemas, títulos, cores, mensagem de entrada, skins e patentes, comprados
  com moedas ganhas jogando. Menu do servidor na tecla **N**.
- **Mundos prontos:** Cidade, Build Battle, OneBlock, Skyblock e sobrevivência com plots no mundo normal.
- **Placar lateral com o logo do Voxelion** para cada jogador (editável no painel, com cores e variáveis).
- Ops, bans (por nome e por IP), whitelist, senha opcional, autosave, limites contra flood e
  `GET /status` para listas de servidores.

O protocolo está em [PROTOCOL.md](PROTOCOL.md). No jogo: menu inicial → **Multiplayer** abre a
**lista de servidores** (como a do Minecraft): cada servidor salvo mostra nome, MOTD, jogadores
online, ping e se a versão bate. *Adicionar servidor* guarda nome, endereço e senha; *Conexão
direta* entra sem salvar. Endereços: `meuservidor.fly.dev` vira `wss://`; `192.168.0.10` ou
`localhost` vira `ws://...:7777`.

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

O menu lateral é dividido em setores:

| Setor | Abas |
|---|---|
| Geral | Visão geral (com o ✔ do banco de dados), Console |
| Jogadores | Jogadores e contas, Moderação |
| Mundos e jogos | Mundos, Minigames (catálogo + os seus, com as opções explicadas) |
| Sistema | Configurações (servidor, placar, Minecraft), Backup e exportação |

### Mundos e lobby

- **Novo mundo:** escolha um preset: *Mundo normal*, *Superplano*, *Cidade*, *Vazio* (só uma
  plataforma), *Lobby grande*, *Lobby simples* (praça com 3 portais), *Build Battle*, *OneBlock*,
  *Skyblock*, *Sobrevivência com plots* (mundo normal) ou *Plots no superplano*.
- **Cidade:** a cidade do jogo (ruas, prédios, praças), gerada pela seed, em sobrevivência.
- **Lobby personalizado:** construa no singleplayer, zipe a pasta do mundo e envie em *Mundos →
  Enviar mundo (.zip)* marcando **usar como lobby**. Ele vira o mundo de entrada e fica protegido
  (só ops constroem). Depois ajuste o spawn (ou use `/setworldspawn` lá dentro) e os portais.
- **Portais:** caixas (min/max) que levam a outro mundo quando o jogador entra nelas.
- Todo login começa no **mundo de entrada**; em cada mundo vale a última posição e o inventário
  daquele mundo.
- Apagar ou substituir um mundo guarda o anterior em `worlds/.lixeira/`.
- No `.zip` só entram `meta.json` e `regions/r.X.Z.vrg|bin`; o resto é ignorado.

### Minigames

A aba **Minigames** tem um **catálogo**: um clique em *Criar* monta um mundo próprio com a arena e as
regras do jogo. Em *Seus minigames* cada um mostra o estado da partida, o placar, *Começar agora*,
*Reiniciar* e as **opções com explicação** (jogadores para começar, duração, moedas do prêmio e as de
cada jogo). Os jogadores entram pelo menu *Jogos* (tecla N), por `/world <id>` ou por um portal.

**Jogos de partida** (todos com sala de espera, contagem, quem é eliminado assiste do alto, pódio e
moedas: o 1º ganha o prêmio, o 2º metade, o 3º um quarto, e todos ganham por participar):

| Jogo | Tipo | Como funciona |
|---|---|---|
| Spleef | eliminação | quebre o chão de neve debaixo dos outros; quem cai sai |
| Chão que some | eliminação | cada bloco pisado some logo depois; vários andares |
| Dança das cores | eliminação | uma cor é anunciada; quando o tempo acaba, só ela fica no chão (cada vez mais rápido) |
| Plataforma que encolhe | eliminação | a borda some de tempos em tempos e abrem buracos |
| Pega-pega | eliminação | encoste em alguém para passar o "pega"; quem estiver com ele quando o tempo acaba sai |
| Corrida de parkour | corrida | percurso novo a cada partida, com checkpoints |
| Labirinto | corrida | labirinto de cerca viva novo a cada partida; ache o centro dourado |
| Dropper | corrida | caia pelos poços desviando dos obstáculos até a água; vários níveis |
| Rei da colina | pontos | fique sozinho na zona dourada, que muda de lugar |
| Caça ao ouro | pontos | ouro, diamante e esmeralda aparecem pela arena; quebre para pontuar |
| Mineração relâmpago | pontos | cubo de pedra cheio de minérios, cada um vale pontos (criativo) |
| Construção rápida | pontos | copie o modelo colorido no seu lote; quem acerta primeiro pontua mais (criativo) |
| Quiz | pontos | a pergunta aparece no chat; corra para a plataforma da cor da resposta certa (perguntas editáveis) |

Ops podem começar uma partida na hora com `/iniciar`. Para criar um jogo novo no código, basta uma
classe que estende `ArenaGame` (`src/minigames/arena.js`) e uma linha em `src/minigames/index.js`:
o preset, o catálogo e o formulário do painel saem sozinhos.

**Os outros:**

- **Build Battle:** com 2 jogadores (configurável) começa uma contagem. Cada um ganha uma **câmara**
  e o mesmo tema, sorteado da lista. As câmaras são salas de vidro de 21×21 (24 de altura) flutuando
  no vazio, com moldura de quartzo e luzes, como no Hypixel; 12 por mundo. Durante a construção, a
  tecla **N** mostra as *Opções da câmara*: trocar o piso inteiro (22 opções: grama, areia, neve,
  madeira, quartzo, concretos...) ou limpar tudo. Quando o tempo acaba, todos são levados para
  dentro de cada câmara e votam de 1 a 5 no chat. Vence a maior média, e as câmaras são limpas para
  a próxima rodada. No painel dá para mudar tempos, temas e mínimo de jogadores, e começar na hora.
- **OneBlock:** cada jogador ganha uma ilha de um bloco só, que volta sempre que é quebrado, sorteado
  de 8 fases (Planície → Floresta → Subsolo → Deserto → Cavernas → Oceano → Inferno → O Fim).
  O progresso fica salvo no mundo. `/ilha` volta para ela; cair no vazio também.
- **Skyblock:** cada jogador ganha a ilha clássica em "L" no vazio: terra, areia, uma árvore e uma
  fonte de água e uma de lava presas na terra (para montar o gerador de pedregulho). O nível da ilha
  sobe a cada 50 blocos colocados (configurável). `/ilha` volta para ela e `/ilha reiniciar
  confirmar` apaga tudo e começa do zero.
- **Sobrevivência com plots:** o mundo normal do jogo (árvores, vilas, cavernas, minérios) dividido
  em terrenos de 64×64. `/plot auto` dá o terreno livre mais perto do spawn e leva você até o chão
  dele; `/plot pegar` pega o terreno onde você está. Só o dono e quem ele liberar
  (`/plot add <jogador>`) constroem no terreno. Fora dos terrenos é natureza livre: todos mineram e
  cortam árvores. O spawn (24 blocos em volta) é protegido; o primeiro jogador a pisar no mundo
  define onde ele fica. Como o servidor não conhece o relevo, as bordas são desenhadas pelo jogo:
  paredes de luz que aparecem de perto (verde = seu, amarelo = liberado para você, vermelho = de
  outro, branco = livre, ciano = spawn). Cada jogador pode ter 2 terrenos, +1 por patente da loja.
  Outros comandos: `/plot casa [n]`, `/plot info`, `/plot remove <jogador>` e
  `/plot largar confirmar`.
- **Plots no superplano:** a versão anterior: terrenos de 32×32 com ruas e bordas de laje colocadas
  pelo servidor, uma árvore em cada terreno novo e `/plot limpar confirmar` (que no mundo normal
  não existe, porque o servidor não tem como restaurar o terreno natural).

### Lobby grande, moedas e loja

O preset *Lobby grande* monta uma praça de 96 blocos de diâmetro:
- fonte no centro, jardins com árvores e flores, postes de luz e muro;
- o logo **VOXELION** em blocos (ciano → roxo) flutuando atrás da fileira de portais (até 5,
  ligados aos mundos que existiam ao criar);
- **lojinhas** em volta: Emblemas, Títulos, Cor do nome, Cor do chat, Mensagem de entrada e Skins,
  e a loja maior de **Patentes** atrás do spawn. Chegar no balcão abre a loja;
- quiosques: **bônus diário** (verde), **meu perfil** (roxo) e **jogos e mundos** (azul);
- **parkour** suspenso a oeste, com tempo, 2 checkpoints e recorde. Caiu: volta ao checkpoint. A
  primeira vez dá 200 moedas e o título *Mestre do Parkour*. `/parkour` leva à largada.

**Moedas** (do servidor, não é dinheiro real): 200 ao entrar pela primeira vez, 2 por minuto online,
bônus diário (`/diario`, 100 + 50 por patente), Build Battle (150/75/40 para o pódio, 20 para quem
construiu), OneBlock (30 por fase), Skyblock (20 por nível) e parkour. `/pagar <jogador> <qtd>`
passa moedas; no painel (*Jogadores → Moedas*) ou com `moedas_dar` a administração dá ou tira.

**Loja e perfil:** a tecla **N** (configurável em Opções → Controles) abre o menu do servidor:
Jogos e mundos, Loja, Meu perfil e Bônus diário. Também `/menu`, `/loja` e `/perfil [jogador]`.
- *Emblemas* (★ ♥ ♦ ♛ ⚡...) e *títulos* (`[Construtor]`, `[Lenda Viva]`...) aparecem antes do nome
  no chat e em cima da cabeça; alguns títulos só se ganham (parkour, vencer um Build Battle).
- *Cor do nome*, *cor do chat* e *mensagem de entrada* ("Abram alas: Kairo está no servidor!").
- *Skins*: os outros jogadores passam a ver você com a skin escolhida.
- *Patentes*: Ferro → Ouro → Diamante → Lenda, em ordem. Aparecem como `[DIAMANTE]` antes do nome
  e dão +1 terreno nos plots e +50 no bônus diário cada.
- Clicar num item comprado equipa; clicar de novo tira. O perfil mostra tempo jogado, vitórias,
  recorde do parkour e o que está equipado.

### Contas e banco de dados

O servidor guarda as contas num banco **SQLite** (`data/voxelion.db`), embutido no Node: não há
servidor de banco para instalar ou configurar. Ele fica no mesmo volume dos mundos (`/srv/data` na
nuvem), entra nos backups automáticos e na exportação de configuração.

- Todo jogador ganha uma linha no banco ao entrar, com as moedas, os itens da loja e as estatísticas.
- **Senha obrigatória** (padrão, `auth.required`): quem conecta fica numa **sala de espera**: vê o
  mundo de entrada, mas não constrói, não fala, não aparece para os outros e não recebe o
  inventário. Basta **abrir o chat e digitar a senha**: nome novo digita a senha que quer (mínimo 6
  caracteres) e depois de novo para confirmar; nome com senha digita a senha. Também valem
  `/registrar <senha> <senha>` e `/login <senha>`. Quem preenche *Senha da conta* na lista de
  servidores entra direto (e, num nome novo, a conta é criada com ela). Nada do que é digitado na
  sala de espera vai para o chat ou para o log, e quem digitar a senha de novo no chat logo depois
  de entrar não a espalha.
- Senhas erradas: 5 seguidas (por nome e IP) bloqueiam por 5 minutos; quem não entra em 2 minutos
  é desconectado. Quem tem a senha certa derruba alguém parado na sala de espera com o nome.
- Nomes antigos sem senha continuam do computador original (token): só o dono cria a senha.
- Para voltar ao modo antigo (senha opcional, nome preso ao token): `"auth": { "required": false }`
  no `config.json` ou `REQUIRE_ACCOUNT=false`. Sem banco de dados a senha não tem onde ficar e o
  servidor usa o modo antigo sozinho (o painel avisa).
- `/conta criar <senha> <senha>` ainda serve no modo antigo.
- `/conta senha <atual> <nova>` troca a senha; `/conta` mostra o estado.
- As senhas são guardadas só como hash (scrypt) e nunca aparecem no log nem no chat.
- Painel: *Jogadores → Contas* lista e procura as contas; **Liberar nome** tira senha e token (para
  quem esqueceu a senha). A *Visão geral* e *Configurações → Banco de dados* mostram um ✔ quando o banco está conectado e
  funcionando (o servidor testa leitura e escrita), e se a senha é obrigatória. Pelo console:
  `conta_resetar <jogador>`.

### Exportar e restaurar a configuração

*Sistema → Backup e exportação* mostra o ✔ do banco de dados, os backups automáticos e os cartões
de exportar e restaurar. Na exportação você **marca o que vai junto** (atalhos: *Só configurações*,
*Configurações + contas*, *Tudo*) e pode escolher **só alguns mundos**. Ao restaurar, o painel
**lê o pacote e mostra o que tem dentro** (configurações, listas, cada mundo marcado como *novo* ou
*substitui*, contas) e só aplica o que ficar marcado.

O `.zip` pode ter:
- o que o painel configura (nome, MOTD, senha, vagas, placar, mundo de entrada), o `config.json`;
- ops, bans, bans por IP e whitelist;
- a configuração de cada mundo (nome, seed, tipo, spawn, proteção, portais e as opções dos
  minigames: lojinhas e parkour do lobby, câmaras, ilhas, terrenos);
- opcionalmente, as **contas, moedas e jogadores** e os **blocos dos mundos**.

Para restaurar (depois de uma atualização, ou num servidor novo), envie o `.zip` no mesmo cartão. O
que vier nele substitui o atual na hora: mundos que existem recebem a configuração (e os blocos, se
vieram), mundos que não existem são criados. Só o `config.json` espera o próximo reinício.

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
| **Render** | New → Blueprint com [render.yaml](render.yaml). Ele já cria o disco em `/srv` e liga as proteções abaixo. Disco persistente só no plano pago; o grátis dorme e perde o mundo. |

No jogo, conecte em `wss://<seu-domínio>` (sem porta).

### Deploy sem perder os mundos

- **`REQUIRE_VOLUME=true`** (já no `render.yaml`): se a pasta dos mundos não estiver num volume
  persistente, o servidor se recusa a subir. O deploy falha e a versão anterior continua no ar, em
  vez de rodar num disco que o próximo deploy apaga. Sem essa variável, ele só avisa no log e no painel.
- **Backup a cada deploy:** toda vez que o servidor sobe, cada mundo vira um `.zip` em
  `/srv/backups` antes de o código novo mexer nele; mais um a cada 6 horas. Ficam os 4 últimos de
  cada mundo (`BACKUP_HOURS`, `BACKUP_KEEP` ou `backups` no `config.json`). No painel: *Visão geral →
  Armazenamento e backups*, com "Fazer backup agora" e download.
- **Desligamento limpo:** no `SIGTERM` do deploy o servidor salva mundos e jogadores. Os arquivos
  são gravados em `.tmp` e renomeados, então um corte no meio nunca deixa um arquivo pela metade.
- **Para restaurar** um backup: *Mundos → Enviar mundo (.zip)* com o mesmo id e "substituir".

Variáveis de ambiente aceitas: `REQUIRE_VOLUME`, `BACKUP_HOURS`, `BACKUP_KEEP`, `ADMIN_PASSWORD`, `DEFAULT_WORLD`, `PORT`, `SERVER_NAME`, `MOTD`, `MAX_PLAYERS`, `VOXELION_PASSWORD`,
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
| `ilha [reiniciar]` (OneBlock, Skyblock), `nota <1-5>` (Build Battle), `plot ...` (plots), `parkour` (lobby) | públicos, dentro do minigame |
| `menu`, `loja`, `perfil [jogador]`, `moedas`, `diario`, `pagar <jogador> <qtd>` | públicos: menu do servidor e moedas |
| `conta`, `conta criar <senha> <senha>`, `conta senha <atual> <nova>` | públicos: conta com senha |
| `conta_resetar <jogador>` | tira a senha e o token de um nome |
| `moedas_dar <jogador> <qtd>` | dá (ou tira, com número negativo) moedas |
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
