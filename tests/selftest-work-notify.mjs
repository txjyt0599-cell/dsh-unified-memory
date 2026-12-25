/**
 * selftest-work-notify.mjs —— 可选单向进度通知工具 work_notify 的正样本 + 坏样本验收
 * 覆盖：schema 契约、notice 落盘、wake 投递与防乒乓边框、安静时段/限流/未配目标降级、
 *       单向边界拒绝、标题/摘要截断、fail-open、以及 apply() 按 config.workNotify.enabled 注册契约。
 */
import { mkdtempSync, rmSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const TMP = mkdtempSync(join(tmpdir(), 'work-notify-test-'));
process.env.PM_DATA_ROOT = join(TMP, 'data');
process.env.PM_DIARY_ROOT = join(TMP, 'diary');
process.env.DSH_HOME = join(TMP, 'dsh');
process.env.PM_SESSIONS_ROOT = join(TMP, 'dsh', 'sessions');
process.env.PM_PROBE_SRC = 'test';
mkdirSync(process.env.PM_DATA_ROOT, { recursive: true });

const {
  WORK_NOTIFY_TOOL, MAX_TITLE_CHARS, MAX_SUMMARY_CHARS,
  createWorkNotifyTool, formatWakeMessage, truncateSummary, isRestrictedCallerSession,
} = await import('../lib/work-notify.js');
const { apply } = await import('../lib/index.js');

let pass = 0, fail = 0;
const fails = [];
function check(name, ok, detail) {
  if (ok) { pass++; console.log('  PASS ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  FAIL ' + name + (detail ? '   ' + detail : '')); }
}
function findTypeArrays(node, path, out) {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((v, i) => findTypeArrays(v, `${path}[${i}]`, out)); return; }
  if (node.type !== undefined && Array.isArray(node.type)) out.push(`${path}.type=${JSON.stringify(node.type)}`);
  for (const k of Object.keys(node)) { if (k !== 'type') findTypeArrays(node[k], `${path}.${k}`, out); }
}
const readJsonl = (f) => existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];

