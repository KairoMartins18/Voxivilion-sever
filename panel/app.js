// Painel de administração do servidor Voxelion. Sem dependências: fala com /api/admin/*.
// Tudo o que vem do servidor entra na página como texto (textContent), nunca como HTML.

const $ = (sel) => document.querySelector(sel);

// replaceChildren do navegador escreve "null" para itens nulos; aqui eles são só pulados
// (as telas montam listas com partes condicionais: cond ? h(...) : null)
const nativeReplace = Element.prototype.replaceChildren;
Element.prototype.replaceChildren = function (...kids) {
  return nativeReplace.apply(this, kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
};

/** Cria um elemento: h('button', { class: 'x', onclick }, 'texto', filho...) */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

async function api(path, { method = 'GET', body, raw } = {}) {
  const res = await fetch(`/api/admin${path}`, {
    method,
    headers: { 'x-voxelion-admin': '1', ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}) },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    credentials: 'same-origin',
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (res.status === 401 && path !== '/login') {
    showLogin();
    throw new Error('Sessão expirada: entre de novo.');
  }
  if (!res.ok) throw new Error(data?.error ?? `Erro ${res.status}`);
  return data;
}

let toastT;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${err ? ' err' : ''}`;
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.add('hidden'), err ? 6000 : 3000);
}

/** Executa uma ação e mostra o resultado (ou o erro) no aviso. */
async function act(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(okMsg);
    await refresh();
    return r;
  } catch (e) {
    toast(e.message, true);
    return null;
  }
}

const fmtTime = (s) => {
  const d = Math.floor(s / 86400);
  const hh = Math.floor((s % 86400) / 3600);
  const mm = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${hh}h` : hh ? `${hh}h ${mm}min` : `${mm}min`;
};
const fmtBytes = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} KB`);
const MODES = ['Sobrevivência', 'Criativo'];
const GAME_LABEL = { build_battle: 'Build Battle', oneblock: 'OneBlock', skyblock: 'Skyblock', plots: 'Plots', lobby: 'Lobby' };

// ---------------------------------------------------------------------------
// Login e navegação
// ---------------------------------------------------------------------------

function showLogin() {
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  $('#login-password').focus();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  try {
    await api('/login', { method: 'POST', body: { password: $('#login-password').value } });
    $('#login-password').value = '';
    start();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

$('#logout').addEventListener('click', async () => {
  await api('/logout', { method: 'POST' }).catch(() => {});
  location.reload();
});

let tab = 'overview';
for (const b of document.querySelectorAll('.side button[data-tab]')) {
  b.addEventListener('click', () => {
    tab = b.dataset.tab;
    for (const o of document.querySelectorAll('.side button[data-tab]')) o.classList.toggle('active', o === b);
    for (const s of document.querySelectorAll('main section')) s.classList.toggle('hidden', s.id !== `tab-${tab}`);
    refresh();
  });
}

// ---------------------------------------------------------------------------
// Dados
// ---------------------------------------------------------------------------

const state = { overview: null, worlds: [], presets: [], settings: null, players: null, lists: null, defaultWorld: '' };

async function refresh() {
  try {
    state.overview = await api('/overview');
    $('#server-name').textContent = state.overview.name;
    if (['worlds', 'minigames', 'players', 'settings', 'overview'].includes(tab)) {
      const w = await api('/worlds');
      state.worlds = w.worlds;
      state.defaultWorld = w.default;
    }
    if (tab === 'players') state.players = await api('/players');
    if (tab === 'moderation') state.lists = await api('/lists');
    if (tab === 'settings') state.settings = await api('/settings');
    render();
  } catch (e) {
    toast(e.message, true);
  }
}

function render() {
  if (tab === 'overview') renderOverview();
  if (tab === 'players') renderPlayers();
  if (tab === 'worlds') renderWorlds();
  if (tab === 'minigames') renderMinigames();
  if (tab === 'moderation') renderModeration();
  if (tab === 'settings') renderSettings();
  if (tab === 'backup') renderBackup().catch((e) => toast(e.message, true));
}

// Não redesenha enquanto o admin digita (o refresh periódico apagaria o campo)
const typing = () => document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
const openDetails = () => new Set([...document.querySelectorAll('details[open]')].map((d) => d.dataset.key));

// ---------------------------------------------------------------------------
// Visão geral
// ---------------------------------------------------------------------------

function stat(label, value, extra) {
  return h('div', { class: 'card stat' }, h('div', { class: 'l' }, label), h('div', { class: 'v' }, value), extra ? h('div', { class: 'muted' }, extra) : null);
}

function renderOverview() {
  const o = state.overview;
  const mc = o.minecraft;
  const sec = $('#tab-overview');
  sec.replaceChildren(
    h('h2', {}, 'Visão geral'),
    h('div', { class: 'cards' },
      stat('Jogadores', `${o.players.online}/${o.players.max}`),
      stat('Mundos', o.worlds, `entrada: ${o.defaultWorld}`),
      stat('Ligado há', fmtTime(o.uptime)),
      stat('Memória', `${o.memoryMB} MB`),
      stat('Minecraft', mc.enabled ? (mc.running ? 'Ligado' : 'Erro') : 'Desligado', mc.enabled ? (mc.running ? `porta ${mc.port}` : mc.error ?? '') : 'modo de compatibilidade'),
    ),
    o.database ? dbCheck(o.database) : null,
    storageCard(o.storage),
    h('div', { class: 'card' }, h('h3', {}, 'Online agora'), playersTable(o.online, false)),
    h('div', { class: 'card' }, h('h3', {}, 'Mundos'),
      h('table', {},
        h('tr', {}, h('th', {}, 'Mundo'), h('th', {}, 'Tipo'), h('th', {}, 'Jogadores')),
        state.worlds.map((w) => h('tr', {}, h('td', {}, w.name, ' ', h('span', { class: 'muted' }, `(${w.id})`)), h('td', {}, worldTags(w)), h('td', {}, w.players.length))),
      ),
    ),
  );
}

function storageCard(st) {
  const last = st?.lastBackup;
  return h('div', { class: 'card' },
    h('h3', {}, 'Armazenamento e backups'),
    st?.persistent === false
      ? h('p', {}, h('span', { class: 'tag warn' }, 'Disco temporário'), ' Os mundos NÃO estão num volume persistente: o próximo deploy apaga tudo. Monte o disco da plataforma em /srv (no Render: Disk com mount path /srv).')
      : h('p', { class: 'muted' }, st?.persistent ? 'Mundos num volume persistente: sobrevivem aos deploys.' : 'Rodando fora da nuvem: os mundos ficam na pasta do servidor.'),
    h('p', { class: 'muted' }, last ? `Último backup: ${new Date(last.at).toLocaleString('pt-BR')} (${last.reason}), ${last.files.length} mundo(s)${last.error ? ` · ERRO: ${last.error}` : ''}` : 'Nenhum backup ainda.', ` · pasta ${st?.backupsDir ?? ''}`),
    h('div', { class: 'row' },
      h('button', { class: 'small', onclick: () => act(() => api('/backups', { method: 'POST' }), 'Backup feito') }, 'Fazer backup agora'),
      h('button', { class: 'small', onclick: async () => {
        const r = await api('/backups');
        const box = $('#backup-list');
        box.replaceChildren(r.list.length ? h('table', {}, r.list.slice(0, 30).map((b) => h('tr', {}, h('td', {}, h('a', { href: `/api/admin/backups/${b.file}` }, b.file)), h('td', {}, fmtBytes(b.size))))) : h('p', { class: 'muted' }, 'Nenhum backup.'));
      } }, 'Ver backups'),
    ),
    h('div', { id: 'backup-list' }),
  );
}

function worldTags(w) {
  return [
    w.id === state.defaultWorld ? h('span', { class: 'tag on' }, 'entrada') : null,
    w.minigame ? h('span', { class: 'tag accent' }, GAME_LABEL[w.minigame] ?? w.minigame) : null,
    w.protected ? h('span', { class: 'tag warn' }, 'protegido') : null,
    h('span', { class: 'tag' }, MODES[w.mode] ?? '?'),
    h('span', { class: 'tag' }, w.terrain ? (w.imported ? 'importado' : 'terreno gerado') : 'vazio'),
  ];
}

// ---------------------------------------------------------------------------
// Jogadores
// ---------------------------------------------------------------------------

function playersTable(list, actions) {
  if (!list.length) return h('p', { class: 'muted' }, 'Ninguém online.');
  return h('table', {},
    h('tr', {}, h('th', {}, 'Nome'), h('th', {}, 'Mundo'), h('th', {}, 'Moedas'), h('th', {}, 'Posição'), h('th', {}, 'IP'), actions ? h('th', {}, 'Ações') : null),
    list.map((p) =>
      h('tr', {},
        h('td', {}, p.name, ' ', p.op ? h('span', { class: 'tag accent' }, 'op') : null, p.kind === 'minecraft' ? h('span', { class: 'tag' }, 'Minecraft') : null),
        h('td', {}, p.world),
        h('td', {}, `${p.coins ?? 0} ⛃`, p.rank ? h('span', { class: 'tag accent' }, p.rank) : null),
        h('td', { class: 'muted' }, p.pos ? p.pos.join(', ') : '-'),
        h('td', { class: 'muted' }, p.ip),
        actions ? h('td', {}, playerActions(p)) : null,
      ),
    ),
  );
}

function playerActions(p) {
  const sel = h('select', {}, state.worlds.map((w) => h('option', { value: w.id, selected: w.id === p.world }, w.id)));
  const post = (action, body = {}) => api(`/players/${p.name}/${action}`, { method: 'POST', body });
  return h('div', { class: 'row' },
    sel,
    h('button', { class: 'small', onclick: () => act(() => post('send', { world: sel.value }), `${p.name} enviado para ${sel.value}`) }, 'Enviar'),
    h('button', { class: 'small', onclick: () => { const n = Number(prompt(`Moedas para ${p.name} (negativo tira):`, '100')); if (n) act(() => post('coins', { amount: n }), `${n > 0 ? '+' : ''}${n} moedas para ${p.name}`); } }, 'Moedas'),
    h('button', { class: 'small', onclick: () => { const text = prompt(`Mensagem para ${p.name}:`); if (text) act(() => post('message', { text }), 'Mensagem enviada'); } }, 'Mensagem'),
    h('button', { class: 'small', onclick: () => act(() => post(p.op ? 'deop' : 'op'), p.op ? 'Op removido' : `${p.name} agora é op`) }, p.op ? 'Tirar op' : 'Dar op'),
    h('button', { class: 'small danger', onclick: () => { const reason = prompt(`Motivo para expulsar ${p.name}:`, ''); if (reason !== null) act(() => post('kick', { reason }), `${p.name} expulso`); } }, 'Expulsar'),
    h('button', { class: 'small danger', onclick: () => { const reason = prompt(`Banir ${p.name}? Motivo:`, ''); if (reason !== null) act(() => post('ban', { reason }), `${p.name} banido`); } }, 'Banir'),
  );
}

function renderPlayers() {
  if (typing()) return;
  const { online, known } = state.players;
  known.sort((a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen)));
  const accSearch = h('input', { placeholder: 'procurar conta', value: state.accSearch ?? '' });
  const accBox = h('div', {});
  const loadAccounts = async () => {
    state.accSearch = accSearch.value;
    const r = await api(`/accounts?q=${encodeURIComponent(accSearch.value)}`);
    state.db = r.status;
    state.accList = r.list;
    drawAccounts(r);
  };
  const drawAccounts = (r) => {
    accBox.replaceChildren(r.list.length
      ? h('table', {},
        h('tr', {}, h('th', {}, 'Nome'), h('th', {}, 'Conta'), h('th', {}, 'Moedas'), h('th', {}, 'Último login'), h('th', {}, '')),
        r.list.map((a) => h('tr', {},
          h('td', {}, a.name),
          h('td', {}, a.hasPassword ? h('span', { class: 'tag on' }, 'com senha') : h('span', { class: 'tag' }, 'só token')),
          h('td', {}, `${a.coins} ⛃`),
          h('td', { class: 'muted' }, a.lastLogin ? new Date(a.lastLogin).toLocaleString('pt-BR') : '-'),
          h('td', {}, h('button', { class: 'small danger', onclick: () => confirm(`Tirar a senha e o token de ${a.name}? O próximo login com esse nome fica com ele.`) && act(() => api(`/accounts/${a.name}/reset`, { method: 'POST' }), `Conta de ${a.name} liberada`).then(loadAccounts) }, 'Liberar nome')),
        )))
      : h('p', { class: 'muted' }, 'Nenhuma conta.'));
  };
  accSearch.addEventListener('change', loadAccounts);
  if (state.accList) drawAccounts({ list: state.accList });
  loadAccounts().catch(() => {});
  $('#tab-players').replaceChildren(
    h('h2', {}, 'Jogadores'),
    h('div', { class: 'card' }, h('h3', {}, 'Contas (banco de dados)'),
      h('p', { class: 'muted' }, 'Quem cria conta (/conta criar no jogo) entra de qualquer computador com a senha. "Liberar nome" serve para quem esqueceu a senha.'),
      h('div', { class: 'row' }, accSearch, h('button', { class: 'small', onclick: loadAccounts }, 'Procurar')),
      accBox),
    h('div', { class: 'card' }, h('h3', {}, `Online (${online.length})`), playersTable(online, true)),
    h('div', { class: 'card' }, h('h3', {}, `Já entraram (${known.length})`),
      h('table', {},
        h('tr', {}, h('th', {}, 'Nome'), h('th', {}, 'Último mundo'), h('th', {}, 'Moedas'), h('th', {}, 'Visto por último'), h('th', {}, 'Primeira vez')),
        known.map((k) => h('tr', {}, h('td', {}, k.name), h('td', {}, k.world ?? '-'), h('td', {}, `${k.coins ?? 0} ⛃`), h('td', { class: 'muted' }, k.lastSeen ? new Date(k.lastSeen).toLocaleString('pt-BR') : '-'), h('td', { class: 'muted' }, k.firstJoin ? new Date(k.firstJoin).toLocaleDateString('pt-BR') : '-'))),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// Mundos
// ---------------------------------------------------------------------------

let createPreset = 'normal';

function renderWorlds() {
  if (typing()) return;
  const keepOpen = openDetails();
  $('#tab-worlds').replaceChildren(
    h('h2', {}, 'Mundos'),
    h('div', { class: 'grid2' }, state.worlds.map((w) => worldCard(w, keepOpen))),
    createWorldCard(),
    uploadCard(),
  );
}

function vec(prefix, v) {
  return ['x', 'y', 'z'].map((a, i) => h('input', { type: 'number', step: 'any', placeholder: a, value: v?.[i] ?? '', 'data-v': `${prefix}${i}` }));
}
const readVec = (root, prefix) => [0, 1, 2].map((i) => root.querySelector(`[data-v="${prefix}${i}"]`).value);

function worldCard(w, keepOpen) {
  const patch = (body, msg) => act(() => api(`/worlds/${w.id}`, { method: 'PATCH', body }), msg);
  const card = h('div', { class: 'card' });
  const spawnRow = h('div', { class: 'row' }, ...vec('s', w.spawn), h('button', { class: 'small', onclick: () => patch({ spawn: readVec(card, 's') }, 'Spawn salvo') }, 'Salvar spawn'));
  const portals = h('div', {}, (w.portals ?? []).map((p, i) => portalRow(w, p, i)));
  card.append(
    h('div', { class: 'world-head' },
      h('div', {}, h('h3', {}, w.name), h('div', { class: 'muted' }, `${w.id} · seed ${w.seed} · ${w.disk.regions} região(ões), ${fmtBytes(w.disk.bytes)}`)),
      h('div', {}, `${w.players.length} online`),
    ),
    h('div', {}, worldTags(w)),
    h('div', { class: 'row', style: 'margin-top:12px;flex-wrap:wrap' },
      w.id !== state.defaultWorld ? h('button', { class: 'small', onclick: () => act(() => api('/settings', { method: 'PUT', body: { defaultWorld: w.id } }), `"${w.id}" agora é o mundo de entrada`) }, 'Usar como entrada') : null,
      h('button', { class: 'small', onclick: () => patch({ protected: !w.protected }, w.protected ? 'Proteção desligada' : 'Mundo protegido: só ops constroem') }, w.protected ? 'Desproteger' : 'Proteger'),
      h('select', { class: 'small', onchange: (e) => patch({ mode: Number(e.target.value) }, 'Modo alterado (quem está lá recarrega)') }, MODES.map((m, i) => h('option', { value: i, selected: w.mode === i }, m))),
      h('a', { href: `/api/admin/worlds/${w.id}/download` }, h('button', { class: 'small' }, 'Baixar .zip')),
      h('button', { class: 'small danger', onclick: () => confirm(`Apagar o mundo "${w.name}"? (Fica uma cópia em worlds/.lixeira)`) && act(() => api(`/worlds/${w.id}`, { method: 'DELETE' }), 'Mundo apagado') }, 'Apagar'),
    ),
    h('details', { 'data-key': `spawn-${w.id}`, open: keepOpen.has(`spawn-${w.id}`) },
      h('summary', {}, 'Spawn, vazio e nome'),
      h('label', {}, 'Ponto de nascimento (vazio = o jogo acha o chão)'), spawnRow,
      h('div', { class: 'form', style: 'margin-top:10px' },
        h('label', {}, 'Nome', h('input', { value: w.name, 'data-f': 'name' })),
        h('label', {}, 'Abaixo de Y volta ao spawn', h('input', { type: 'number', value: w.voidY ?? '', placeholder: 'desligado', 'data-f': 'voidY' })),
        h('button', { onclick: () => patch({ name: card.querySelector('[data-f=name]').value, voidY: card.querySelector('[data-f=voidY]').value }, 'Salvo') }, 'Salvar'),
      ),
    ),
    h('details', { 'data-key': `portals-${w.id}`, open: keepOpen.has(`portals-${w.id}`) },
      h('summary', {}, `Portais (${(w.portals ?? []).length})`),
      h('p', { class: 'muted' }, 'Quem entra na caixa (min/max) vai para o mundo de destino.'),
      portals,
      h('div', { class: 'row' },
        h('button', { class: 'small', onclick: () => { portals.append(portalRow(w, { label: '', target: '', min: w.spawn ?? [0, 64, 0], max: w.spawn ?? [0, 64, 0] }, portals.children.length)); } }, '+ Portal'),
        h('button', { class: 'small primary', onclick: () => patch({ portals: [...portals.children].map(readPortal) }, 'Portais salvos') }, 'Salvar portais'),
      ),
    ),
    h('details', { 'data-key': `replace-${w.id}`, open: keepOpen.has(`replace-${w.id}`) },
      h('summary', {}, 'Substituir por um .zip'),
      uploadForm(w.id, true),
    ),
  );
  return card;
}

function portalRow(w, p, i) {
  const targets = state.worlds.filter((o) => o.id !== w.id);
  return h('div', { class: 'form portal', style: 'margin-bottom:10px' },
    h('label', {}, 'Nome', h('input', { value: p.label ?? '', 'data-p': 'label' })),
    h('label', {}, 'Destino', h('select', { 'data-p': 'target' }, h('option', { value: '' }, '(nenhum)'), targets.map((o) => h('option', { value: o.id, selected: o.id === p.target }, o.id)))),
    h('label', {}, 'Min (x y z)', h('input', { value: (p.min ?? []).join(' '), 'data-p': 'min' })),
    h('label', {}, 'Max (x y z)', h('input', { value: (p.max ?? []).join(' '), 'data-p': 'max' })),
    h('button', { class: 'small danger', onclick: (e) => e.target.closest('.portal').remove() }, 'Remover'),
  );
}

function readPortal(row) {
  const v = (k) => row.querySelector(`[data-p=${k}]`).value;
  const nums = (k) => v(k).trim().split(/[\s,;]+/).map(Number);
  return { label: v('label'), target: v('target'), min: nums('min'), max: nums('max') };
}

function createWorldCard() {
  const card = h('div', { class: 'card' }, h('h3', {}, 'Novo mundo'));
  const grid = h('div', { class: 'grid2', style: 'margin-bottom:14px' });
  const draw = () =>
    grid.replaceChildren(
      ...state.presets.map((p) =>
        h('div', { class: `preset${p.id === createPreset ? ' sel' : ''}`, onclick: () => { createPreset = p.id; draw(); } }, h('b', {}, p.label, p.minigame ? ' 🎮' : ''), h('span', {}, p.description)),
      ),
    );
  draw();
  const id = h('input', { placeholder: 'ex.: lobby, build, oneblock', pattern: '[a-z0-9_-]{1,32}' });
  const name = h('input', { placeholder: 'Nome que aparece no jogo' });
  const seed = h('input', { placeholder: 'vazio = aleatória' });
  const mode = h('select', {}, h('option', { value: '' }, 'Padrão do preset'), MODES.map((m, i) => h('option', { value: i }, m)));
  card.append(
    grid,
    h('div', { class: 'form' },
      h('label', {}, 'Id (pasta)', id),
      h('label', {}, 'Nome', name),
      h('label', {}, 'Seed (mundos com terreno)', seed),
      h('label', {}, 'Modo', mode),
      h('button', { class: 'primary', onclick: () => act(() => api('/worlds', { method: 'POST', body: { id: id.value.trim(), preset: createPreset, name: name.value.trim(), seed: seed.value, mode: mode.value } }), 'Mundo criado') }, 'Criar mundo'),
    ),
  );
  return card;
}

function uploadForm(fixedId, replace) {
  const id = h('input', { placeholder: 'id do mundo', value: fixedId ?? '', disabled: !!fixedId });
  const file = h('input', { type: 'file', accept: '.zip,application/zip' });
  const lobby = h('input', { type: 'checkbox' });
  const status = h('span', { class: 'muted' });
  const btn = h('button', { class: 'primary' }, replace ? 'Substituir' : 'Enviar');
  btn.addEventListener('click', async () => {
    const f = file.files[0];
    if (!f) return toast('Escolha um arquivo .zip.', true);
    if (replace && !confirm('Substituir este mundo? O atual vai para worlds/.lixeira.')) return;
    btn.disabled = true;
    status.textContent = `Enviando ${fmtBytes(f.size)}...`;
    const q = new URLSearchParams({ id: (fixedId ?? id.value).trim(), replace: replace ? '1' : '0', lobby: lobby.checked ? '1' : '0' });
    await act(() => api(`/worlds/import?${q}`, { method: 'POST', raw: f }), 'Mundo enviado');
    btn.disabled = false;
    status.textContent = '';
  });
  return h('div', { class: 'form' },
    fixedId ? null : h('label', {}, 'Id (pasta)', id),
    h('label', {}, 'Arquivo .zip', file),
    h('label', { class: 'check' }, lobby, 'Usar como lobby (entrada, protegido)'),
    btn,
    status,
  );
}

function uploadCard() {
  return h('div', { class: 'card' },
    h('h3', {}, 'Enviar mundo (.zip)'),
    h('p', { class: 'muted' },
      'Zipe a pasta de um mundo do jogo (Windows: %APPDATA%\\Godot\\app_userdata\\Voxelion\\worlds\\<mundo>). ',
      'Bom para um lobby feito no singleplayer: construa lá, zipe e envie aqui marcando "usar como lobby".'),
    uploadForm(null, false),
  );
}

// ---------------------------------------------------------------------------
// Minigames
// ---------------------------------------------------------------------------

const STATE_LABEL = {
  waiting: ['Aguardando jogadores', ''], countdown: ['Contagem', 'warn'], playing: ['Em partida', 'on'], ended: ['Resultado', 'accent'],
  building: ['Construindo', 'on'], voting: ['Votação', 'accent'], results: ['Resultado', 'accent'],
};
let gameCategory = 'Todos';
const catalogOf = (type) => (state.catalog ?? []).find((c) => c.type === type) ?? { type, label: GAME_LABEL[type] ?? type, icon: '◆', color: '#8b6cff', desc: '', category: 'Outros' };

function renderMinigames() {
  if (typing()) return;
  const keepOpen = openDetails();
  const presets = new Set(state.presets.map((p) => p.id));
  const all = (state.catalog ?? []).filter((c) => presets.has(c.type));
  const cats = ['Todos', ...new Set(all.map((c) => c.category))];
  const shown = all.filter((c) => gameCategory === 'Todos' || c.category === gameCategory);
  const games = state.worlds.filter((w) => w.minigame);
  const create = (c) => act(async () => {
    const id = uniqueId(c.type);
    await api('/worlds', { method: 'POST', body: { id, preset: c.type } });
  }, `${c.label} criado: o mundo aparece em "Seus minigames" e no menu Jogos (tecla N)`);
  $('#tab-minigames').replaceChildren(
    h('h2', {}, 'Minigames'),
    h('div', { class: 'card' },
      h('h3', {}, 'Seus minigames ', h('span', { class: 'tag' }, String(games.length))),
      games.length ? null : h('p', { class: 'muted' }, 'Nenhum ainda: escolha um no catálogo abaixo e clique em Criar.'),
      h('div', { class: 'grid2' }, games.map((w) => gameCard(w, keepOpen))),
    ),
    h('div', { class: 'card' },
      h('h3', {}, 'Catálogo'),
      h('p', { class: 'muted' }, 'Cada jogo cria um mundo próprio, já com a arena e as regras. Os jogadores entram pelo menu Jogos (tecla N), por /world <id> ou por um portal do lobby. As opções de cada um ficam em "Seus minigames".'),
      h('div', { class: 'chips' }, cats.map((c) => h('button', { class: `chip${c === gameCategory ? ' sel' : ''}`, onclick: () => { gameCategory = c; renderMinigames(); } }, c))),
      h('div', { class: 'game-grid' }, shown.map((c) => {
        const mine = games.filter((w) => w.minigame === c.type).length;
        return h('div', { class: 'game-tile', style: `--c:${c.color}` },
          h('div', { class: 'gt-icon' }, c.icon),
          h('div', { class: 'gt-body' },
            h('b', {}, c.label),
            h('span', { class: 'muted' }, c.desc),
            h('div', { class: 'gt-tags' },
              h('span', { class: 'tag' }, c.category),
              (c.mode === 1 ? 'Criativo' : 'Sobrevivência') !== c.category ? h('span', { class: 'tag' }, c.mode === 1 ? 'Criativo' : 'Sobrevivência') : null,
              c.arena ? h('span', { class: 'tag' }, c.solo ? 'Dá para jogar sozinho' : `${c.minPlayers}+ jogadores`) : null,
              mine ? h('span', { class: 'tag on' }, `${mine} criado(s)`) : null,
            ),
          ),
          h('button', { class: 'small primary', onclick: () => create(c) }, mine ? 'Criar outro' : 'Criar'),
        );
      })),
    ),
  );
}

function uniqueId(base) {
  const ids = new Set(state.worlds.map((w) => w.id));
  if (!ids.has(base)) return base;
  let i = 2;
  while (ids.has(`${base}${i}`)) i++;
  return `${base}${i}`;
}

/** Campo do formulário de opções, a partir da descrição que o servidor manda. */
function optionField(k, o, v) {
  let input;
  if (o.type === 'bool') input = h('input', { type: 'checkbox', checked: !!v, 'data-g': k, 'data-t': 'bool' });
  else if (o.type === 'select') input = h('select', { 'data-g': k }, (o.choices ?? []).map(([val, text]) => h('option', { value: val, selected: String(val) === String(v) }, text)));
  else if (o.type === 'list') input = h('textarea', { 'data-g': k, 'data-t': 'list' }, (Array.isArray(v) ? v : []).join('\n'));
  else if (o.type === 'number') input = h('input', { type: 'number', step: 'any', min: o.min, max: o.max, value: v ?? '', 'data-g': k });
  else input = h('input', { value: v ?? '', 'data-g': k, placeholder: o.type === 'block' ? 'nome do bloco, ex.: snow' : '' });
  const help = o.help ? h('small', { class: 'help' }, o.help) : null;
  if (o.type === 'bool') return h('label', { class: 'check opt' }, input, h('span', {}, o.label, help ? h('br') : null, help));
  return h('label', { class: `opt${o.type === 'list' ? ' wide' : ''}` }, o.label, input, help);
}

function gameCard(w, keepOpen) {
  const c = catalogOf(w.minigame);
  const g = w.game ?? {};
  const card = h('div', { class: 'card game-card', style: `--c:${c.color}` });
  const info = [];
  if (w.minigame === 'build_battle') {
    info.push(h('p', { class: 'muted' }, g.theme ? `Tema "${g.theme}" · ` : '', `${g.plots} câmaras · construindo: ${(g.builders ?? []).join(', ') || '-'}`));
    if (g.lastResults) info.push(h('p', { class: 'muted' }, `Última rodada ("${g.lastResults.theme}"): `, g.lastResults.scores.slice(0, 3).map((s, i) => `${i + 1}º ${s.name} (${s.avg})`).join(' · ')));
  }
  if (w.minigame === 'oneblock' || w.minigame === 'skyblock') {
    const isl = g.islands ?? [];
    info.push(isl.length
      ? h('table', {}, h('tr', {}, h('th', {}, 'Jogador'), h('th', {}, w.minigame === 'oneblock' ? 'Blocos' : 'Nível'), h('th', {}, w.minigame === 'oneblock' ? 'Fase' : 'Blocos')),
        isl.slice(0, 8).map((i) => h('tr', {}, h('td', {}, i.name), h('td', {}, w.minigame === 'oneblock' ? i.broken : i.level), h('td', {}, w.minigame === 'oneblock' ? i.phase : i.blocks))))
      : h('p', { class: 'muted' }, 'Ninguém jogou ainda.'));
  }
  if (w.minigame === 'lobby') info.push(h('p', { class: 'muted' }, `${g.zones ?? 0} lojinhas/quiosques · parkour ${g.parkour ? 'sim' : 'não'} · ${g.running ?? 0} no parkour agora`));
  if (w.minigame === 'plots') {
    const cl = g.claims ?? [];
    info.push(h('p', { class: 'muted' }, `${cl.length} terreno(s) com dono${cl.length ? `: ${cl.slice(0, 6).map((x) => x.name).join(', ')}${cl.length > 6 ? '...' : ''}` : ''}`));
  }
  if (c.arena) {
    if (g.state === 'playing') {
      info.push(h('p', { class: 'muted' }, `${g.timeLeft} s restantes · vivos: ${(g.alive ?? []).join(', ') || '-'}`));
      if (g.ranking?.length) info.push(h('p', { class: 'muted' }, 'Agora: ', g.ranking.slice(0, 5).map((r, i) => `${i + 1}º ${r.name}${r.text ? ` (${r.text})` : ''}`).join(' · ')));
    }
    if (g.lastResults) info.push(h('p', { class: 'muted' }, 'Última partida: ', g.lastResults.ranking.slice(0, 3).map((r, i) => `${i + 1}º ${r.name}${r.text ? ` (${r.text})` : ''}`).join(' · ')));
  }
  const st = STATE_LABEL[g.state];
  const opts = w.gameOptions ?? {};
  const cfg = w.gameConfig ?? {};
  const main = Object.entries(opts).filter(([k]) => k in cfg).map(([k, o]) => optionField(k, o, cfg[k]));
  const extra = Object.entries(cfg).filter(([k, v]) => !(k in opts) && v !== null && typeof v !== 'object' || (Array.isArray(v) && !(k in opts) && v.every((x) => typeof x !== 'object')))
    .map(([k, v]) => optionField(k, { label: k, type: Array.isArray(v) ? 'list' : typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'bool' : 'text' }, v));
  const save = () => {
    const gameConfig = {};
    for (const el of card.querySelectorAll('[data-g]')) {
      gameConfig[el.dataset.g] = el.dataset.t === 'bool' ? el.checked : el.dataset.t === 'list' ? el.value.split('\n') : el.value;
    }
    act(() => api(`/worlds/${w.id}`, { method: 'PATCH', body: { gameConfig } }), 'Opções salvas (o minigame reiniciou com elas)');
  };
  card.append(
    h('div', { class: 'world-head' },
      h('div', { class: 'gc-title' }, h('span', { class: 'gt-icon small' }, c.icon), h('div', {}, h('h3', {}, w.name), h('div', { class: 'muted' }, `${c.label} · ${w.id}`))),
      h('div', { style: 'text-align:right' }, st ? h('span', { class: `tag ${st[1]}` }, st[0]) : null, h('div', { class: 'muted' }, `${w.players.length} no mundo`)),
    ),
    ...info,
    h('div', { class: 'row', style: 'flex-wrap:wrap' },
      ['waiting', 'countdown'].includes(g.state) && (c.arena || w.minigame === 'build_battle') ? h('button', { class: 'small primary', onclick: () => act(() => api(`/worlds/${w.id}/game`, { method: 'POST', body: { action: 'start' } }), 'Partida iniciada') }, 'Começar agora') : null,
      h('button', { class: 'small', onclick: () => confirm('Reiniciar o minigame? A partida atual é perdida.') && act(() => api(`/worlds/${w.id}/game`, { method: 'POST', body: { action: 'restart' } }), 'Minigame reiniciado') }, 'Reiniciar'),
    ),
    main.length || extra.length ? h('details', { 'data-key': `game-${w.id}`, open: keepOpen.has(`game-${w.id}`) },
      h('summary', {}, 'Opções'),
      h('div', { class: 'form opts' }, main),
      extra.length ? h('details', { 'data-key': `adv-${w.id}`, open: keepOpen.has(`adv-${w.id}`) }, h('summary', { class: 'muted' }, 'Avançado'), h('div', { class: 'form opts' }, extra)) : null,
      h('div', { class: 'row', style: 'margin-top:12px' }, h('button', { class: 'primary', onclick: save }, 'Salvar opções')),
    ) : null,
  );
  return card;
}

// ---------------------------------------------------------------------------
// Moderação
// ---------------------------------------------------------------------------

function renderModeration() {
  if (typing()) return;
  const L = state.lists;
  const box = (key, title, hint, withReason) => {
    const input = h('input', { placeholder: key === 'ipBans' ? 'IP' : 'Nome do jogador' });
    const reason = withReason ? h('input', { placeholder: 'Motivo (opcional)' }) : null;
    const post = (action, k, r) => act(() => api(`/lists/${key}`, { method: 'POST', body: { action, key: k, reason: r } }), action === 'add' ? 'Adicionado' : 'Removido');
    return h('div', { class: 'card' },
      h('h3', {}, `${title} (${L[key].length})`),
      hint ? h('p', { class: 'muted' }, hint) : null,
      h('div', { class: 'row' }, input, reason, h('button', { class: 'primary', onclick: () => input.value.trim() && post('add', input.value.trim(), reason?.value) }, 'Adicionar')),
      h('table', {}, L[key].map((it) => h('tr', {}, h('td', {}, it.name ?? it.key), h('td', { class: 'muted' }, it.reason ?? ''), h('td', { class: 'muted' }, it.at ? new Date(it.at).toLocaleDateString('pt-BR') : ''), h('td', {}, h('button', { class: 'small danger', onclick: () => post('remove', it.key) }, 'Remover'))))),
    );
  };
  const wl = h('input', { type: 'checkbox', checked: L.whitelistOn, onchange: (e) => act(() => api('/settings', { method: 'PUT', body: { whitelist: e.target.checked } }), e.target.checked ? 'Whitelist ligada' : 'Whitelist desligada') });
  $('#tab-moderation').replaceChildren(
    h('h2', {}, 'Moderação'),
    h('div', { class: 'grid2' },
      box('ops', 'Administradores (ops)', 'Constroem em mundos protegidos e usam todos os comandos.'),
      box('bans', 'Banidos', null, true),
      box('ipBans', 'IPs banidos', null, true),
      h('div', {}, h('label', { class: 'check', style: 'margin-bottom:10px' }, wl, 'Whitelist ligada (só quem está na lista entra)'), box('whitelist', 'Whitelist')),
    ),
  );
}

// ---------------------------------------------------------------------------
// Console
// ---------------------------------------------------------------------------

function startLogs() {
  const log = $('#log');
  const es = new EventSource('/api/admin/logs');
  es.onmessage = (e) => {
    const line = JSON.parse(e.data);
    const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 30;
    const level = line.match(/\] \[(\w+)\]/)?.[1] ?? '';
    log.append(h('span', { class: level }, `${line}\n`));
    while (log.childNodes.length > 1000) log.firstChild.remove();
    if (atBottom) log.scrollTop = log.scrollHeight;
  };
}

$('#cmd-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const line = $('#cmd').value.trim();
  if (!line) return;
  try {
    const r = await api('/command', { method: 'POST', body: { line } });
    $('#cmd-out').textContent = r.output.join('\n') || '(sem resposta)';
    $('#cmd').value = '';
  } catch (err) {
    $('#cmd-out').textContent = err.message;
  }
});

// ---------------------------------------------------------------------------
// Configurações
// ---------------------------------------------------------------------------

function renderSettings() {
  if (typing()) return;
  const s = state.settings;
  const mc = state.overview.minecraft;
  const f = (k, label, type = 'text', extra = {}) => h('label', {}, label, h('input', { type, value: s[k], 'data-s': k, ...extra }));
  const card = h('div', { class: 'card' },
    h('h3', {}, 'Servidor'),
    h('div', { class: 'form' },
      f('serverName', 'Nome do servidor'),
      f('motd', 'Mensagem de boas-vindas'),
      f('maxPlayers', 'Máximo de jogadores', 'number', { min: 1, max: 500 }),
      f('password', 'Senha para entrar (vazio = aberto)', 'text'),
      h('label', {}, 'Mundo de entrada', h('select', { 'data-s': 'defaultWorld' }, h('option', { value: '' }, '(automático: lobby ou o primeiro)'), s.worlds.map((id) => h('option', { value: id, selected: id === s.defaultWorld }, id)))),
      h('button', { class: 'primary', onclick: () => {
        const body = {};
        for (const el of card.querySelectorAll('[data-s]')) body[el.dataset.s] = el.value;
        act(() => api('/settings', { method: 'PUT', body }), 'Configurações salvas');
      } }, 'Salvar'),
    ),
  );
  const mcOn = h('input', { type: 'checkbox', checked: s.minecraft.enabled });
  const mcPort = h('input', { type: 'number', value: s.minecraft.port, min: 1, max: 65535 });
  const mcCard = h('div', { class: 'card' },
    h('h3', {}, 'Compatibilidade com Minecraft ', h('span', { class: 'tag warn' }, 'em construção')),
    h('p', { class: 'muted' },
      'Com o modo ligado, jogadores do Minecraft Java (offline-mode) vão entrar nos mundos vazios deste servidor ',
      '(lobby e minigames) junto com os jogadores do Voxelion. Mundos com terreno gerado pelo jogo não aparecem para eles.'),
    mc.implemented ? null : h('p', {}, h('span', { class: 'tag warn' }, 'Ainda não funciona'), ' A ponte com o Minecraft é a próxima etapa: por enquanto esta opção só fica salva.'),
    h('label', { class: 'check' }, mcOn, 'Modo de compatibilidade ligado'),
    h('div', { class: 'form', style: 'margin-top:10px' },
      h('label', {}, 'Porta (TCP) para o Minecraft', mcPort),
      h('button', { class: 'primary', onclick: () => act(() => api('/settings', { method: 'PUT', body: { minecraft: { enabled: mcOn.checked, port: Number(mcPort.value) } } }), 'Compatibilidade atualizada') }, 'Aplicar'),
    ),
    h('p', {}, 'Estado: ', mc.enabled ? (mc.running ? h('span', { class: 'tag on' }, `ouvindo na porta ${mc.port}`) : h('span', { class: 'tag warn' }, mc.error ?? 'não iniciou')) : h('span', { class: 'tag' }, 'desligado'), mc.version ? ` · Minecraft ${mc.version}` : ''),
  );
  $('#tab-settings').replaceChildren(h('h2', {}, 'Configurações'), card, safeCard(() => hudCard(s), 'Placar'), mcCard,
    h('p', { class: 'muted' }, 'Exportar, restaurar e o banco de dados ficam em Sistema → Backup e exportação.'));
}

// ---------------------------------------------------------------------------
// Backup e exportação
// ---------------------------------------------------------------------------

const PART_LABEL = { settings: 'Configurações do servidor', lists: 'Ops, bans e whitelist', worlds: 'Configuração dos mundos', blocks: 'Blocos dos mundos', accounts: 'Contas e jogadores' };
let backupBuilt = false;

async function renderBackup() {
  const o = state.overview;
  const status = $('#bk-status');
  if (backupBuilt && status) {
    // só o que muda sozinho: os formulários de exportar/restaurar ficam como estão
    status.replaceChildren(o.database ? dbCheck(o.database) : h('span'), storageCard(o.storage));
    return;
  }
  if (!state.parts) state.parts = await api('/config/parts');
  backupBuilt = true;
  $('#tab-backup').replaceChildren(
    h('h2', {}, 'Backup e exportação'),
    h('div', { id: 'bk-status', class: 'stack' }, o.database ? dbCheck(o.database) : null, storageCard(o.storage)),
    safeCard(exportCard, 'Exportar configuração'),
    safeCard(restoreCard, 'Restaurar'),
    safeCard(databaseCard, 'Banco de dados'),
  );
}

/** Exportar: escolher as partes e os mundos. */
function exportCard() {
  const parts = state.parts.parts;
  const boxes = Object.entries(parts).map(([k, desc]) => ({ k, el: h('input', { type: 'checkbox', checked: k !== 'blocks' }), desc }));
  const allWorlds = h('input', { type: 'checkbox', checked: true });
  const worldBoxes = state.parts.worlds.map((w) => ({ id: w.id, el: h('input', { type: 'checkbox', checked: true }), w }));
  const worldList = h('div', { class: 'checks hidden' }, worldBoxes.map(({ el, w }) => h('label', { class: 'check' }, el, `${w.name} `, h('span', { class: 'muted' }, `(${w.id}${w.minigame ? ` · ${catalogOf(w.minigame).label}` : ''})`))));
  allWorlds.addEventListener('change', () => worldList.classList.toggle('hidden', allWorlds.checked));
  const status = h('span', { class: 'muted' });
  const btn = h('button', { class: 'primary' }, 'Baixar .zip');
  const preset = (keys) => { for (const b of boxes) b.el.checked = keys.includes(b.k); };
  btn.addEventListener('click', async () => {
    const chosen = boxes.filter((b) => b.el.checked).map((b) => b.k);
    if (!chosen.length) return toast('Escolha pelo menos uma parte.', true);
    const q = new URLSearchParams({ parts: chosen.join(',') });
    if (!allWorlds.checked) {
      const ids = worldBoxes.filter((b) => b.el.checked).map((b) => b.id);
      if (!ids.length) return toast('Escolha pelo menos um mundo (ou marque "Todos os mundos").', true);
      q.set('only', ids.join(','));
    }
    btn.disabled = true;
    status.textContent = 'Gerando o pacote...';
    try {
      const res = await fetch(`/api/admin/config/export?${q}`, { credentials: 'same-origin' });
      if (res.status === 401) {
        showLogin();
        throw new Error('Sessão expirada: entre de novo.');
      }
      if (!res.ok || !res.headers.get('content-type')?.includes('zip')) {
        const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
        throw new Error(data?.error ?? `Erro ${res.status} ao exportar`);
      }
      const blob = await res.blob();
      const name = res.headers.get('content-disposition')?.match(/filename="?([^";]+)"?/)?.[1] ?? 'voxelion-config.zip';
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast(`Exportado: ${name} (${fmtBytes(blob.size)})`);
    } catch (e) {
      toast(e.message, true);
    }
    btn.disabled = false;
    status.textContent = '';
  });
  return h('div', { class: 'card' },
    h('h3', {}, 'Exportar configuração'),
    h('p', { class: 'muted' }, 'Gera um .zip para guardar antes de uma atualização ou para montar o servidor em outro lugar. Escolha o que vai junto.'),
    h('div', { class: 'row', style: 'flex-wrap:wrap;margin-bottom:10px' },
      h('span', { class: 'muted' }, 'Atalhos:'),
      h('button', { class: 'small', onclick: () => preset(['settings', 'lists', 'worlds']) }, 'Só configurações'),
      h('button', { class: 'small', onclick: () => preset(['settings', 'lists', 'worlds', 'accounts']) }, 'Configurações + contas'),
      h('button', { class: 'small', onclick: () => preset(Object.keys(parts)) }, 'Tudo (com blocos)'),
    ),
    h('div', { class: 'checks' }, boxes.map(({ el, k, desc }) => h('label', { class: 'check' }, el, h('span', {}, h('b', {}, PART_LABEL[k] ?? k), h('br'), h('small', { class: 'muted' }, desc))))),
    h('div', { style: 'margin-top:12px' },
      h('label', { class: 'check' }, allWorlds, 'Todos os mundos'),
      worldList,
    ),
    h('div', { class: 'row', style: 'margin-top:14px' }, btn, status),
  );
}

/** Restaurar: mostra o que tem no pacote e deixa escolher o que aplicar. */
function restoreCard() {
  const file = h('input', { type: 'file', accept: '.zip,application/zip' });
  const preview = h('div', {});
  file.addEventListener('change', async () => {
    const f = file.files[0];
    preview.replaceChildren();
    if (!f) return;
    preview.append(h('p', { class: 'muted' }, `Lendo ${f.name} (${fmtBytes(f.size)})...`));
    try {
      const r = await api('/config/inspect', { method: 'POST', raw: f });
      preview.replaceChildren(restoreChoices(f, r));
    } catch (e) {
      preview.replaceChildren(h('p', {}, h('span', { class: 'tag warn' }, 'erro'), ` ${e.message}`));
    }
  });
  return h('div', { class: 'card' },
    h('h3', {}, 'Restaurar'),
    h('p', { class: 'muted' }, 'Escolha um .zip exportado: o painel mostra o que tem dentro e você marca o que quer aplicar. O que for restaurado substitui o atual.'),
    h('label', {}, 'Pacote exportado (.zip)', file),
    preview,
  );
}

function restoreChoices(f, r) {
  const avail = {
    settings: r.settings ? `nome, MOTD, senha, placar${r.configFile ? ' e o config.json (vale no próximo reinício)' : ''}` : null,
    lists: r.lists.length ? r.lists.join(', ') : null,
    worlds: r.worlds.length ? `${r.worlds.length} mundo(s)` : null,
    blocks: r.blocks ? 'os blocos vêm junto: o mundo é substituído inteiro' : null,
    accounts: r.accounts || r.players ? `${r.accounts ? 'banco de contas' : ''}${r.accounts && r.players ? ' e ' : ''}${r.players ? `${r.players} jogador(es)` : ''}` : null,
  };
  const boxes = Object.entries(avail).filter(([, v]) => v).map(([k, v]) => ({ k, el: h('input', { type: 'checkbox', checked: true }), v }));
  const worldBoxes = r.worlds.map((w) => ({ id: w.id, el: h('input', { type: 'checkbox', checked: true }), w }));
  const btn = h('button', { class: 'primary' }, 'Restaurar o que está marcado');
  const status = h('span', { class: 'muted' });
  btn.addEventListener('click', async () => {
    const parts = boxes.filter((b) => b.el.checked).map((b) => b.k);
    if (!parts.length) return toast('Marque pelo menos uma parte.', true);
    const only = worldBoxes.filter((b) => b.el.checked).map((b) => b.id);
    if ((parts.includes('worlds') || parts.includes('blocks')) && !only.length) return toast('Marque pelo menos um mundo.', true);
    if (!confirm(`Restaurar ${parts.map((p) => PART_LABEL[p]).join(', ')}? O que vier no pacote substitui o atual.`)) return;
    const q = new URLSearchParams({ parts: parts.join(',') });
    if (only.length && only.length < worldBoxes.length) q.set('only', only.join(','));
    btn.disabled = true;
    status.textContent = 'Restaurando...';
    try {
      const res = await api(`/config/import?${q}`, { method: 'POST', raw: f });
      const done = [res.settings ? 'configurações' : null, res.lists ? `${res.lists} lista(s)` : null,
        res.worlds.length ? `mundos atualizados: ${res.worlds.join(', ')}` : null, res.created.length ? `mundos criados: ${res.created.join(', ')}` : null,
        res.accounts ? 'banco de contas' : null, res.players ? `${res.players} jogador(es)` : null].filter(Boolean);
      toast(`Restaurado: ${done.join(' · ') || 'nada mudou'}`);
      state.parts = null;
      backupBuilt = false;
      await refresh();
    } catch (e) {
      toast(e.message, true);
    }
    btn.disabled = false;
    status.textContent = '';
  });
  return h('div', { class: 'restore' },
    h('p', {}, h('b', {}, r.server ?? 'Servidor'), h('span', { class: 'muted' }, ` · exportado em ${r.exportedAt ? new Date(r.exportedAt).toLocaleString('pt-BR') : '?'} · jogo ${r.gameVersion ?? '?'}`)),
    h('div', { class: 'checks' }, boxes.map(({ el, k, v }) => h('label', { class: 'check' }, el, h('span', {}, h('b', {}, PART_LABEL[k]), h('br'), h('small', { class: 'muted' }, v))))),
    worldBoxes.length ? h('div', { style: 'margin-top:12px' }, h('p', { class: 'muted' }, 'Mundos no pacote:'),
      h('div', { class: 'checks' }, worldBoxes.map(({ el, w }) => h('label', { class: 'check' }, el, `${w.name} `,
        h('span', { class: 'muted' }, `(${w.id}${w.minigame ? ` · ${catalogOf(w.minigame).label}` : ''}${w.regions ? ` · ${w.regions} região(ões)` : ''}) `),
        h('span', { class: `tag ${w.exists ? 'warn' : 'on'}` }, w.exists ? 'substitui' : 'novo'))))) : null,
    h('div', { class: 'row', style: 'margin-top:14px' }, btn, status),
  );
}

/** ✔ ou ✖ do banco de dados (o servidor testa leitura e escrita a cada consulta). */
function dbStatusLine(db) {
  const ok = db.ok ?? (db.connected && !db.error);
  return h('div', { class: `dbcheck ${ok ? 'ok' : 'bad'}` },
    h('span', { class: 'mark' }, ok ? '✔' : '✖'),
    h('div', {},
      h('b', {}, ok ? 'Banco de dados conectado: tudo certo' : 'Banco de dados com problema'),
      h('div', { class: 'muted' }, ok ? `${db.engine} ${db.version ?? ''} · leitura e escrita funcionando` : (db.error ?? 'não conectado')),
    ),
  );
}

function dbCheck(db) {
  return h('div', { class: 'card' },
    dbStatusLine(db),
    h('p', { class: 'muted', style: 'margin:10px 0 0' },
      db.passwordRequired
        ? `Senha obrigatória: todo jogador cria a senha (/registrar) no primeiro login e entra com /login ou com a "Senha da conta". ${db.waiting ? `${db.waiting} na sala de espera agora.` : ''}`
        : 'Senha opcional: o nome fica preso ao token do primeiro computador (auth.required = false ou banco desligado).'),
  );
}

/** Monta um cartão; se ele der erro, mostra o erro no lugar sem apagar o resto da aba. */
function safeCard(make, title) {
  try {
    return make();
  } catch (e) {
    console.error(e);
    return h('div', { class: 'card' }, h('h3', {}, title), h('p', {}, h('span', { class: 'tag warn' }, 'erro'), ` ${e.message}`));
  }
}

/** Banco de dados (SQLite) das contas. */
function databaseCard() {
  const db = state.db ?? state.overview?.database;
  const box = h('div', { class: 'card' }, h('h3', {}, 'Banco de dados das contas'));
  if (!db) {
    api('/accounts').then((r) => {
      state.db = r.status;
      if (tab === 'settings') renderSettings();
    }).catch(() => {});
    box.append(h('p', { class: 'muted' }, 'Carregando...'));
    return box;
  }
  box.append(
    dbStatusLine(db),
    h('p', { class: 'muted' }, `${db.accounts} jogador(es) no banco, ${db.withPassword} com conta (senha) · ${fmtBytes(db.size)} · ${db.file}`),
    h('p', { class: 'muted' }, 'O banco é um arquivo SQLite no mesmo disco dos mundos (sem servidor de banco para instalar). Guarda usuário, senha (só o hash), moedas, itens da loja e estatísticas. Entra nos backups e na exportação de configuração.'),
  );
  return box;
}

// Cores do placar: as mesmas que o jogo desenha (&b, &d...)
const NL = String.fromCharCode(10);
const HUD_COLORS = { 0: '#000', 1: '#22a', 2: '#2a2', 3: '#2aa', 4: '#a22', 5: '#a6f', 6: '#fa2', 7: '#aaa', 8: '#555', 9: '#55f', a: '#5f5', b: '#6ef', c: '#f55', d: '#f6f', e: '#ff5', f: '#fff' };
const HUD_SAMPLE = { server: '', player: 'Jogador', world: 'Lobby', worldId: 'lobby', online: 3, max: 20, here: 2, mode: 'Sobrevivência', time: '08:30', x: 12, y: 65, z: -40, op: '', motd: '' };

function hudText(text, vars) {
  const out = h('div', { class: 'l' });
  const filled = String(text).replace(/\{(\w+)\}/g, (all, k) => (k in vars ? String(vars[k]) : all));
  let color = null;
  for (const part of filled.split(/(&[0-9a-fr])/)) {
    const m = part.match(/^&([0-9a-fr])$/);
    if (m) color = m[1] === 'r' ? null : HUD_COLORS[m[1]];
    else if (part) out.append(h('span', color ? { style: `color:${color}` } : {}, part));
  }
  return out;
}

function hudCard(s) {
  const hud = s.hud;
  const vars = { ...HUD_SAMPLE, server: s.serverName, motd: s.motd };
  const on = h('input', { type: 'checkbox', checked: hud.enabled });
  const logo = h('input', { type: 'checkbox', checked: hud.logo });
  const welcome = h('input', { type: 'checkbox', checked: hud.welcomeTitle });
  const title = h('input', { type: 'text', value: hud.title, maxlength: 64 });
  const lines = h('textarea', { rows: 9 }, hud.lines.join(NL));
  const footer = h('input', { type: 'text', value: hud.footer, maxlength: 64 });
  const preview = h('div', { class: 'hud-preview' });
  const draw = () => {
    preview.replaceChildren(
      logo.checked ? h('img', { src: '/admin/logo.png', alt: '' }) : null,
      h('div', { class: 't' }, hudText(title.value, vars)),
      ...lines.value.split(NL).slice(0, 15).map((l) => hudText(l, vars)),
      footer.value ? h('div', { class: 'f' }, hudText(footer.value, vars)) : null,
    );
    preview.style.opacity = on.checked ? '1' : '.35';
  };
  for (const el of [on, logo, title, lines, footer]) el.addEventListener('input', draw);
  draw();
  return h('div', { class: 'card' },
    h('h3', {}, 'Placar dos jogadores'),
    h('p', { class: 'muted' }, 'Aparece na lateral da tela de quem joga, com o logo do Voxelion. Nos minigames, as linhas são as do jogo (o logo e o rodapé continuam).'),
    h('div', { class: 'hud-layout' },
      h('div', { class: 'form' },
        h('label', { class: 'check' }, on, 'Placar ligado'),
        h('label', { class: 'check' }, logo, 'Mostrar o logo'),
        h('label', { class: 'check' }, welcome, 'Título com o logo ao entrar no servidor'),
        h('label', {}, 'Título', title),
        h('label', { style: 'grid-column:1/-1' }, 'Linhas (uma por linha, até 15)', lines),
        h('label', {}, 'Rodapé', footer),
        h('p', { class: 'muted', style: 'grid-column:1/-1' },
          'Variáveis: {player} {world} {worldId} {online} {max} {here} (no mesmo mundo) {mode} {time} {x} {y} {z} {server}. ',
          'Cores: &b ciano, &d rosa, &5 roxo, &e amarelo, &6 dourado, &a verde, &c vermelho, &9 azul, &7 cinza, &f branco, &r normal.'),
        h('button', { class: 'primary', onclick: () => act(() => api('/settings', { method: 'PUT', body: { hud: { enabled: on.checked, logo: logo.checked, welcomeTitle: welcome.checked, title: title.value, lines: lines.value.split(NL), footer: footer.value } } }), 'Placar salvo') }, 'Salvar placar'),
      ),
      preview,
    ),
  );
}

// ---------------------------------------------------------------------------

let started = false;
async function start() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  if (started) return refresh();
  started = true;
  const pr = await api('/presets');
  state.presets = pr.presets;
  state.catalog = pr.catalog;
  startLogs();
  await refresh();
  setInterval(refresh, 4000);
}

(async () => {
  const info = await fetch('/api/admin/info').then((r) => r.json());
  $('#login-server').textContent = info.name;
  if (!info.enabled) return $('#disabled').classList.remove('hidden');
  if (info.authed) start();
  else showLogin();
})();
