// Peer names follow the dsh session title the user set; peer_rename and /peer-name are gone.
// Design: peer-hub/docs/design/host-name-sync-spec.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPeerCore } from '../lib/core.js';
import { apply } from '../index.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(check, label = 'condition') { for (let i = 0; i < 200; i++) { if (await check()) return; await sleep(25); } assert.fail(`${label} timed out`); }
const sid = hex => `session-${hex}-0000`;

test('DN01 a user-set host title becomes the peer name; generated titles and unaddressable text stay titles', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'peer-name-')), namesFile = join(dir, 'names.json'), got = [];
  const core = createPeerCore({ dir: join(dir, 'run'), pid: process.pid, isAlive: () => true, namesFile,
    agents: { get: id => ({ followup: m => got.push({ id, m }), steer: m => got.push({ id, m }) }) }, makeMessage: (text, source) => ({ content: [{ type: 'text', text }], source }) });
  t.after(() => { core.stop(); rmSync(dir, { recursive: true, force: true }); }); await core.start();
  const a = core.register({ id: sid('aaaa'), cwd: '/w/proj', title: 'Designer', titleKind: 'user' });
  assert.equal(a.name, 'designer'); assert.equal(a.nameSource, 'host');
  const b = core.register({ id: sid('bbbb'), cwd: '/w/proj', title: '讨论登录方案', titleKind: 'provider' });
  assert.equal(b.name, 'proj-bbbb'); assert.equal(b.nameSource, 'auto');
  // The user renames the session in dsh: the peer name follows and survives a restart.
  core.setTitle(sid('bbbb'), 'Reviewer Two', 'user');
  assert.equal(core.get(sid('bbbb')).name, 'reviewer-two');
  assert.equal(JSON.parse(readFileSync(namesFile, 'utf8'))[sid('bbbb')], 'reviewer-two');
  // Not addressable: the title changes and the name returns to <directory>-<id>, here and after a restart.
  core.setTitle(sid('bbbb'), '修复登录', 'user');
  assert.equal(core.get(sid('bbbb')).name, 'proj-bbbb'); assert.equal(core.get(sid('bbbb')).title, '修复登录');
  assert.equal(JSON.parse(readFileSync(namesFile, 'utf8'))[sid('bbbb')], 'proj-bbbb');
  core.setTitle(sid('bbbb'), '修复登录', 'user'); assert.equal(core.get(sid('bbbb')).name, 'proj-bbbb');
  // A taken name gets a suffix once and does not move on repeated title events.
  core.setTitle(sid('bbbb'), 'designer', 'user'); assert.equal(core.get(sid('bbbb')).name, 'designer-2');
  core.setTitle(sid('bbbb'), 'designer', 'user'); assert.equal(core.get(sid('bbbb')).name, 'designer-2');
  // A generated title never renames.
  core.setTitle(sid('aaaa'), 'Auto Summary', 'provider');
  assert.equal(core.get(sid('aaaa')).name, 'designer'); assert.equal(core.get(sid('aaaa')).title, 'Auto Summary');
  // A full, unique title is an address; a duplicate one is ambiguous.
  core.setTitle(sid('bbbb'), '修复登录', 'user');
  const sent = await core.send({ from: sid('aaaa'), to: '修复登录', text: '看一下' });
  assert.equal(sent.ok, true, JSON.stringify(sent)); assert.equal(got.at(-1).id, sid('bbbb'));
  core.register({ id: sid('cccc'), cwd: '/w/proj', title: '修复登录', titleKind: 'provider' });
  assert.equal((await core.send({ from: sid('aaaa'), to: '修复登录', text: '再看一下' })).error, 'ambiguous-peer');
});

