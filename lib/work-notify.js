/**
 * lib/work-notify.js —— 工作会话 → 指定会话的单向进度通知 / 唤醒工具（可选）
 *
 * 铁律：
 *   1. 由 config.workNotify.enabled === true 显式开启，并通过全局 ctx.tools.register(...) 注册。
 *   2. 单向边界（E_ONE_WAY_ONLY）：目标会话自身与 restrictedSessions 中声明的会话禁止调用，避免回声循环。
 *   3. title <= 40 字，summary <= 200 字（超出截断并提示写入 artifactPath）。
 *   4. mode === 'wake' 受安静时段（00:00–07:00 → E_QUIET_HOURS）与限流（同源 >=60s、全局 <=3/小时 → E_WAKE_RATE_LIMIT）保护，
 *      命中保护、未配置 targetSession 或 sessionController 不可用时，fail-open 降级为 notice 落盘。
 */

import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { dataPath } from './paths.js';

export const WORK_NOTIFY_TOOL = 'work_notify';
export const MAX_TITLE_CHARS = 40;
export const MAX_SUMMARY_CHARS = 200;
export const SAME_SESSION_COOLDOWN_MS = 60_000;
export const MAX_WAKES_PER_HOUR = 3;
export const WAKE_WINDOW_MS = 60 * 60 * 1000;

export function resolveWorkNoticesPath(overridePath) {
  if (overridePath) return String(overridePath);
  if (process.env.PM_WORK_NOTICES_PATH) return String(process.env.PM_WORK_NOTICES_PATH);
  return dataPath('work-notify', 'notices.jsonl');
}

function matchRule(sid, rule) {
  const r = String(rule || '').trim();
  if (!r) return false;
  if (r.endsWith('*')) return sid.startsWith(r.slice(0, -1));
  return sid === r;
}

export function isRestrictedCallerSession(sessionId, opts) {
  const s = String(sessionId || '').trim();
  if (!s) return false;
  const o = opts || {};
  const target = String(o.targetSession || '').trim();
  if (target && s === target) return true;
  const list = Array.isArray(o.restrictedSessions) ? o.restrictedSessions : [];
  return list.some(function (r) { return matchRule(s, r); });
}

export function isQuietHours(nowMs) {
  const h = new Date(Number(nowMs)).getHours();
  return h >= 0 && h < 7;
}

export function truncateTitle(title, max = MAX_TITLE_CHARS) {
  const s = String(title || '').trim();
  if (s.length <= max) return { text: s, truncated: false };
  return { text: s.slice(0, Math.max(0, max - 1)) + '…', truncated: true };
}

export function truncateSummary(summary, artifactPath, max = MAX_SUMMARY_CHARS) {
  const s = String(summary || '').trim();
  if (s.length <= max) return { text: s, truncated: false };
  const ap = String(artifactPath || '').trim();
  const candidateSuffix = ap ? `…(详见 ${ap})` : '…(详见 artifactPath)';
  const suffix = candidateSuffix.length <= 80 ? candidateSuffix : '…(详见 artifactPath)';
  const headLen = Math.max(0, max - suffix.length);
  return { text: s.slice(0, headLen) + suffix, truncated: true };
}

export function formatWakeMessage(title, summary) {
  return [
    '【不需要回执·知悉】',
    `【工作会话进度通知】${String(title || '')}`,
    String(summary || ''),
    '【结束】',
  ].join('\n');
}

function newNoticeId(nowMs) {
  const d = new Date(nowMs);
  const pad = (n) => String(n).padStart(2, '0');
  return 'WN' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
    '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) +
    '-' + Math.random().toString(36).slice(2, 6);
}

function resolveNowMs(nowFn) {
  if (typeof nowFn === 'function') {
    const v = nowFn();
    if (v instanceof Date) return v.getTime();
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return Date.now();
}

function resolveCallerSessionId(exec, deps) {
  try {
    const fromExec = exec && (
      exec.sessionId ||
      (exec.session && exec.session.id) ||
      (exec.agent && exec.agent.session && exec.agent.session.id) ||
      (exec.ctx && exec.ctx.session && exec.ctx.session.id) ||
      (exec.ctx && exec.ctx.agent && exec.ctx.agent.session && exec.ctx.agent.session.id) ||
      (exec.agent && exec.agent.ctx && exec.agent.ctx.session && exec.agent.ctx.session.id)
    );
    if (fromExec) return String(fromExec).trim();
  } catch {}
  if (deps && typeof deps.getSessionId === 'function') {
    try {
      const s = deps.getSessionId(exec);
      if (s) return String(s).trim();
    } catch {}
  }
  if (deps && typeof deps.getActiveSessionId === 'function') {
    try {
      const s = deps.getActiveSessionId();
      if (s) return String(s).trim();
    } catch {}
  }
  return '';
}

const WORK_NOTIFY_PARAMS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', description: '简短通知标题（<= 40 字）' },
    summary: { type: 'string', description: '精炼摘要（<= 200 字，超出将自动截断并提示写入 artifactPath）' },
    mode: {
      type: 'string',
      enum: ['notice', 'wake'],
      description: "通知模式：默认 'notice'（写入通知队列，不唤醒目标会话）；'wake' 仅在紧急或用户明确要求做完叫我时使用",
    },
    artifactPath: { type: 'string', description: '可选：完整报告/产物的磁盘路径' },
  },
  required: ['title', 'summary'],
};

