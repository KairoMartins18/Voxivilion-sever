# Protocolo do servidor Voxelion (v1)

WebSocket com mensagens de texto JSON. Cada mensagem é um objeto com o tipo em `t`.
Conexão: `ws://host:7777/` (ou `wss://` atrás de um proxy com TLS). No Godot, use `WebSocketPeer`.

## Ideia geral

- **O terreno não passa pela rede.** Cada cliente gera o terreno a partir da `seed` e do `type`
  do mundo (exatamente como no singleplayer). O servidor guarda e distribui só as **alterações**:
  blocos trocados e pinturas, no mesmo formato `.vrg` que o jogo usa em `regions/`.
- Blocos são identificados pelo **nome** (`"stone"`, `"oak_log"`, `"air"`...), nunca pelo id
  numérico, que muda entre versões e mods. Use `BlockDB.id(nome)` / `BlockDB.keys[id]`.
- O cliente aplica as próprias edições na hora (otimista) e desfaz se receber `block_reject`.
- Coordenadas de bloco são inteiras e absolutas. Chunk = `x >> 4`, `z >> 4` (16×16, altura 500).
- Faces das pinturas: índice 0..5 na ordem de `ChunkMesher.NORMALS`: +X, -X, +Y, -Y, +Z, -Z.
- Cores: `[r, g, b, a]` de 0 a 255.

## Login

Cliente → servidor (primeira mensagem, até 10 s após conectar):

```json
{ "t": "hello", "proto": 1, "version": "1.1.0", "name": "Kairo", "idToken": "...", "token": "...", "password": "..." }
```

- `idToken`: **conta do jogo** (a do launcher, Firebase Authentication). O jogo troca a sessão que o
  launcher passa (variável de ambiente `TSA_ACCOUNT`) por um ID token novo e o manda aqui; não há
  senha de conta. O servidor confere a assinatura com as chaves públicas do Google e os campos
  `aud`/`iss` (projeto `gameAccounts.projectId`) e `exp`. O nome de jogador é o da conta (`name` do
  token), não o campo `name`. Cada nome fica preso ao uid da conta que entrou com ele primeiro; se a
  conta trocar de nome no launcher, o registro do jogador vai junto. Obrigatório por padrão
  (`gameAccounts.required`; `GAME_ACCOUNTS=off` desliga, por exemplo numa LAN de teste sem internet).
  Recusado (`kick`) sem token, com token inválido/expirado, ou se o nome for de outra conta.
- `name`: só vale com as contas do jogo desligadas.

- `version` = `Game.game_version()`. Com `strictVersion`, maior.menor tem de ser igual à do servidor.
- `token`: com as contas do jogo desligadas, o primeiro login **reserva o nome** e o `welcome`
  traz um `token` que o cliente deve guardar **por servidor** (ex.: em `user://servers.cfg`) e
  mandar sempre. Sem ele, o nome não pode ser usado de novo (um admin libera com `/resetauth <nome>`).
  Com as contas ligadas, ele só serve uma vez: um nome reservado antes das contas passa para a conta
  que entrar com o token antigo.
- `password`: a senha do servidor, só se o dono pôs uma (veja `password` em `/status`); não é a da conta.

Servidor → cliente:

```json
{
  "t": "welcome", "proto": 1, "id": 3, "name": "Kairo",
  "token": "só no primeiro login, com as contas do jogo desligadas",
  "server": { "name": "...", "motd": "..." },
  "world": { "name": "...", "seed": 123, "mode": 0, "type": 0, "terrain_enabled": true,
             "imported": false, "gen_version": 3, "game_version": "1.1.0" },
  "time": 0.1, "dayMinutes": 15, "viewDistance": 8, "op": false,
  "you": { "p": [x, y, z] | null, "r": [yaw, pitch], "f": 0, "data": { } },
  "players": [ { "id": 2, "name": "Ana", "p": [x, y, z] | null, "r": [yaw, pitch], "f": 0 } ]
}
```