test('DN02 the plugin exposes no rename tool or command and follows the host title service and events', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'peer-name-host-')), tools = new Map(), commands = new Map(), listeners = new Map(), disposers = [];
  const agent = id => ({ id, session: { header: { id, cwd: '/tmp/work' }, deriveMessages: () => [{ role: 'user' }] }, followup() {}, steer() {} });
  const one = agent('session-aaaa-root'), two = agent('session-bbbb-root'), agents = [one, two];
  const titles = new Map([[one.session, { title: 'Lead Dev', messageSeqs: [], source: { kind: 'user' } }], [two.session, { title: '排查超时', messageSeqs: [1], source: { kind: 'provider', provider: 'llm' } }]]);
  const ctx = { agents: { list: () => agents, get: id => agents.find(a => a.id === id) }, tools: { register: tool => tools.set(tool.name, tool) },
    on: (name, fn) => listeners.set(name, fn),
    effect(fn, label) { if (label === 'dsh-peer.registry') return; const dispose = fn(); if (dispose) disposers.push(dispose); },
    inject(keys, fn) {
      if (keys[0] === 'commands') fn({ ...ctx, commands: { register: c => { commands.set(c.name, c); return () => {}; } } });
      if (keys[0] === 'sessionTitle') fn({ ...ctx, sessionTitle: { get: session => titles.get(session) } });
    } };
  t.after(() => { disposers.forEach(d => d()); rmSync(dir, { recursive: true, force: true }); });
  apply(ctx, { dir: join(dir, 'run'), namesFile: join(dir, 'names.json') });
  assert.deepEqual([...tools.keys()], ['peer_list', 'peer_send', 'peer_request', 'peer_reply', 'peer_wait']);
  assert.equal(commands.has('peer-name'), false);
  const peers = () => commands.get('peers').handler({ agent: one }).text;
  assert.match(peers(), /lead-dev/); assert.match(peers(), /work-bbbb/);
  // The user renames session two in dsh.
  listeners.get('session/event')(two.session, { type: 'session/title', data: { title: 'qa runner', messageSeqs: [], source: { kind: 'user' } } });
  assert.match(peers(), /qa-runner/); assert.doesNotMatch(peers(), /work-bbbb/);
  // A later generated title does not take the name back.
  listeners.get('session/event')(two.session, { type: 'session/title', data: { title: '另一个自动标题', messageSeqs: [2], source: { kind: 'provider', provider: 'llm' } } });
  assert.match(peers(), /qa-runner/);
});

test('DN03 mixed mode: the centre name follows a host rename and remote peers can address the title', async t => {
  const peerHubDir = process.env.PEER_HUB_DIR || new URL('../../../../peer-hub/', import.meta.url).pathname;
  const { createHubServer } = await import(pathToFileURL(join(peerHubDir, 'server/server.js')));
  const dir = mkdtempSync(join(tmpdir(), 'peer-name-mixed-')), hub = createHubServer({ dir: join(dir, 'centre'), port: 0, limits: { leaseMs: 1500 } }); await hub.start();
  const admin = async (op, args = {}) => (await fetch(hub.url + '/v1/rpc', { method: 'POST', headers: { authorization: `Bearer ${hub.adminToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ op, args }) })).json();
  const cores = {}, got = [];
  async function make(key, id, pid) {
    const minted = await admin('device.create', { name: key }), credentialFile = join(dir, `${key}.credential.json`);
    writeFileSync(credentialFile, JSON.stringify({ ...minted.credential, url: hub.url }), { mode: 0o600 });
    const agent = { session: { deriveMessages: () => [] }, inbox: { nextTurn: [], nextStep: [] }, followup(m) { got.push({ to: key, m }); queueMicrotask(() => core.consume(id, m.source)); }, steer(m) { this.followup(m); } };
    const core = createPeerCore({ dir: join(dir, `${key}-registry`), pid, isAlive: () => true, namesFile: join(dir, `${key}-names.json`),
      agents: { get: x => x === id ? agent : undefined }, makeMessage: (text, source) => ({ content: [{ type: 'text', text }], source }),
      persistMessage: async () => true, hub: { credentialFile, stateDir: join(dir, `${key}-state`), heartbeatMs: 100 } });
    cores[key] = { core, id }; core.register({ id, cwd: `/work/${key}` }); await core.start();
  }
  t.after(async () => { for (const c of Object.values(cores)) await c.core.stop(); await hub.stop(); rmSync(dir, { recursive: true, force: true }); });
  await make('mac', sid('aaaa'), process.pid); await make('vps', sid('cccc'), process.pid + 200000);
  const centre = async id => (await admin('admin.sessions')).sessions.find(s => s.nativeSession === id);
  await until(async () => (await centre(sid('aaaa')))?.online && (await centre(sid('cccc')))?.online, 'both online');
  assert.equal((await centre(sid('aaaa'))).name, 'mac-aaaa');
  cores.mac.core.setTitle(sid('aaaa'), 'Lead Dev', 'user');
  await until(async () => (await centre(sid('aaaa'))).name === 'lead-dev', 'centre name follows the host rename');
  assert.equal((await centre(sid('aaaa'))).title, 'Lead Dev');
  // Stays put across later syncs (0.4.x resent the old requested name forever).
  await sleep(350); assert.equal((await centre(sid('aaaa'))).name, 'lead-dev');
  // The remote device addresses the session by its full title.
  const sent = await cores.vps.core.send({ from: sid('cccc'), to: 'Lead Dev', text: '远端按标题找到你' });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  await until(() => got.some(g => g.to === 'mac'), 'delivered to the renamed session');
});
