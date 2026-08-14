/**
 * hindsight-client — DSH Host plugin (all sessions).
 *
 * A port of the recall half of Hermes' hindsight memory provider
 * (`plugins/memory/hindsight` + `plugins/hindsight-filter`) to a DSH host
 * plugin. On the first prompt assembly of EVERY session it recalls relevant
 * observations from the configured hindsight bank and injects them as a
 * system-prompt section, so every session starts already knowing prior
 * context. It also registers a `hindsight_recall` tool the model can call for
 * ad-hoc retrieval.
 *
 * Host-plane registration makes the `system-prompt/assemble` listener global:
 * it receives the assembly of every session, and the per-scope WeakMap cache
 * keeps one recall per session (first assembly waits, later ones reuse).
 * Installed under `~/.dsh/profiles/web/plugins/dsh-hindsight-client/` and
 * mounted from `cordis.patch.yml`; no agent preset required.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import https from 'node:https';
import http from 'node:http';

const DEFAULT_PREAMBLE =
  '# Hindsight Memory (persistent cross-session context)\n' +
  'Use this to answer questions about the user and prior sessions. ' +
  'Do not call tools to look up information that is already present here.';

const DEFAULT_RECALL_TYPES = ['observation'];

/** Best-effort discovery of the Hermes install that owns the hindsight bank. */
function hermesHome() {
  const candidates = [
    process.env.HERMES_HOME,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'hermes') : '',
    path.join(os.homedir(), '.hermes'),
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      if (fs.statSync(path.join(dir, 'hindsight', 'config.json')).isFile()) return dir;
    } catch { /* keep looking */ }
  }
  return candidates[0];
}

/** Read Hermes' hindsight provider config so the DSH client shares its bank. */
function readHermesDefaults() {
  const home = hermesHome();
  const out = {};
  if (!home) return out;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, 'hindsight', 'config.json'), 'utf8'));
    if (cfg.bank_id) out.bankId = cfg.bank_id;
    if (cfg.recall_budget) out.budget = cfg.recall_budget;
    if (cfg.recall_max_tokens) out.maxTokens = cfg.recall_max_tokens;
    if (cfg.recall_types) {
      out.types = Array.isArray(cfg.recall_types)
        ? cfg.recall_types
        : String(cfg.recall_types).split(',').map((s) => s.trim()).filter(Boolean);
    }
    if (cfg.min_scores && typeof cfg.min_scores.final === 'number') out.minScore = cfg.min_scores.final;
    if (cfg.recall_prompt_preamble) out.preamble = cfg.recall_prompt_preamble;
    if (cfg.api_url) out.apiUrl = cfg.api_url;
    if (cfg.auto_retain !== undefined) out.autoRetain = cfg.auto_retain;
    if (cfg.retain_every_n_turns !== undefined) out.retainEveryNTurns = cfg.retain_every_n_turns;
    if (cfg.retain_async !== undefined) out.retainAsync = cfg.retain_async;
    if (cfg.retain_context) out.retainContext = cfg.retain_context;
    if (cfg.retain_source) out.retainSource = cfg.retain_source;
  } catch { /* no hermes config */ }
  try {
    const env = fs.readFileSync(path.join(home, '.env'), 'utf8');
    for (const line of env.split(/\r?\n/)) {
      const u = /^\s*HINDSIGHT_API_URL\s*=\s*(.+?)\s*$/.exec(line);
      if (u) out.apiUrl = u[1];
      const k = /^\s*HINDSIGHT_API_KEY\s*=\s*(.+?)\s*$/.exec(line);
      if (k) out.apiKey = k[1];
    }
  } catch { /* no env file */ }
  return out;
}