- O `welcome` também traz `epoch`, `spawn` (o spawn do mundo ou `null`) e `worlds: [{id, name}]`,
  e `world.id` diz em qual mundo você está. Todo login começa no mundo de entrada (lobby).
- Mundos com `terrain_enabled: false` (lobby, minigames, "Vazio") não geram terreno: tudo o que
  existe vem nas mensagens `chunk`.
- `you.p == null`: jogador novo num mundo sem spawn definido. O cliente acha o chão como num mundo
  novo e manda a posição no primeiro `move`.
- `you.data`: o que o cliente mandou por último em `data` (inventário, vida...).

Se o login falhar, chega `{ "t": "kick", "reason": "..." }` e a conexão fecha.

## Cliente → servidor

| t | campos | uso |
|---|---|---|
| `move` | `p: [x,y,z]`, `r: [yaw,pitch]`, `f: int` | posição dos pés, ~10–20 vezes/s. Mande uma logo após o `welcome` (os pedidos de chunk são conferidos contra ela). `f`: bit 0 = voando |
| `ready` | `epoch` | depois de um `world`: a cena do mundo novo está montada. Até ele, o servidor descarta edições, movimentos e pedidos de chunk (são do mundo anterior) |
| `respawn` | `p: [x,y,z]` | renasceu: aceito só perto do `spawn` salvo em `data`, do spawn do servidor ou da primeira posição; senão vem `teleport` de volta |
| `want` | `c: [[cx,cz], ...]` (até 256) | pede as alterações dos chunks ao carregá-los. Só chunks até `viewDistance + 2` do jogador |
| `block` | `x, y, z, b: "nome"` | quebrar = `b: "air"` |
| `blocks` | `l: [[x,y,z,"nome"], ...]` (até 4096) | edição em massa (editor). Só criativo ou op |
| `paint` | `x, y, z, f: 0..5, c: [r,g,b,a] \| null` | pintar uma face (`null` limpa) |
| `chat` | `m: "texto"` | começando com `/` vira comando |
| `data` | `d: { ... }` (até 64 KB) | estado só do cliente para o servidor guardar. O jogo manda `inventory`/`armor` como `[["nome_do_item", qtd, dano] \| null, ...]` (por nome, nunca por id), `health`, `hunger`, `spawn: [x,y,z]` |
| `ping` | `n: any` | responde `pong` com o mesmo `n` (para medir latência) |
| `menu_open` | `id` | pede um menu: `main`, `games`, `shop`, `cat:<categoria>`, `profile`, `profile:<nome>` |
| `menu_click` | `menu, item` | clicou no cartão `item` do menu `menu`; o servidor responde com o menu atualizado |

## Servidor → cliente

