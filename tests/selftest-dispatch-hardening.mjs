/**
 * selftest-dispatch-hardening.mjs —— dispatch 防死循环与配额熔断加固验收（正样本 + 坏样本）
 *
 * 覆盖：
 *   1. kind: 'dispatch'（默认）自动加【需要回执】/【结束】且保持 [[TASK:<id>]] 首行 + Write-Ahead
 *   2. kind: 'notice' 自动加【不需要回执·知悉】/【结束】且绝不在台账留下未销账债务
 *   3. 坏样本：同一 taskId 第 4 条消息被 E_DISPATCH_ROUND_CAP 拦截（MAX_MESSAGES_PER_TASK=3）
 *   4. 坏样本：回执/结案摘要 > 200 字触发截断与落盘 artifactPath 引导（close + scanEventsForTask）
 *   5. 坏样本：402 / ACCOUNT_QUOTA / Insufficient Balance 触发熔断器（E_DISPATCH_QUOTA_TRIPPED），显式 reset 后恢复
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLedger } from '../lib/dispatch/ledger.js';
import { createDispatchTools } from '../lib/dispatch/tool.js';
import {
  STATE,
  MAX_MESSAGES_PER_TASK,
  MAX_RECEIPT_CHARS,
  DISPATCH_ERRORS,
  scanEventsForTask,
  classify,
  isQuotaExhaustedError,
} from '../lib/dispatch/state-machine.js';

let pass = 0, fail = 0;
const fails = [];
function check(name, ok, detail) {
  if (ok) {
    pass++;
    console.log('  PASS ' + name + (detail ? '   ' + detail : ''));
  } else {
    fail++;
    fails.push(name);
    console.log('  FAIL ' + name + (detail ? '   ' + detail : ''));
  }
}

const tmp = mkdtempSync(join(tmpdir(), 'dh-'));
const execStub = () => ({ agent: { id: 'lead' }, signal: new AbortController().signal });

try {
  console.log('════ DISPATCH-HARDENING 加固验收 ════');

  // ── 1. 默认 kind='dispatch' 边框 + 向后兼容 ──
  console.log('\n── 1 · kind=dispatch 边框与债务 ──');
  {
    const ledger = createLedger({ path: join(tmp, 'l1.json') });
    const sent = [];
    const tools = createDispatchTools({
      ledger,
      sendMessage: async (_c, req) => {
        sent.push(req.content[0].text);
        return { messageId: 'm-d-' + sent.length };
      },
      getAgents: () => [{ name: 'peer-1', status: 'running', phase: 'active' }],
      getSessionEvents: () => [],
    });
    const send = tools.find((t) => t.name === 'dispatch_send');
    const r = await send.execute({ target: 'peer-1', body: '请核查日志' }, execStub());
    check('1.1 默认 dispatch 成功', r.ok === true && r.status === STATE.CONFIRMED);
    check('1.2 首行仍为 [[TASK:<id>]] 且含【需要回执】与【结束】',
      /^\[\[TASK:[^\]]+\]\]\n【需要回执】\n请核查日志\n【结束】$/.test(sent[0]));
    check('1.3 台账记录 1 条在途债务', ledger.list().length === 1);

    // 传入已有边框时不重复套娃
    await send.execute({ target: 'peer-1', body: '【需要回执】\n已带边框\n【结束】' }, execStub());
    check('1.4 已有边框时不重复添加',
      (sent[1].match(/【需要回执】/g) || []).length === 1 && (sent[1].match(/【结束】/g) || []).length === 1);
  }

  // ── 2. kind='notice' 单向免回执、不开债务 ──
  console.log('\n── 2 · kind=notice 免债边框 ──');
  {
    const ledger = createLedger({ path: join(tmp, 'l2.json') });
    const sent = [];
    const tools = createDispatchTools({
      ledger,
      sendMessage: async (caller, req) => {
        if (!caller || !req.signal) throw new Error('bad-sig');
        sent.push(req.content[0].text);
        return { messageId: 'm-n-1' };
      },
      getAgents: () => [],
      getSessionEvents: () => [],
    });
    const send = tools.find((t) => t.name === 'dispatch_send');
    const scan = tools.find((t) => t.name === 'dispatch_scan');
    const r = await send.execute({ target: 'peer-2', body: '仅知悉即可', kind: 'notice' }, execStub());
    const s = await scan.execute({});
    check('2.1 notice 发送成功', r.ok === true && r.kind === 'notice' && r.status === 'notice');
    check('2.2 消息自动包【不需要回执·知悉】与【结束】',
      sent[0] === '【不需要回执·知悉】\n仅知悉即可\n【结束】');
    check('2.3 台账零债务（不入在途列表）', ledger.list().length === 0 && s.count === 0);
  }

  // ── 3. 坏样本：同一 taskId 第 4 条消息拦截 E_DISPATCH_ROUND_CAP ──
  console.log('\n── 3 · 坏样本：单任务 3 轮上限拦截 ──');
  {
    const ledger = createLedger({ path: join(tmp, 'l3.json') });
    let sendCalls = 0;
    const tools = createDispatchTools({
      ledger,
      sendMessage: async () => { sendCalls++; return { messageId: 'm-cap-' + sendCalls }; },
      getAgents: () => [],
      getSessionEvents: () => [],
    });
    const send = tools.find((t) => t.name === 'dispatch_send');
    const r1 = await send.execute({ target: 'peer-3', body: '第1轮' }, execStub());
    const r2 = await send.execute({ target: 'peer-3', taskId: r1.taskId, body: '第2轮' }, execStub());
    const r3 = await send.execute({ target: 'peer-3', taskId: r1.taskId, body: '第3轮' }, execStub());
    const r4 = await send.execute({ target: 'peer-3', taskId: r1.taskId, body: '第4轮越界' }, execStub());
    const callsAtBlock = sendCalls;
    const ledgerLenBeforeOther = ledger.list().length;
    const rOther = await send.execute({ target: 'peer-3', body: '另一条新任务' }, execStub());

    check('3.1 MAX_MESSAGES_PER_TASK === 3', MAX_MESSAGES_PER_TASK === 3);
    check('3.2 前 3 条均成功且共享 1 条台账记录',
      r1.ok && r2.ok && r3.ok && ledgerLenBeforeOther === 1 && ledger.find(r1.taskId).messageCount === 3);
    check('3.3 第 4 条被 E_DISPATCH_ROUND_CAP 拒绝且未发往底层',
      r4.ok === false && r4.error === DISPATCH_ERRORS.ROUND_CAP && callsAtBlock === 3);
    check('3.4 另一条新任务不受影响', rOther.ok === true && sendCalls === 4 && ledger.list().length === 2);
  }

  // ── 4. 坏样本：回执/结案摘要 > 200 字守卫 ──
  console.log('\n── 4 · 坏样本：回执长度守卫 ──');
  {
    const ledger = createLedger({ path: join(tmp, 'l4.json') });
    const tools = createDispatchTools({
      ledger,
      sendMessage: async () => ({ messageId: 'm-len-1' }),
      getAgents: () => [],
      getSessionEvents: () => [],
    });
    const send = tools.find((t) => t.name === 'dispatch_send');
    const close = tools.find((t) => t.name === 'dispatch_close');
    const r = await send.execute({ target: 'peer-4', body: '跑测试' }, execStub());
    const longVerdict = '很长的结案回执内容'.repeat(30); // 270 chars
    const c = await close.execute({ taskId: r.taskId, verdict: longVerdict, artifactPath: 'D:/out/report.md' });
    check('4.1 close 截断超过 200 字的 verdict 并给出落盘警告',
      c.ok === true &&
      c.truncated === true &&
      c.closed.oneLineVerdict.length <= MAX_RECEIPT_CHARS &&
      typeof c.warning === 'string' && c.warning.includes('artifactPath'));

    const longReceiptBody = `[[TASK:${r.taskId}]]\n[[DONE]] ` + '详尽结论'.repeat(60);
    const evs = [{ type: 'user/message', data: { message: { content: [{ type: 'text', text: longReceiptBody }] } } }];
    const scanned = scanEventsForTask(evs, r.taskId);
    const cls = classify({
      taskId: r.taskId,
      baseline: { sentAt: Date.now() - 1000 },
      target: { status: 'inactive', phase: 'active', exists: true },
      newEvents: evs,
      now: Date.now(),
    });
    check('4.2 scanEventsForTask 与 classify 标出超长回执告警（不破坏 orphaned 状态）',
      scanned.receiptTooLong === true && cls.state === STATE.ORPHANED && cls.evidence.receiptTooLong === true);
  }

  // ── 5. 坏样本：402 / ACCOUNT_QUOTA / Insufficient Balance 熔断器 ──
  console.log('\n── 5 · 坏样本：402 配额熔断器 ──');
  {
    check('5.1 isQuotaExhaustedError 精准识别三类错误且不误报普通错误',
      isQuotaExhaustedError(new Error('HTTP 402 Payment Required')) &&
      isQuotaExhaustedError(new Error('ACCOUNT_QUOTA exceeded')) &&
      isQuotaExhaustedError(new Error('Insufficient Balance for user')) &&
      !isQuotaExhaustedError(new Error('TEAM_MESSAGE_TOO_LARGE')) &&
      !isQuotaExhaustedError(new Error('code 14020 timeout')));

    const ledger = createLedger({ path: join(tmp, 'l5.json') });
    let failWith = null;
    let sendCalls = 0;
    const tools = createDispatchTools({
      ledger,
      sendMessage: async () => {
        sendCalls++;
        if (failWith) throw failWith;
        return { messageId: 'm-q-' + sendCalls };
      },
      getAgents: () => [],
      getSessionEvents: () => [],
    });
    const send = tools.find((t) => t.name === 'dispatch_send');

    // 普通错误不触发熔断
    failWith = new Error('TEAM_MESSAGE_TOO_LARGE');
    const rNormalErr = await send.execute({ target: 'peer-5', body: '普通错' }, execStub());
    failWith = null;
    const rAfterNormal = await send.execute({ target: 'peer-5', body: '恢复了' }, execStub());
    check('5.2 普通失败不触发熔断', rNormalErr.quotaTripped === false && rAfterNormal.ok === true);

    // 402 触发熔断
    failWith = new Error('402 ACCOUNT_QUOTA: Insufficient Balance');
    const r402 = await send.execute({ target: 'peer-5', body: '触发402' }, execStub());
    const callsAtTrip = sendCalls;
    failWith = null; // 即使底层恢复，未复位前也必须拦截
    const rBlocked = await send.execute({ target: 'peer-5', body: '熔断期间发送' }, execStub());
    check('5.3 402 触发熔断后后续 dispatch_send 被 E_DISPATCH_QUOTA_TRIPPED 阻断',
      r402.ok === false && r402.quotaTripped === true &&
      rBlocked.ok === false && rBlocked.error === DISPATCH_ERRORS.QUOTA_TRIPPED &&
      sendCalls === callsAtTrip);

    // 方式 A：通过 helper 显式复位
    send.resetQuotaBreaker();
    const rResetA = await send.execute({ target: 'peer-5', body: 'helper 复位后' }, execStub());
    check('5.4 send.resetQuotaBreaker() 复位后恢复正常', rResetA.ok === true);

    // 再次 402 触发并用方式 B：resetQuotaBreaker: true 参数复位
    failWith = Object.assign(new Error('Payment Required'), { status: 402 });
    await send.execute({ target: 'peer-5', body: '再触发402' }, execStub());
    failWith = null;
    const rResetB = await send.execute({ target: 'peer-5', body: '参数复位后', resetQuotaBreaker: true }, execStub());
    check('5.5 参数 resetQuotaBreaker: true 复位后恢复正常', rResetB.ok === true);
  }
} finally {
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n════ SUMMARY ════');
console.log(`  pass=${pass} fail=${fail}`);
if (fail) console.log('  失败项: ' + fails.join(' | '));
process.exit(fail ? 1 : 0);