const WORK_NOTIFY_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    id: { type: 'string' },
    mode: { type: 'string' },
    requestedMode: { type: 'string' },
    deliveredByWake: { type: 'boolean' },
    downgradedReason: { type: 'string' },
    truncated: { type: 'boolean' },
    noticesPath: { type: 'string' },
    error: { type: 'string' },
    message: { type: 'string' },
  },
  required: ['ok'],
};

function renderWorkNotify(_args, v) {
  if (!v || v.ok !== true) {
    const err = (v && (v.error || v.message)) || '未知原因';
    return [{ type: 'text', text: `work_notify 拒绝/失败：${err}${v && v.message && v.error ? `（${v.message}）` : ''}` }];
  }
  return [{ type: 'text', text: String(v.message || `已记录通知 id=${v.id} mode=${v.mode}`) }];
}

/**
 * @param {object} [deps]
 *   - getSessionId(exec)
 *   - getActiveSessionId()
 *   - getSessionController() | sessionController
 *   - targetSession?: string   接收 wake 唤醒的目标会话 id（默认空 = 不投递 wake，只入队）
 *   - restrictedSessions?: string[]  禁止调用本会话的会话 id / 前缀规则（支持末尾 *）
 *   - noticesPath?: string
 *   - nowFn?: () => number | Date
 *   - logger?: object
 */
