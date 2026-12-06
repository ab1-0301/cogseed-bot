import { app, BrowserWindow, Notification, powerMonitor, safeStorage, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { loadLocales } from '../domains/i18n';
import { openIndexDb, openStateDb } from '../infra/db';
import { AppError, hasErrno } from '../infra/errors';
import { importLegacy } from '../infra/legacy-import';
import { dataRoot, userPaths } from '../infra/paths';
import { SecretVault } from '../infra/secrets';
import { createFetch } from '../infra/http';
import { createLogger } from '../infra/logger';
import { isPathAllowed } from '../infra/sandbox';
import { abortable, type Push } from '../infra/events';
import { AuthStore } from '../llm/auth-store';
import { LlmGateway } from '../llm/gateway';
import { loadModelMetadata } from '../llm/catalog';
import { OAuthManager } from '../llm/oauth';
import { ApprovalBroker } from '../orchestration/approval-broker';
import { PermissionPolicy } from '../orchestration/permission-policy';
import { Conversations } from '../orchestration/conversations';
import { RoutineScheduler } from '../orchestration/routine-scheduler';
import { TurnOrchestrator } from '../orchestration/turn-orchestrator';
import { ContextAssembler } from '../orchestration/context-assembler';
import { LocalCliExecutor } from '../runtime/executors/cli';
import { PeerExecutor } from '../runtime/executors/peer';
import { KernelHost } from '../runtime/kernel-host';
import { HookRunner } from '../runtime/hooks';
import { checkpointHooks, toolAuditHooks } from '../orchestration/turn-checkpoint';
import { learningHooks } from '../orchestration/post-turn';
import { ToolRegistry } from '../tools/registry';
import { fileTools } from '../tools/fs';
import { webTool } from '../tools/web';
import { bashTool } from '../tools/bash';
import { skillTool } from '../tools/skill';
import { domainTools } from '../tools/domain-tools';
import { Bots } from '../domains/bots';
import { Spaces } from '../domains/spaces';
import { Knowledge } from '../domains/knowledge';
import { WorkspaceCheckpoints } from '../domains/checkpoints';
import { Library } from '../domains/library';
import { Skills } from '../domains/skills';
import { Connectors } from '../domains/connectors';
import { projectMcpTools } from '../domains/mcp-tools';
import { pruneOutputs } from '../tools/output';
import { TaskEvidence } from '../domains/task-evidence';
import { Attachments } from '../domains/attachments';
import { Artifacts } from '../domains/artifacts';
import { Stt } from '../domains/stt';
import { Updater } from '../domains/updater';
import { Settings } from '../domains/settings';
import { EmbedClient } from '../workers/embed-client';
import { MediaGrantRegistry } from './protocols';
import { rendererOrigins, isTrustedIpcSender } from './security';
import { AppWindow } from './window';
import { AppTray } from './tray';

async function activeUser(root: string, dev: boolean) {
  let raw: string;
  try { raw = await readFile(join(root, 'users.json'), 'utf8'); }
  catch (err) { if (hasErrno(err, 'ENOENT')) return 'local'; throw err; }
  const r = z.object({ current_user_id: z.string().min(1), dev_current_user_id: z.string().min(1).optional() }).parse(JSON.parse(raw));
  return dev ? r.dev_current_user_id ?? r.current_user_id : r.current_user_id;
}
export class UserContext {
  readonly media; readonly evidence; readonly settings; readonly local; readonly auth; readonly oauth; readonly gateway; readonly spaces; readonly bots;
  readonly knowledge; readonly library; readonly skills; readonly connectors; readonly attachments; readonly artifacts;
  readonly stt; readonly updater; readonly context: ContextAssembler; readonly approvals; readonly threads; readonly turns: TurnOrchestrator; readonly routines; readonly peers;
  readonly checkpoints; readonly policy;
  private readonly kernel: KernelHost;
  private readonly streamHttp = createFetch({ logger: createLogger('transport') });
  private readonly http = createFetch({ timeoutMs: 60_000, logger: createLogger('http') });
  private readonly modelHttp = createFetch({ logger: createLogger('model-http'), ollama: true });
  private readonly stop = new AbortController();
  readonly signal = this.stop.signal;
  onNotificationClick: (() => void) | undefined;
  private notify(title: string, body: string) {
    if (!Notification.isSupported() || BrowserWindow.getAllWindows().some(w => w.isVisible() && !w.isMinimized() && w.isFocused())) return;
    const notice = new Notification({ title, body });
    notice.on('click', () => this.onNotificationClick?.());
    notice.show();
  }
  private constructor(readonly uid: string, readonly paths: ReturnType<typeof userPaths>, private readonly state: ReturnType<typeof openStateDb>,
    private readonly index: ReturnType<typeof openIndexDb>, private readonly vault: SecretVault, root: string, readonly push: Push,
    updateFeed: string | undefined, metadata: Awaited<ReturnType<typeof loadModelMetadata>>) {
    const appRoot = app.getAppPath(), resources = app.isPackaged ? process.resourcesPath : join(appRoot, 'resources');
    const node = app.isPackaged ? join(resources, 'runtime', 'node', process.platform + '-' + process.arch, process.platform === 'win32' ? 'node.exe' : 'bin/node') : 'node';
    this.media = new MediaGrantRegistry([paths.attachments, paths.contexts, paths.artifacts, paths.workspace]);
    this.settings = new Settings(state);
    this.local = new Settings(index);
    this.oauth = new OAuthManager(this.http);
    this.auth = new AuthStore(state, vault, this.oauth, metadata);
    this.gateway = new LlmGateway(this.auth, this.modelHttp);
    this.bots = new Bots(state, () => this.settings.language());
    this.spaces = new Spaces(state, paths.workspace, root);
    this.attachments = new Attachments(state, paths.attachments);
    this.threads = new Conversations(state, this.attachments);
    this.checkpoints = new WorkspaceCheckpoints(state, paths.local, root);
    this.policy = new PermissionPolicy(state);
    this.evidence = new TaskEvidence(state);
    const embed = new EmbedClient(join(__dirname, 'kb-embed-worker.js'), process.env.COGSEED_EMBED_MODEL_DIR ?? join(resources, 'embedding-model'));
    this.knowledge = new Knowledge(state, push, index, embed);
    this.skills = new Skills(state, paths.skills, join(paths.local, 'marketplace', 'skills'), join(resources, 'builtin', 'system', 'skills'), join(resources, 'builtin', 'marketplace', 'skills'));
    this.approvals = new ApprovalBroker(this.policy, push, (scope, id) => this.turns.approvalRequested(scope.runId, id), (title, body) => {
      this.notify(title, body);
    }, () => BrowserWindow.getAllWindows().some(window => window.isVisible() && !window.isMinimized()));
    this.connectors = new Connectors(state, vault, this.oauth, this.streamHttp, node, push, (name, params, signal) => this.approvals.elicit(name, params, signal));
    this.context = new ContextAssembler(appRoot, this.skills, this.bots, this.connectors, this.knowledge, this.spaces);
    this.library = new Library(index, paths.contexts, embed, push);
    this.artifacts = new Artifacts(state, paths.artifacts, file => this.media.issue(file), (file, path, signal) => this.library.archive(file, path, signal));
    this.stt = new Stt(process.env.COGSEED_STT_MODEL_DIR ?? join(resources, 'sherpa-onnx', 'sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23'));
    this.updater = new Updater(this.local, join(paths.local, 'updates'), app.getVersion(), updateFeed, this.streamHttp, push, file => shell.openPath(file));
    this.peers = new PeerExecutor(state, vault, this.streamHttp);
    const runner = join(appRoot.replace(/app\.asar$/, 'app.asar.unpacked'), 'bin', 'run-skill.cjs');
    const hooks = new HookRunner([checkpointHooks(this.checkpoints),
      toolAuditHooks((id, path, status) => this.turns.runs.publish(id, path, status)),
      learningHooks(this.knowledge, () => !this.signal.aborted && this.settings.read<boolean>('pref.learningCapture') !== false)]);
    const tools = new ToolRegistry([
      ...fileTools(), webTool(this.http), bashTool,
      ...skillTool(this.skills, node, runner, (bot, id) => this.bots.permitsSkill(bot, id)),
      ...domainTools(this.knowledge, this.library, this.connectors, this.artifacts, this.evidence, (peerId, message, ctx) =>
        this.turns.delegate({ parentTaskId: ctx.runId, peerId, message, purpose: message.slice(0, 200) }, ctx.signal, true, ctx.attachmentFiles)),
    ], undefined, undefined, hooks, signal => projectMcpTools(this.connectors, this.evidence, signal));
    this.kernel = new KernelHost(join(__dirname, 'kernel-worker.js'), this.auth, tools);
    this.turns = new TurnOrchestrator(state, this.threads, this.bots, this.spaces, this.settings, this.approvals, this.kernel, new LocalCliExecutor(node), this.peers, root, push, this.context,
      [paths.skills, join(paths.local, 'marketplace', 'skills'), join(resources, 'builtin', 'marketplace', 'skills'), join(resources, 'builtin', 'system', 'skills'), paths.contexts, paths.toolOutputs], hooks, paths.toolOutputs);
    const device = this.local.read<string>('device.id') ?? randomUUID();
    this.local.write('device.id', device);
    this.routines = new RoutineScheduler(state, device, (task, ledger) => {
      const botId = task.personal_bot?.agentId ?? this.bots.shelfList().bots[0]?.agent_id;
      if (!botId) throw new AppError('E_ROUTINE_BOT', 'Routine has no available bot');
      const cid = this.threads.create(botId, task.space_id ?? null, task.title ?? task.content, 'routine-' + ledger);
      return this.turns.send({ cid, content: task.content });
    }, () => this.turns.changed(), (title, body) => {
      this.notify(title, body);
    });
  }
  static async open(uid: string, root: string, push: Push) {
    const paths = userPaths(uid, root);
    await Promise.all([paths.local, paths.attachments, paths.artifacts, paths.contexts, paths.skills, paths.workspace, paths.toolOutputs].map(dir => mkdir(dir, { recursive: true, mode: 0o700 })));
    await pruneOutputs(paths.toolOutputs);
    const state = openStateDb(paths.stateDb);
    let index: ReturnType<typeof openIndexDb> | undefined, vault: SecretVault | undefined, user: UserContext | undefined;
    try {
      index = openIndexDb(paths.indexDb);
      vault = await SecretVault.open(paths.local, { storage: safeStorage });
      await importLegacy(state, paths, vault);
      const build = await readFile(join(app.getAppPath(), '.build', 'build-info.json'), 'utf8').catch(err => {
        if (!hasErrno(err, 'ENOENT')) throw err;
      });
      const base = process.env.COGSEED_API_BASE_URL ?? (build && z.object({ hubApiBase: z.string().url().optional() }).parse(JSON.parse(build)).hubApiBase);
      const feed = process.env.COGSEED_UPDATE_FEED ?? (base ? base.replace(/\/$/, '') + '/updates/latest' : undefined);
      user = new UserContext(uid, paths, state, index, vault, root, push, feed, await loadModelMetadata());
      const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources');
      await user.bots.seed(join(resources, 'builtin'), (await import('../data/commander.json')).default);
      await user.updater.restore();
      user.routines.boot();
      return user;
    } catch (err) {
      if (user) await user.dispose();
      else {
        vault?.dispose();
        index?.close();
        state.close();
      }
      throw err;
    }
  }
  async enableBridge() {
    const saved = this.settings.read<{ bot?: string; root?: string; port?: number }>('peers.bridge');
    const bot = process.env.COGSEED_PEER_BRIDGE_BOT ?? saved?.bot, root = process.env.COGSEED_PEER_BRIDGE_ROOT ?? saved?.root;
    if (!bot || !root) return;
    const actor = this.bots.dispatchable(bot);
    if (actor.runtime?.kind && actor.runtime.kind !== 'native') throw new AppError('E_PEER_SCOPE', 'An inbound bridge requires a native bot');
    const selected = await realpath(root), privateRoot = dirname(dirname(this.paths.cloud));
    if (await isPathAllowed(selected, [privateRoot]) || await isPathAllowed(privateRoot, [selected]))
      throw new AppError('E_PEER_SCOPE', 'Peer workspace overlaps private storage');
    const address = await this.peers.listen(join(__dirname, 'peer-bridge.js'), [root], Number(process.env.COGSEED_PEER_BRIDGE_PORT ?? saved?.port ?? 0), async (task, workspace, signal) => {
      if (task.recipients[0]!.agent_id !== bot) throw new AppError('E_PEER_TARGET', 'Peer recipient is outside the bridge scope');
      const content = task.payload.parts.map(p => p.text).join('\n');
      const requestId = JSON.stringify([task.sender.agent_id, task.idempotency_key]);
      const pin = this.threads.pin({ requestId, target: { kind: 'new-work', assistantId: bot, spaceId: null }, content });
      return this.turns.send({ cid: pin.cid, content, submit_request_id: requestId }, { signal, workspace, remote: true }).result;
    });
    this.local.write('peer.bridge', { port: address.port, token: this.vault.encrypt(address.token) });
  }
  async dispose(drain?: Promise<unknown>) {
    this.stop.abort();
    this.routines.dispose();
    this.approvals.dispose();
    this.stt.dispose();
    this.oauth.dispose();
    try {
      try { await abortable(this.turns.dispose(), AbortSignal.timeout(3500)); }
      finally {
        this.peers.dispose();
        await abortable(Promise.allSettled([drain, this.kernel.dispose(), this.connectors.dispose(), this.knowledge.dispose(), this.library.dispose(), this.updater.dispose()]), AbortSignal.timeout(3000));
      }
    } finally {
      this.media.dispose();
      this.vault.dispose();
      try { this.index.close(); } finally { this.state.close(); }
      await Promise.allSettled([this.http.dispose(), this.streamHttp.dispose(), this.modelHttp.dispose()]);
    }
  }
}
export class AppContainer {
  readonly window: AppWindow; readonly tray: AppTray;
  private readonly wake = () => this.user.routines.reconcile();
  private constructor(readonly user: UserContext, readonly locales: Awaited<ReturnType<typeof loadLocales>>, root: string, dev: boolean) {
    this.tray = new AppTray(user.settings);
    this.window = new AppWindow(root, rendererOrigins(root, dev, process.env.COGSEED_RENDERER_DEV_URL), user.local, () => this.tray.background().closeToTrayEnabled);
    user.onNotificationClick = () => { void this.window.show().catch(err => createLogger('window').warn('Notification click failed', { err })); };
    powerMonitor.on('resume', this.wake);
  }
  static async boot() {
    const root = app.getAppPath(), dev = !app.isPackaged, storage = dataRoot();
    const locales = await loadLocales(root);
    let container: AppContainer | undefined;
    const push: Push = (channel, payload) => {
      const wc = container?.window.contents;
      if (wc && !wc.isDestroyed() && container && isTrustedIpcSender(wc, container.window.origins)) wc.send(channel, payload);
    };
    const user = await UserContext.open(await activeUser(storage, dev), storage, push);
    try {
      container = new AppContainer(user, locales, root, dev);
      await user.enableBridge();
      void user.connectors.verify().catch(err => createLogger('connectors').warn('Startup verification failed', { err }));
      return container;
    } catch (err) {
      if (container) await container.dispose(); else await user.dispose();
      throw err;
    }
  }
  refreshTray() {
    const table = this.locales[this.user.settings.language(true)]!;
    this.tray.menu({ show: table['tray.show_window']!, quit: table['tray.quit']! });
  }
  ready() {
    const lang = this.user.settings.language(true), table = this.locales[lang]!;
    this.tray.attach(app.getAppPath(), () => { void this.window.show().catch(err => createLogger('window').error('Open failed', { err })); },
      { show: table['tray.show_window']!, quit: table['tray.quit']! });
    this.window.permissions();
    return this.window.show();
  }
  private lastActivity = 0;
  userActivity() {
    if (Date.now() - this.lastActivity > 60_000) {
      this.lastActivity = Date.now();
      this.user.routines.reconcile();
    }
  }
  private closing: Promise<void> | undefined;
  dispose(drain?: Promise<unknown>) {
    if (!this.closing) {
      powerMonitor.off('resume', this.wake);
      this.tray.dispose();
      this.window.dispose();
      this.closing = abortable(this.user.dispose(drain), AbortSignal.timeout(7500));
    }
    return this.closing;
  }
}