try {
  // 1 · Schema & 纯函数
  {
    const t = createWorkNotifyTool({});
    const badTypes = [];
    findTypeArrays(t.output.schema, t.name, badTypes);
    check('1.1 工具名为 work_notify 且 schema 无联合类型', t.name === 'work_notify' && WORK_NOTIFY_TOOL === 'work_notify' && badTypes.length === 0);
    const r1 = t.output.render({}, { ok: true, id: 'WN1', mode: 'notice', message: 'ok' });
    check('1.2 render 返回 text 块', Array.isArray(r1) && r1[0].type === 'text');
    const tr = truncateSummary('x'.repeat(300), '/tmp/report.md');
    check('1.3 truncateSummary 超长截断并提示 artifactPath', tr.truncated && tr.text.length <= 200 && tr.text.includes('/tmp/report.md'));
    check('1.4 isRestrictedCallerSession 支持精确与前缀 *', isRestrictedCallerSession('hb-1', { restrictedSessions: ['hb-*'] }) && !isRestrictedCallerSession('worker-1', { restrictedSessions: ['hb-*'] }));
  }

  // 2 · notice 落盘 + wake 正样本
  {
    const f1 = join(TMP, 'n1.jsonl');
    const t1 = createWorkNotifyTool({ noticesPath: f1 });
    const res = await t1.execute({ title: '阶段完成', summary: '测试通过' }, { agent: { session: { id: 'worker-a' } } });
    check('2.1 默认 notice 落盘成功且不唤醒', res.ok === true && res.mode === 'notice' && res.deliveredByWake === false && readJsonl(f1).length === 1);

    const f2 = join(TMP, 'n2.jsonl');
    const calls = [];
    const sig = new AbortController().signal;
    const t2 = createWorkNotifyTool({
      targetSession: 'target-bot',
      noticesPath: f2,
      nowFn: () => new Date(2026, 11, 6, 15, 30, 0).getTime(),
      sessionController: { prompt: async (req, s) => { calls.push({ req, signal: s }); } },
    });
    const r2 = await t2.execute({ title: '任务完结', summary: '验收已通过', mode: 'wake' }, { agent: { session: { id: 'worker-a' } }, signal: sig });
    const expectedText = formatWakeMessage('任务完结', '验收已通过');
    check('2.2 wake 成功投递 deliveredByWake=true', r2.ok === true && r2.mode === 'wake' && r2.deliveredByWake === true);
    check('2.3 投递到配置的 targetSession 且带防乒乓边框与 signal', calls.length === 1 && calls[0].req.sessionId === 'target-bot' && calls[0].req.mode === 'queue' && calls[0].req.content[0].text === expectedText && expectedText.startsWith('【不需要回执·知悉】') && expectedText.endsWith('【结束】') && calls[0].signal === sig);
    check('2.4 JSONL 记录 deliveredByWake=true', readJsonl(f2)[0].deliveredByWake === true);
  }

  // 3 · 坏样本：安静时段 / 限流 / 未配目标 / controller 异常
  {
    let pc = 0;
    const sc = { prompt: async () => { pc++; } };
    const tQuiet = createWorkNotifyTool({ targetSession: 'bot', sessionController: sc, noticesPath: join(TMP, 'q.jsonl'), nowFn: () => new Date(2026, 11, 6, 3, 0, 0).getTime() });
    const rq = await tQuiet.execute({ title: 't', summary: 's', mode: 'wake' }, { agent: { session: { id: 'w1' } } });
    check('3.1 安静时段 03:00 自动降级 E_QUIET_HOURS 且不唤醒', rq.mode === 'notice' && rq.downgradedReason === 'E_QUIET_HOURS' && pc === 0);

    let nowMs = new Date(2026, 11, 6, 14, 0, 0).getTime();
    const tRate = createWorkNotifyTool({ targetSession: 'bot', sessionController: sc, noticesPath: join(TMP, 'r.jsonl'), nowFn: () => nowMs });
    const first = await tRate.execute({ title: 't', summary: 's', mode: 'wake' }, { agent: { session: { id: 'w1' } } });
    nowMs += 10_000;
    const second = await tRate.execute({ title: 't', summary: 's', mode: 'wake' }, { agent: { session: { id: 'w1' } } });
    check('3.2 同源 60s 内重复 wake 被限流降级 E_WAKE_RATE_LIMIT', first.deliveredByWake === true && second.mode === 'notice' && second.downgradedReason === 'E_WAKE_RATE_LIMIT');

    const tNoTgt = createWorkNotifyTool({ sessionController: sc, noticesPath: join(TMP, 'nt.jsonl'), nowFn: () => nowMs });
    const rnt = await tNoTgt.execute({ title: 't', summary: 's', mode: 'wake' }, { agent: { session: { id: 'w1' } } });
    check('3.3 未配置 targetSession 时安全降级不投递', rnt.mode === 'notice' && rnt.downgradedReason === 'E_TARGET_SESSION_UNCONFIGURED' && rnt.ok === true);

    const tThrow = createWorkNotifyTool({ targetSession: 'bot', sessionController: { prompt: async () => { throw new Error('offline'); } }, noticesPath: join(TMP, 'th.jsonl'), nowFn: () => nowMs });
    const rth = await tThrow.execute({ title: 't', summary: 's', mode: 'wake' }, { agent: { session: { id: 'w1' } } });
    check('3.4 prompt 抛错 fail-open 降级 E_WAKE_DELIVERY_FAILED', rth.ok === true && rth.deliveredByWake === false && rth.downgradedReason === 'E_WAKE_DELIVERY_FAILED');
  }

  // 4 · 单向边界与参数坏样本
  {
    const t = createWorkNotifyTool({ targetSession: 'bot', restrictedSessions: ['hb-*'], noticesPath: join(TMP, 'ow.jsonl') });
    const rTarget = await t.execute({ title: 't', summary: 's' }, { agent: { session: { id: 'bot' } } });
    const rPrefix = await t.execute({ title: 't', summary: 's' }, { agent: { session: { id: 'hb-1' } } });
    const rEmpty = await t.execute({ title: 't', summary: 's' }, {});
    const rNoTitle = await t.execute({ title: '', summary: 's' }, { agent: { session: { id: 'w1' } } });
    check('4.1 目标会话/restrictedSessions/空会话一律 E_ONE_WAY_ONLY', rTarget.error === 'E_ONE_WAY_ONLY' && rPrefix.error === 'E_ONE_WAY_ONLY' && rEmpty.error === 'E_ONE_WAY_ONLY');
    check('4.2 空标题返回 E_INVALID_ARGS', rNoTitle.error === 'E_INVALID_ARGS');
    const rTrunc = await t.execute({ title: '长'.repeat(50), summary: '摘'.repeat(250) }, { agent: { session: { id: 'w1' } } });
    check('4.3 title<=40 summary<=200 自动截断标记', rTrunc.ok && rTrunc.truncated === true);
  }

  // 5 · apply() 注册契约：默认不注册，显式开启才注册
  {
    function makeCtx() {
      const registered = [];
      const ctx = {
        on() { return () => {}; }, effect(fn) { try { const d = fn(); return typeof d === 'function' ? d : () => {}; } catch { return () => {}; } },
        get() { return undefined; }, logger: { info() {}, warn() {}, debug() {}, error() {} },
        systemPrompt: { section() { return () => {}; }, context() { return () => {}; } },
        tools: { registered, register(def) { registered.push(def); return () => {}; } },
      };
      return { ctx, registered };
    }
    const c1 = makeCtx();
    const d1 = apply(c1.ctx, { enabled: true });
    check('5.1 默认配置不注册 work_notify', !c1.registered.some((t) => t.name === 'work_notify'));
    if (typeof d1 === 'function') await d1();
    const c2 = makeCtx();
    const d2 = apply(c2.ctx, { enabled: true, workNotify: { enabled: true, targetSession: 'bot' } });
    check('5.2 workNotify.enabled=true 时全局注册 work_notify', c2.registered.some((t) => t.name === 'work_notify'));
    if (typeof d2 === 'function') await d2();
  }
} finally {
  try { rmSync(TMP, { recursive: true, force: true }); } catch {}
}
console.log(`\nwork-notify summary: pass=${pass} fail=${fail}`);
if (fail > 0) { console.log('失败项:', fails.join(', ')); process.exit(1); }