/** One POST /memories/recall against the hindsight REST API (async). */
function recall(cfg, query, timeoutMs) {
  return new Promise((resolve, reject) => {
    const url = `${cfg.apiUrl.replace(/\/+$/, '')}/v1/default/banks/${encodeURIComponent(cfg.bankId)}/memories/recall`;
    const body = JSON.stringify({
      query,
      budget: cfg.budget,
      max_tokens: cfg.maxTokens,
      types: cfg.types,
      min_scores: { final: cfg.minScore },
    });
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
      timeout: timeoutMs,
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new Error(`hindsight recall HTTP ${res.statusCode}: ${data.slice(0, 200)}`));
          return;
        }
        try {
          const parsed = JSON.parse(data);
          const lines = (parsed.results || [])
            .filter((r) => r && typeof r.text === 'string' && r.text.length > 0)
            .map((r) => `- ${r.text}`);
          resolve(lines.join('\n'));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error(`hindsight recall timed out after ${timeoutMs}ms`));
    });
    req.write(body);
    req.end();
  });
}

/** One POST /memories (auto fact extraction), mirroring hermes aretain_batch. */
function retainMemories(cfg, items, opts, timeoutMs) {
  return new Promise((resolve, reject) => {
    const url = `${cfg.apiUrl.replace(/\/+$/, '')}/v1/default/banks/${encodeURIComponent(cfg.bankId)}/memories`;
    const body = JSON.stringify({
      items,
      async: !!opts.async,
      ...(opts.documentTags && opts.documentTags.length ? { document_tags: opts.documentTags } : {}),
    });
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
      timeout: timeoutMs,
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200 && res.statusCode !== 201) {
          reject(new Error(`hindsight retain HTTP ${res.statusCode}: ${data.slice(0, 200)}`));
          return;
        }
        try { resolve(JSON.parse(data)); } catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error(`hindsight retain timed out after ${timeoutMs}ms`)); });
    req.write(body);
    req.end();
  });
}