export function createWorkNotifyTool(deps) {
  const d = deps || {};
  const log = d.logger || null;
  const targetSession = String(d.targetSession || '').trim();
  const restrictedSessions = Array.isArray(d.restrictedSessions) ? d.restrictedSessions : [];
  const lastWakeBySession = new Map();
  let globalWakeTimestamps = [];
  const sessionLabel = targetSession || '（未配置 targetSession）';

  return {
    name: WORK_NOTIFY_TOOL,
    description: [
      `工作会话向指定会话（${sessionLabel}）发送单向进度/完成通知。`,
      '',
      '约束：',
      '  - 仅限普通工作会话单向调用；目标会话自身与受限会话禁止调用（E_ONE_WAY_ONLY）。',
      '  - title <= 40 字，summary <= 200 字；详细长内容请写入 artifactPath 并在参数中附带路径。',
      "  - mode 默认 'notice'（静默入队）；仅紧急或用户明确要求做完叫我时使用 'wake'（受夜间 00:00-07:00 安静时段与频率限制保护，超限或未配置目标会话自动降级为 notice）。",
    ].join('\n'),
    parameters: WORK_NOTIFY_PARAMS,
    output: { schema: WORK_NOTIFY_OUTPUT, render: renderWorkNotify },
    async execute(args, exec) {
      const a = args || {};
      const fromSessionId = resolveCallerSessionId(exec, d);

      // 1) 单向硬边界（未知/空会话 fail-closed）
      if (!fromSessionId || isRestrictedCallerSession(fromSessionId, { targetSession, restrictedSessions })) {
        try { log && log.miss && log.miss({ level: 'work-notify-rejected', error: 'E_ONE_WAY_ONLY', fromSessionId }); } catch {}
        return {
          ok: false,
          error: 'E_ONE_WAY_ONLY',
          deliveredByWake: false,
          message: fromSessionId
            ? `work_notify 仅允许非受限工作会话单向发送，禁止来自 ${fromSessionId} 的调用`
            : 'work_notify 无法识别调用方会话 ID（fail-closed E_ONE_WAY_ONLY）',
        };
      }

      // 2) 参数校验
      const rawTitle = String(a.title || '').trim();
      const rawSummary = String(a.summary || '').trim();
      if (!rawTitle || !rawSummary) {
        return { ok: false, error: 'E_INVALID_ARGS', deliveredByWake: false, message: 'title 与 summary 不能为空' };
      }
      const requestedMode = a.mode === undefined ? 'notice' : String(a.mode);
      if (requestedMode !== 'notice' && requestedMode !== 'wake') {
        return { ok: false, error: 'E_INVALID_MODE', deliveredByWake: false, message: `不支持的 mode=${requestedMode}，仅支持 'notice' 或 'wake'` };
      }

      const artifactPath = a.artifactPath ? String(a.artifactPath).trim() : '';
      const titleRes = truncateTitle(rawTitle, MAX_TITLE_CHARS);
      const summaryRes = truncateSummary(rawSummary, artifactPath, MAX_SUMMARY_CHARS);
      const truncated = titleRes.truncated || summaryRes.truncated;
      const nowMs = resolveNowMs(d.nowFn);
      const id = newNoticeId(nowMs);

      let effectiveMode = requestedMode;
      let deliveredByWake = false;
      let downgradedReason = '';

      if (requestedMode === 'wake') {
        if (!targetSession) {
          effectiveMode = 'notice';
          downgradedReason = 'E_TARGET_SESSION_UNCONFIGURED';
        } else if (isQuietHours(nowMs)) {
          effectiveMode = 'notice';
          downgradedReason = 'E_QUIET_HOURS';
        } else {
          globalWakeTimestamps = globalWakeTimestamps.filter((t) => (nowMs - t) >= 0 && (nowMs - t) < WAKE_WINDOW_MS);
          const prevSessionWake = lastWakeBySession.get(fromSessionId);
          const sameSessionTooSoon = prevSessionWake !== undefined && (nowMs - prevSessionWake) >= 0 && (nowMs - prevSessionWake) < SAME_SESSION_COOLDOWN_MS;
          const globalExceeded = globalWakeTimestamps.length >= MAX_WAKES_PER_HOUR;
          if (sameSessionTooSoon || globalExceeded) {
            effectiveMode = 'notice';
            downgradedReason = 'E_WAKE_RATE_LIMIT';
          } else {
            const sc = (typeof d.getSessionController === 'function')
              ? d.getSessionController()
              : (d.sessionController || null);
            if (!sc || typeof sc.prompt !== 'function') {
              effectiveMode = 'notice';
              downgradedReason = 'E_SESSION_CONTROLLER_UNAVAILABLE';
            } else {
              const framed = formatWakeMessage(titleRes.text, summaryRes.text);
              const signal = (exec && exec.signal) || new AbortController().signal;
              try {
                await sc.prompt(
                  { requestId: 'work-notify-' + id, sessionId: targetSession, mode: 'queue', content: [{ type: 'text', text: framed }] },
                  signal
                );
                deliveredByWake = true;
                lastWakeBySession.set(fromSessionId, nowMs);
                globalWakeTimestamps.push(nowMs);
              } catch (e) {
                effectiveMode = 'notice';
                deliveredByWake = false;
                downgradedReason = 'E_WAKE_DELIVERY_FAILED';
                try { log && log.miss && log.miss({ level: 'work-notify-wake-failed', id, reason: String((e && e.message) || e || '').slice(0, 160) }); } catch {}
              }
            }
          }
        }
      }

      const noticesPath = resolveWorkNoticesPath(d.noticesPath);
      const entry = {
        id,
        ts: new Date(nowMs).toISOString(),
        fromSessionId,
        title: titleRes.text,
        summary: summaryRes.text,
        artifactPath,
        mode: effectiveMode,
        deliveredByWake,
        ...(downgradedReason ? { downgradedReason } : {}),
      };
      try {
        const dir = dirname(noticesPath);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        appendFileSync(noticesPath, JSON.stringify(entry) + '\n', 'utf8');
      } catch (e) {
        return { ok: false, id, error: 'E_NOTICES_WRITE_FAILED', deliveredByWake, noticesPath, message: `写入通知队列失败：${String((e && e.message) || e || '')}` };
      }
      try {
        log && log.wake && log.wake({ level: 'work-notify', id, fromSessionId, mode: effectiveMode, requestedMode, deliveredByWake, downgradedReason: downgradedReason || undefined });
      } catch {}
      return {
        ok: true,
        id,
        mode: effectiveMode,
        requestedMode,
        deliveredByWake,
        downgradedReason,
        truncated,
        noticesPath,
        message: deliveredByWake
          ? `已通过 wake 投递至 ${targetSession}（id=${id}）`
          : (downgradedReason ? `已降级为 notice 入队（${downgradedReason}，id=${id}）` : `已写入 notice 队列（id=${id}）`),
      };
    },
  };
}

export default {
  WORK_NOTIFY_TOOL,
  MAX_TITLE_CHARS,
  MAX_SUMMARY_CHARS,
  SAME_SESSION_COOLDOWN_MS,
  MAX_WAKES_PER_HOUR,
  WAKE_WINDOW_MS,
  resolveWorkNoticesPath,
  isRestrictedCallerSession,
  isQuietHours,
  truncateTitle,
  truncateSummary,
  formatWakeMessage,
  createWorkNotifyTool,
};