| t | campos | quando |
|---|---|---|
| `chunk` | `cx, cz, pal: [nomes], b: [lx,lz,y,i, ...], p: [lx,lz,y,face,r,g,b,a, ...]` | resposta a `want` (sempre vem, mesmo vazio). `i` indexa `pal` |
| `block` | `x, y, z, b, by` | alguém por perto alterou um bloco |
| `blocks` | `l: [[x,y,z,"nome"], ...], by` | edição em massa |
| `block_reject` | `x, y, z, why` | sua edição foi recusada: desfaça localmente |
| `blocks_reject` | `l: [x,y,z, ...]` | itens recusados de um `blocks` |
| `paint` / `paint_reject` | como acima | |
| `moves` | `l: [id,x,y,z,yaw,pitch,f, ...]` (grupos de 7) | posições dos jogadores próximos, a cada tick |
| `join` | `id, name, p, r, f` | alguém entrou |
| `leave` | `id` | alguém saiu |
| `teleport` | `p: [x,y,z]`, `r?`, `ground?` | o servidor moveu você (comando `/tp` ou correção de velocidade). `ground: true`: o servidor não sabe a altura do terreno; ponha o jogador no chão da coluna x, z quando o chunk carregar (a primeira posição perto dela é aceita com qualquer altura) |
| `chat` | `m`, `from?`, `id?`, `sys?`, `private?`, `fmt?`, `mc?` | `sys: true` = mensagem do sistema. `fmt`: o nome com patente/emblema/título/cor em códigos `&x`; `mc`: cor da mensagem (`#rrggbb`) |
| `time` | `v: 0..1`, `lock?` | hora do dia (a cada 10 s e após `/time`). Igual a `time_of_day` do jogo. `lock: true` = mundo "sempre dia": não avance a hora (o `world.time_locked` do welcome diz o mesmo) |
| `op` | `v: bool` | ganhou/perdeu permissão de admin |
| `world` | os mesmos campos do `welcome` (sem `token`) | o servidor levou você para outro mundo (portal, `/world`, painel, minigame). Recarregue a cena com esses dados e responda `ready` com o `epoch` |
| `portals` | `l: [{min, max, axis, label, target, name, players}]` | portais do mundo para desenhar (também no `welcome`/`world` como `portals`). `axis`: `x` = moldura ao longo de x; `null` = descubra pela moldura. Chega de novo quando a contagem de jogadores muda |
| `spawn` | `p: [x,y,z]` | o spawn do mundo mudou (`/setworldspawn`, ou o primeiro jogador num mundo de plots sem spawn) |
| `menu` | `id, title, sub, back, coins, items: [{id, name, icon, color, desc, price, state, button}]` ou `close: true` | menu do servidor (loja, perfil, jogos). `state`: `buy`, `owned`, `equipped`, `locked`, `go` (abre outro menu) ou `info` (sem botão). `back`: o menu do botão Voltar |
| `menu_msg` | `m` | aviso dentro do menu aberto (ex.: "Faltam 50 moedas.") |
| `look` | `id, nt: {text, color}, skin` | a aparência de um jogador mudou (emblema/título/cor no nome, skin embutida `builtin:...`). `join` e `players` também trazem `nt` e `skin` |
| `borders` | `l: [[x0, z0, x1, z1, "#cor"], ...]` | retângulos (x1/z1 exclusivos) para desenhar como paredes de luz: bordas dos terrenos no mundo normal. Lista vazia apaga |
| `hud` | `title, lines: [texto], footer?, logo?` ou `clear: true` | placar na lateral (o geral do servidor ou o do minigame). `logo: true` = desenhe o logo do Voxelion no alto. Os textos podem ter cores `&0`–`&9`, `&a`–`&f` (`&r` volta ao normal), no estilo dos códigos de cor clássicos |
| `title` | `text, sub, time, logo?` | título grande no meio da tela por `time` segundos (`logo: true` = logo em cima; o servidor manda um ao entrar) |
| `error` | `m, ref` | mensagem inválida (`ref` = tipo que causou). Erros demais derrubam a conexão |
| `kick` | `reason` | vai ser desconectado |
| `pong` | `n` | |

## Implementação no jogo

`scripts/net_client.gd` (classe `NetClient`). Ele vive na raiz da árvore para sobreviver à troca de
cena e é acessível por `NetClient.current`.

- `World` com `net` ligado não gera um chunk antes de receber o `chunk` dele e dos 8 vizinhos.
  Todo `set_block`/`paint_block` local é repassado, exceto com `net_mute > 0`: eco do servidor,
  líquidos (`liquid_sim.gd`) e neve/gelo do clima (`weather.gd`), que cada cliente simula sozinho.
- A distância de visão fica limitada à `viewDistance` do servidor.
- Os tokens e o último endereço ficam em `user://servers.cfg`.

## Regras do servidor

- **Alcance**: `block`/`paint` a mais de `reach` blocos dos olhos do jogador são recusados (ops ignoram).
- **Velocidade**: deslocamentos acima de `maxSpeed` blocos/s geram `teleport` de volta.
- **Limites**: baldes de fichas para edições, chat e pedidos de chunk (veja `limits` no config).
- Edições, pinturas e posições só são enviadas a quem está perto (`viewDistance` / `entityDistance`).

## HTTP

`GET /status` →
`{ name, motd, protocol, gameVersion, password: bool, players: { online, max, list }, world: { name, mode, type } }`
— útil para uma lista de servidores no menu do jogo.