/** Extract text blocks from a derived session message (tool results ignored). */
function messageText(msg) {
  if (!msg || !Array.isArray(msg.content)) return '';
  return msg.content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

/** Mirror hermes _build_turn_messages: one JSON turn record (user + assistant). */
function buildTurnRecord(cfg, userText, assistantText) {
  const now = new Date().toISOString();
  return JSON.stringify([
    { role: 'user', content: `${cfg.retainUserPrefix}: ${userText}`, timestamp: now },
    { role: 'assistant', content: `${cfg.retainAssistantPrefix}: ${assistantText}`, timestamp: now },
  ]);
}

/** Format recalled text with the configured preamble (mirrors hermes _format_recall). */
function formatRecall(cfg, text) {
  if (!text) return '';
  return `${cfg.preamble}\n\n${text}`;
}

/** Build the session-start recall query from the agent's working directory. */
function queryForCwd(cfg, cwd) {
  if (cfg.query) return cfg.query;
  return cwd
    ? `用户工作目录 ${cwd} 相关的背景、偏好、近期任务与项目上下文`
    : '用户最近的背景、偏好、未完成任务与当前工作上下文';
}

export default {
  name: 'hindsight-client',
  inject: ['tools'],
  apply(ctx, config) {
    const hermes = readHermesDefaults();
    const cfg = {
      apiUrl: hermes.apiUrl || 'http://textvision.top:9600',
      apiKey: hermes.apiKey || process.env.HINDSIGHT_API_KEY || '',
      bankId: hermes.bankId || 'hermes-agent',
      budget: hermes.budget || 'low',
      maxTokens: hermes.maxTokens || 512,
      minScore: typeof hermes.minScore === 'number' ? hermes.minScore : 0.05,
      types: hermes.types || DEFAULT_RECALL_TYPES,
      preamble: hermes.preamble || DEFAULT_PREAMBLE,
      query: '',
      recallTimeoutMs: 5000,
      autoRetain: hermes.autoRetain !== undefined ? hermes.autoRetain : true,
      retainEveryNTurns: hermes.retainEveryNTurns || 10,
      retainAsync: hermes.retainAsync !== undefined ? hermes.retainAsync : true,
      retainContext: hermes.retainContext || 'personal-assistant conversation; retain only durable, evidence-backed user context',
      retainSource: hermes.retainSource || 'dsh',
      retainUserPrefix: 'User',
      retainAssistantPrefix: 'Assistant',
      retainTimeoutMs: 10000,
      ...(config || {}),
    };

    // Per-scope cache: one recall per session, reused by every later assembly.
    const cache = new WeakMap();

    function entryFor(scope) {
      let entry = scope ? cache.get(scope) : undefined;
      if (!entry) {
        entry = { text: '', promise: null, done: false };
        if (scope) cache.set(scope, entry);
      }
      return entry;
    }

    // Inject recalled memories into every system-prompt assembly of every
    // session (global host listener). The first assembly of each scope waits
    // (bounded) for the recall; later assemblies reuse the cached text.
    ctx.on('system-prompt/assemble', async (assembly, context, next) => {
      try {
        const entry = entryFor(context.scope);
        if (!entry.done) {
          if (!entry.promise) {
            let cwd;
            try {
              const agents = ctx.get('agents');
              const agent = agents && typeof agents.currentInitiator === 'function'
                ? agents.currentInitiator()
                : undefined;
              cwd = agent && agent.session && agent.session.meta && agent.session.meta.cwd;
            } catch { /* cwd unavailable */ }
            const query = queryForCwd(cfg, cwd);
            entry.promise = recall(cfg, query, cfg.recallTimeoutMs)
              .then((text) => {
                entry.text = text;
                entry.done = true;
              })
              .catch((err) => {
                console.error(`[hindsight-client] recall failed: ${err.message}`);
                entry.done = true;
              });
          }
          await Promise.race([
            entry.promise,
            new Promise((resolve) => setTimeout(resolve, cfg.recallTimeoutMs)),
          ]);
        }
        if (entry.text) {
          const text = formatRecall(cfg, entry.text);
          // Guard against {{ }} being interpreted as prompt variables.
          const safe = text.replace(/{{/g, '{\u200b{').replace(/}}/g, '}\u200b}');
          assembly.sections.push({ name: 'hindsight:memory', text: safe });
        }
      } catch (err) {
        console.error(`[hindsight-client] assemble hook failed: ${err.message}`);
      }
      return next();
    });

    // ── Auto-retain: mirror hermes sync_turn / _build_retain_kwargs ──────────
    // Buffers one JSON turn record per session turn; every retainEveryNTurns
    // turns the accumulated delta is POSTed to /memories (auto fact extraction
    // on the server side). Fire-and-forget: failures are logged, never raised.
    const retainState = new WeakMap(); // session -> { turns: [], counter, lastRetained }

    function retainStateFor(session) {
      let st = retainState.get(session);
      if (!st) { st = { turns: [], counter: 0, lastRetained: 0 }; retainState.set(session, st); }
      return st;
    }

    function flushRetain(session, st) {
      const delta = st.turns.slice(st.lastRetained);
      if (!delta.length) return;
      const content = '[' + delta.join(',') + ']';
      const metadata = {
        retained_at: new Date().toISOString(),
        message_count: String(delta.length * 2),
        turn_index: String(st.counter),
        source: cfg.retainSource,
        session_id: session.id,
      };
      retainMemories(cfg, [{
        content,
        context: cfg.retainContext,
        metadata,
        tags: [`session:${session.id}`],
        // 服务端要求 document_id 才真正落库(无 document_id 的写入被静默丢弃);
        // 每会话一个 document,append 模式累积轮次,与 Hermes 行为一致。
        document_id: session.id,
        update_mode: 'append',
      }], { async: cfg.retainAsync }, cfg.retainTimeoutMs)
        .then(() => { st.lastRetained = st.turns.length; })
        .catch((err) => console.error(`[hindsight-client] retain failed: ${err.message}`));
    }

    ctx.on('session/event', (session, event) => {
      try {
        if (!cfg.autoRetain || !event || event.type !== 'turn/end') return;
        const messages = typeof session.deriveMessages === 'function' ? session.deriveMessages() : [];
        let userText = '';
        let assistantText = '';
        for (const msg of messages) {
          if (!msg) continue;
          if (msg.role === 'user') { const t = messageText(msg); if (t) userText = t; }
          else if (msg.role === 'assistant') { const t = messageText(msg); if (t) assistantText = t; }
        }
        if (!userText && !assistantText) return;
        const st = retainStateFor(session);
        st.turns.push(buildTurnRecord(cfg, userText, assistantText));
        st.counter += 1;
        if (st.counter % cfg.retainEveryNTurns === 0) flushRetain(session, st);
      } catch (err) {
        console.error(`[hindsight-client] turn-end hook failed: ${err.message}`);
      }
    });

    // Ad-hoc retrieval tool (hybrid mode, mirroring hermes hindsight_recall).
    const tools = ctx.get('tools');
    if (tools) {
      const disposer = tools.register({
        name: 'hindsight_recall',
        description: '从 Hindsight 长期记忆召回与查询相关的内容(observation 类型)。返回按相关性排序的记忆条目,帮助回答关于用户历史、偏好与先前会话的问题。',
        parameters: {
          query: {
            type: 'string',
            required: true,
            description: '召回查询:描述你想找到的记忆主题。',
          },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            required: ['text'],
            properties: {
              text: { type: 'string' },
            },
          },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        execute: async (args) => {
          const query = String(args.query || '').trim();
          if (!query) return { text: 'Missing required parameter: query' };
          try {
            const text = await recall(cfg, query, cfg.recallTimeoutMs);
            return { text: text ? formatRecall(cfg, text) : 'No relevant memories found.' };
          } catch (err) {
            return { text: `hindsight recall failed [v4 key=${cfg.apiKey ? 'set' : 'MISSING'}]: ${err.message}` };
          }
        },
      });
      ctx.effect(() => disposer);

      function currentSessionId() {
        try {
          const agents = ctx.get('agents');
          const agent = agents && typeof agents.currentInitiator === 'function' ? agents.currentInitiator() : undefined;
          const sid = agent && agent.session && agent.session.id;
          if (sid) return sid;
        } catch { /* ignore */ }
        return null;
      }

      // Manual retain tool (mirrors hermes handle_tool_call hindsight_retain).
      const disposerRetain = tools.register({
        name: 'hindsight_retain',
        description: '把一条事实/观察写入 Hindsight 长期记忆(observation)。用于记住用户偏好、项目上下文等持久信息,后续会话可召回。',
        parameters: {
          content: {
            type: 'string',
            required: true,
            description: '要记住的内容(陈述句,如"用户偏好 X")。',
          },
          context: {
            type: 'string',
            required: false,
            description: '上下文说明,帮助服务端提取事实。',
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
            required: false,
            description: '标签(如 session:xxx)。',
          },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            required: ['text'],
            properties: {
              text: { type: 'string' },
            },
          },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        execute: async (args) => {
          const content = String(args.content || '').trim();
          if (!content) return { text: 'Missing required parameter: content' };
          const sid = currentSessionId();
          const item = {
            content,
            metadata: { source: cfg.retainSource, retained_at: new Date().toISOString() },
            // 服务端要求 document_id 才落库;会话内累积,否则独立成档。
            document_id: sid || `dsh-manual-${Date.now()}`,
            update_mode: 'append',
          };
          if (args.context) item.context = String(args.context);
          if (Array.isArray(args.tags) && args.tags.length) item.tags = args.tags.map(String);
          try {
            await retainMemories(cfg, [item], { async: cfg.retainAsync }, cfg.retainTimeoutMs);
            return { text: 'Memory retained.' };
          } catch (err) {
            return { text: `hindsight retain failed: ${err.message}` };
          }
        },
      });
      ctx.effect(() => disposerRetain);
    }
  },
};
