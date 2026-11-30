/**
 * @fileoverview 个人主页（Profile Showcase）生涯统计聚合与资料/作品集持久化模块。
 *
 * 负责：
 * 1. 基于 `collectUsageEntriesToAggregate` 全量去重步骤计算生涯 5 项核心指标：
 *    - Lifetime tokens（历史总 Token）
 *    - Peak tokens（单日峰值 Token 及日期）
 *    - Longest task（最长连续任务时长，按同根会话连续步骤簇合并，间隔 <= 6h）
 *    - Longest streak（历史最长连续活跃天数）
 *    - Current streak（当前连续活跃天数）
 * 2. 生成 53 周 × 7 天（滚动一年）Daily / Weekly / Cumulative 热力图与曲线序列；
 * 3. 安全校验与原子持久化用户头像、昵称、`@handle` 与 Showcase 作品集卡片。
 */

import { userInfo } from 'node:os';
import { PROFILE_SHOWCASE_FILE, loadJson, saveJson } from './config.mjs';
import {
  collectUsageEntriesToAggregate,
  normalizeWorkspaceBucket,
} from './usage-aggregator.mjs';

const PROFILE_SCHEMA_VERSION = 1;
const PROFILE_MAX_DISPLAY_NAME_LEN = 64;
const PROFILE_MAX_HANDLE_LEN = 48;
const PROFILE_MAX_BIO_LEN = 200;
const PROFILE_MAX_SHOWCASE_ITEMS = 12;
const PROFILE_MAX_AVATAR_URL_LEN = 650_000;
const PROFILE_MAX_COVER_URL_LEN = 900_000;
const PROFILE_TASK_CONTINUITY_GAP_MS = 6 * 3600 * 1000;
const PROFILE_SINGLE_STEP_DURATION_CAP_MS = 2 * 3600 * 1000;
const PROFILE_HEATMAP_WEEKS = 53;
const PROFILE_SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const PROFILE_SAFE_HTTP_URL_RE = /^https?:\/\/[^\s"'<>]+$/i;
const PROFILE_SHOWCASE_ACCENTS = new Set([
  'sunset',
  'ocean',
  'midnight',
  'aurora',
  'ember',
  'violet',
]);

function profilePad2(n) {
  return String(Math.floor(Number(n) || 0)).padStart(2, '0');
}

function profileSafeTok(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function profileFormatLocalDateKey(dateObj) {
  return `${dateObj.getFullYear()}-${profilePad2(dateObj.getMonth() + 1)}-${profilePad2(dateObj.getDate())}`;
}

function profileLocalDateFromKey(dateKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  return Number.isNaN(d.getTime()) ? null : d;
}

function profileAddLocalDays(dateObj, deltaDays) {
  const next = new Date(
    dateObj.getFullYear(),
    dateObj.getMonth(),
    dateObj.getDate() + deltaDays,
    0,
    0,
    0,
    0
  );
  return next;
}

function profileSanitizeText(val, maxLen) {
  return String(val ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function profileSanitizeHandle(val) {
  const clean = profileSanitizeText(val, PROFILE_MAX_HANDLE_LEN + 2).replace(/^@+/, '');
  return clean.replace(/\s+/g, '').slice(0, PROFILE_MAX_HANDLE_LEN);
}

function profileSanitizeImageUrl(val, maxLen) {
  const raw = String(val ?? '').trim();
  if (!raw || raw.length > maxLen) return '';
  if (PROFILE_SAFE_IMAGE_DATA_URL_RE.test(raw)) return raw;
  if (PROFILE_SAFE_HTTP_URL_RE.test(raw)) return raw;
  return '';
}

function profileSanitizeLinkUrl(val) {
  const raw = String(val ?? '').trim().slice(0, 512);
  if (!raw) return '';
  return PROFILE_SAFE_HTTP_URL_RE.test(raw) ? raw : '';
}

function profileSanitizeShowcaseItem(raw, idx) {
  if (!raw || typeof raw !== 'object') return null;
  const id =
    profileSanitizeText(raw.id, 64).replace(/[^a-zA-Z0-9_-]/g, '') ||
    `sc_${Date.now().toString(36)}_${idx}`;
  const title = profileSanitizeText(raw.title, 80);
  const subtitle = profileSanitizeText(raw.subtitle, 160);
  const imageDataUrl = profileSanitizeImageUrl(raw.imageDataUrl, PROFILE_MAX_COVER_URL_LEN);
  const linkUrl = profileSanitizeLinkUrl(raw.linkUrl);
  const workspaceKey = profileSanitizeText(raw.workspaceKey, 260).toLowerCase();
  const accentRaw = String(raw.accent || '').trim().toLowerCase();
  const accent = PROFILE_SHOWCASE_ACCENTS.has(accentRaw) ? accentRaw : 'sunset';
  if (!title && !imageDataUrl && !workspaceKey) return null;
  return {
    id,
    title: title || 'Untitled Project',
    subtitle,
    imageDataUrl,
    linkUrl,
    workspaceKey,
    accent,
  };
}

export function createDefaultProfileConfig() {
  return {
    version: PROFILE_SCHEMA_VERSION,
    displayName: '',
    handle: '',
    avatarDataUrl: '',
    bio: '',
    showcase: [],
    updatedAtMs: 0,
  };
}

export function sanitizeProfileConfig(raw) {
  const base = createDefaultProfileConfig();
  if (!raw || typeof raw !== 'object') return base;
  const rawShowcase = Array.isArray(raw.showcase) ? raw.showcase : [];
  const showcase = [];
  const seenIds = new Set();
  for (let i = 0; i < rawShowcase.length && showcase.length < PROFILE_MAX_SHOWCASE_ITEMS; i++) {
    const item = profileSanitizeShowcaseItem(rawShowcase[i], i);
    if (!item || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    showcase.push(item);
  }
  return {
    version: PROFILE_SCHEMA_VERSION,
    displayName: profileSanitizeText(raw.displayName, PROFILE_MAX_DISPLAY_NAME_LEN),
    handle: profileSanitizeHandle(raw.handle),
    avatarDataUrl: profileSanitizeImageUrl(raw.avatarDataUrl, PROFILE_MAX_AVATAR_URL_LEN),
    bio: profileSanitizeText(raw.bio, PROFILE_MAX_BIO_LEN),
    showcase,
    updatedAtMs: Number.isFinite(Number(raw.updatedAtMs)) ? Math.max(0, Math.floor(Number(raw.updatedAtMs))) : 0,
  };
}

export function loadProfileConfig(filePath = PROFILE_SHOWCASE_FILE) {
  return sanitizeProfileConfig(loadJson(filePath, null));
}

export function saveProfileConfig(patch, filePath = PROFILE_SHOWCASE_FILE) {
  const current = loadProfileConfig(filePath);
  const merged = {
    ...current,
    ...(patch && typeof patch === 'object' ? patch : {}),
    updatedAtMs: Date.now(),
  };
  const sanitized = sanitizeProfileConfig(merged);
  const ok = saveJson(filePath, sanitized);
  return { ok, profile: sanitized };
}

function profileResolveDefaultIdentity(accountHint = null) {
  const email = String(accountHint?.email || '').trim();
  const accountName = String(accountHint?.name || '').trim();
  let osUser = '';
  try {
    osUser =
      (typeof userInfo === 'function' ? String(userInfo()?.username || '').trim() : '') ||
      String(process?.env?.USERNAME || process?.env?.USER || '').trim();
  } catch {
    osUser = String(process?.env?.USERNAME || process?.env?.USER || '').trim();
  }
  const emailPrefix = email.includes('@') ? email.split('@')[0].trim() : '';
  const displayName = accountName || emailPrefix || osUser || 'Antigravity';
  const rawHandle = (emailPrefix || osUser || displayName)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '');
  return {
    displayName: displayName.slice(0, PROFILE_MAX_DISPLAY_NAME_LEN),
    handle: (rawHandle || 'antigravity').slice(0, PROFILE_MAX_HANDLE_LEN),
  };
}

function profileClassifyIntensityLevel(value, thresholds) {
  const v = Number(value) || 0;
  if (v <= 0) return 0;
  if (v <= thresholds.t1) return 1;
  if (v <= thresholds.t2) return 2;
  if (v <= thresholds.t3) return 3;
  return 4;
}

function profileComputeThresholds(positiveValues) {
  if (!Array.isArray(positiveValues) || positiveValues.length === 0) {
    return { t1: 0, t2: 0, t3: 0, max: 0 };
  }
  const sorted = [...positiveValues].sort((a, b) => a - b);
  const max = sorted[sorted.length - 1];
  if (sorted.length < 4) {
    return {
      t1: max * 0.25,
      t2: max * 0.5,
      t3: max * 0.78,
      max,
    };
  }
  const pick = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))];
  // 混合分位数与对数尺度，让常规活跃日与爆发峰值在 4 档蓝点中层次分明
  const q1 = pick(0.32);
  const q2 = pick(0.62);
  const q3 = pick(0.86);
  const logMax = Math.log10(max + 1);
  const l1 = Math.pow(10, logMax * 0.65) - 1;
  const l2 = Math.pow(10, logMax * 0.8) - 1;
  const l3 = Math.pow(10, logMax * 0.92) - 1;
  return {
    t1: Math.min(q1, Math.max(1, max * 0.18), Math.max(q1 * 0.6, l1)),
    t2: Math.max(q2 * 0.75, Math.min(max * 0.45, l2)),
    t3: Math.max(q3 * 0.85, Math.min(max * 0.78, l3)),
    max,
  };
}

function profileComputeLongestTask(conversationIntervals) {
  let best = {
    durationMs: 0,
    cascadeId: '',
    title: '',
    startMs: 0,
    endMs: 0,
    tokens: 0,
    steps: 0,
  };

  for (const conv of conversationIntervals.values()) {
    const spans = conv.spans;
    if (!spans || spans.length === 0) continue;
    spans.sort((a, b) => a.startMs - b.startMs);

    let clusterStart = spans[0].startMs;
    let clusterEnd = spans[0].endMs;
    let clusterTokens = spans[0].tokens;
    let clusterSteps = 1;

    const considerCluster = () => {
      const durationMs = Math.max(0, clusterEnd - clusterStart);
      if (
        durationMs > best.durationMs ||
        (durationMs === best.durationMs && clusterTokens > best.tokens)
      ) {
        best = {
          durationMs,
          cascadeId: conv.cascadeId,
          title: conv.title,
          startMs: clusterStart,
          endMs: clusterEnd,
          tokens: clusterTokens,
          steps: clusterSteps,
        };
      }
    };

    for (let i = 1; i < spans.length; i++) {
      const sp = spans[i];
      if (sp.startMs - clusterEnd <= PROFILE_TASK_CONTINUITY_GAP_MS) {
        if (sp.endMs > clusterEnd) clusterEnd = sp.endMs;
        clusterTokens += sp.tokens;
        clusterSteps += 1;
      } else {
        considerCluster();
        clusterStart = sp.startMs;
        clusterEnd = sp.endMs;
        clusterTokens = sp.tokens;
        clusterSteps = 1;
      }
    }
    considerCluster();
  }

  return best;
}

function profileComputeStreaks(dailyMap, nowMs) {
  const activeDates = [];
  for (const [dateKey, rec] of dailyMap.entries()) {
    if (rec.tokens > 0) activeDates.push(dateKey);
  }
  if (activeDates.length === 0) {
    return { longestStreakDays: 0, currentStreakDays: 0, activeDays: 0 };
  }
  activeDates.sort();

  let longestStreakDays = 0;
  let run = 0;
  let prevDateObj = null;
  for (const dateKey of activeDates) {
    const curDateObj = profileLocalDateFromKey(dateKey);
    if (!curDateObj) continue;
    if (prevDateObj && profileFormatLocalDateKey(profileAddLocalDays(prevDateObj, 1)) === dateKey) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longestStreakDays) longestStreakDays = run;
    prevDateObj = curDateObj;
  }

  const todayObj = new Date(nowMs);
  todayObj.setHours(0, 0, 0, 0);
  const todayKey = profileFormatLocalDateKey(todayObj);
  const yesterdayObj = profileAddLocalDays(todayObj, -1);
  const yesterdayKey = profileFormatLocalDateKey(yesterdayObj);

  let cursorObj = null;
  if ((dailyMap.get(todayKey)?.tokens || 0) > 0) {
    cursorObj = todayObj;
  } else if ((dailyMap.get(yesterdayKey)?.tokens || 0) > 0) {
    cursorObj = yesterdayObj;
  }

  let currentStreakDays = 0;
  while (cursorObj) {
    const k = profileFormatLocalDateKey(cursorObj);
    if ((dailyMap.get(k)?.tokens || 0) > 0) {
      currentStreakDays += 1;
      cursorObj = profileAddLocalDays(cursorObj, -1);
    } else {
      break;
    }
  }

  return {
    longestStreakDays,
    currentStreakDays,
    activeDays: activeDates.length,
  };
}

/**
 * 纯函数聚合引擎：根据全量去重轨迹条目计算 Profile 主页全部生涯指标、热力图、周序列与累计曲线。
 *
 * @param {Array<{ cascadeId: string, title?: string, workspaceUri?: string, steps?: object[] }>} entries
 * @param {{ nowMs?: number, maxWorkspaces?: number }} [options]
 */
export function computeProfileAnalytics(entries, { nowMs = Date.now(), maxWorkspaces = 24 } = {}) {
  const safeNowMs = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  const dailyMap = new Map();
  const convIntervals = new Map();
  const workspaceMap = new Map();
  const uniqueConversations = new Set();

  let lifetimeTokens = 0;
  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let totalThinkingTokens = 0;
  let totalCalls = 0;

  for (const entry of Array.isArray(entries) ? entries : []) {
    const steps = Array.isArray(entry?.steps) ? entry.steps : [];
    if (steps.length === 0) continue;
    const cid = String(entry?.cascadeId || '').trim().toLowerCase();
    const title = String(entry?.title || '').trim();
    const workspace = normalizeWorkspaceBucket(entry?.workspaceUri);

    if (cid) {
      uniqueConversations.add(cid);
      if (!convIntervals.has(cid)) {
        convIntervals.set(cid, { cascadeId: cid, title, spans: [] });
      } else if (title && !convIntervals.get(cid).title) {
        convIntervals.get(cid).title = title;
      }
    }

    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
      if (!st || typeof st !== 'object') continue;
      const inTok = profileSafeTok(st.inputTokens);
      const cacheTok = profileSafeTok(st.cacheReadTokens);
      const outTok = profileSafeTok(st.outputTokens);
      const thinkTok = profileSafeTok(st.thinkingTokens);
      const stepTokens = inTok + cacheTok + outTok;

      lifetimeTokens += stepTokens;
      totalInputTokens += inTok;
      totalCacheReadTokens += cacheTok;
      totalOutputTokens += outTok;
      totalThinkingTokens += thinkTok;
      totalCalls += 1;

      const tMs = Number(st.createdAtMs) > 0 ? Math.floor(Number(st.createdAtMs)) : 0;
      const rawDurSec = Number(st.totalDurationSec);
      const durMs =
        Number.isFinite(rawDurSec) && rawDurSec > 0
          ? Math.min(Math.round(rawDurSec * 1000), PROFILE_SINGLE_STEP_DURATION_CAP_MS)
          : 0;

      if (cid && tMs > 0) {
        convIntervals.get(cid).spans.push({
          startMs: tMs,
          endMs: tMs + durMs,
          tokens: stepTokens,
        });
      }

      if (tMs > 0 && tMs <= safeNowMs + 24 * 3600 * 1000) {
        const d = new Date(tMs);
        if (!Number.isNaN(d.getTime())) {
          const dateKey = profileFormatLocalDateKey(d);
          let dayRec = dailyMap.get(dateKey);
          if (!dayRec) {
            const startObj = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
            dayRec = {
              dateKey,
              startMs: startObj.getTime(),
              year: d.getFullYear(),
              month: d.getMonth() + 1,
              day: d.getDate(),
              tokens: 0,
              inputTokens: 0,
              cacheReadTokens: 0,
              outputTokens: 0,
              calls: 0,
            };
            dailyMap.set(dateKey, dayRec);
          }
          dayRec.tokens += stepTokens;
          dayRec.inputTokens += inTok;
          dayRec.cacheReadTokens += cacheTok;
          dayRec.outputTokens += outTok;
          dayRec.calls += 1;
        }
      }

      if (workspace) {
        let ws = workspaceMap.get(workspace.workspaceKey);
        if (!ws) {
          ws = {
            workspaceKey: workspace.workspaceKey,
            label: workspace.label,
            workspacePath: workspace.workspacePath,
            sessionIds: new Set(),
            calls: 0,
            totalTokens: 0,
            lastTimestampMs: 0,
          };
          workspaceMap.set(workspace.workspaceKey, ws);
        }
        if (cid) ws.sessionIds.add(cid);
        ws.calls += 1;
        ws.totalTokens += stepTokens;
        if (tMs > ws.lastTimestampMs) ws.lastTimestampMs = tMs;
      }
    }
  }

  // 单日峰值
  let peakDay = {
    dateKey: '',
    startMs: 0,
    year: 0,
    month: 0,
    day: 0,
    tokens: 0,
    calls: 0,
  };
  for (const rec of dailyMap.values()) {
    if (rec.tokens > peakDay.tokens || (rec.tokens === peakDay.tokens && rec.startMs > peakDay.startMs)) {
      peakDay = {
        dateKey: rec.dateKey,
        startMs: rec.startMs,
        year: rec.year,
        month: rec.month,
        day: rec.day,
        tokens: rec.tokens,
        calls: rec.calls,
      };
    }
  }

  const longestTask = profileComputeLongestTask(convIntervals);
  const { longestStreakDays, currentStreakDays, activeDays } = profileComputeStreaks(
    dailyMap,
    safeNowMs
  );

  // 构建 53 周 × 7 天（Sun=0..Sat=6）滚动年度网格，最右侧列结束于今天所在周
  const todayObj = new Date(safeNowMs);
  todayObj.setHours(0, 0, 0, 0);
  const todayMs = todayObj.getTime();
  const currentWeekSunday = profileAddLocalDays(todayObj, -todayObj.getDay());
  const gridStartObj = profileAddLocalDays(currentWeekSunday, -(PROFILE_HEATMAP_WEEKS - 1) * 7);
  const gridStartMs = gridStartObj.getTime();

  // 窗口之前已消耗的历史基线 Token，用于 Cumulative 视图对齐 Lifetime tokens
  let priorTokens = 0;
  let datedTotalTokens = 0;
  for (const rec of dailyMap.values()) {
    datedTotalTokens += rec.tokens;
    if (rec.startMs < gridStartMs) {
      priorTokens += rec.tokens;
    }
  }
  // 将缺少时间戳的零星历史步骤也计入窗口前基线，确保 Cumulative 终点与 Lifetime 一致
  const undatedTokens = Math.max(0, lifetimeTokens - datedTotalTokens);
  priorTokens += undatedTokens;

  const dailyCells = [];
  const positiveDailyTokens = [];
  const weeklyBuckets = [];
  const cumulativePoints = [];
  let runningCumulative = priorTokens;

  for (let weekIdx = 0; weekIdx < PROFILE_HEATMAP_WEEKS; weekIdx++) {
    let weekTokens = 0;
    let weekCalls = 0;
    let weekActiveDays = 0;
    const weekStartObj = profileAddLocalDays(gridStartObj, weekIdx * 7);
    let weekEndObj = profileAddLocalDays(weekStartObj, 6);
    if (weekEndObj.getTime() > todayMs) {
      weekEndObj = todayObj;
    }

    for (let dow = 0; dow < 7; dow++) {
      const cellDate = profileAddLocalDays(weekStartObj, dow);
      const cellMs = cellDate.getTime();
      const isFuture = cellMs > todayMs;
      const dateKey = profileFormatLocalDateKey(cellDate);
      const rec = !isFuture ? dailyMap.get(dateKey) : null;
      const tokens = rec?.tokens || 0;
      const calls = rec?.calls || 0;

      if (!isFuture) {
        if (tokens > 0) {
          positiveDailyTokens.push(tokens);
          weekActiveDays += 1;
        }
        weekTokens += tokens;
        weekCalls += calls;
        runningCumulative += tokens;
        cumulativePoints.push({
          dateKey,
          startMs: cellMs,
          weekIndex: weekIdx,
          year: cellDate.getFullYear(),
          month: cellDate.getMonth() + 1,
          day: cellDate.getDate(),
          dailyTokens: tokens,
          cumulativeTokens: runningCumulative,
          calls,
        });
      }

      dailyCells.push({
        dateKey,
        startMs: cellMs,
        weekIndex: weekIdx,
        dayOfWeek: dow,
        year: cellDate.getFullYear(),
        month: cellDate.getMonth() + 1,
        day: cellDate.getDate(),
        tokens,
        calls,
        level: 0,
        isFuture,
      });
    }

    weeklyBuckets.push({
      weekIndex: weekIdx,
      startDateKey: profileFormatLocalDateKey(weekStartObj),
      endDateKey: profileFormatLocalDateKey(weekEndObj),
      startMs: weekStartObj.getTime(),
      endMs: weekEndObj.getTime(),
      startMonth: weekStartObj.getMonth() + 1,
      startDay: weekStartObj.getDate(),
      endMonth: weekEndObj.getMonth() + 1,
      endDay: weekEndObj.getDate(),
      tokens: weekTokens,
      calls: weekCalls,
      activeDays: weekActiveDays,
      level: 0,
    });
  }

  const dailyThresholds = profileComputeThresholds(positiveDailyTokens);
  for (let i = 0; i < dailyCells.length; i++) {
    const c = dailyCells[i];
    c.level = c.isFuture ? 0 : profileClassifyIntensityLevel(c.tokens, dailyThresholds);
  }

  const positiveWeeklyTokens = weeklyBuckets.map((w) => w.tokens).filter((v) => v > 0);
  const weeklyThresholds = profileComputeThresholds(positiveWeeklyTokens);
  for (let i = 0; i < weeklyBuckets.length; i++) {
    weeklyBuckets[i].level = profileClassifyIntensityLevel(
      weeklyBuckets[i].tokens,
      weeklyThresholds
    );
  }

  // 计算底部月份标签位置（对齐每月首个非未来周列，避免出现未来月份或首列月末残日错标）
  const monthLabels = [];
  let prevMonthKey = '';
  for (let weekIdx = 0; weekIdx < PROFILE_HEATMAP_WEEKS; weekIdx++) {
    const weekSun = profileAddLocalDays(gridStartObj, weekIdx * 7);
    let weekEnd = profileAddLocalDays(weekSun, 6);
    if (weekEnd.getTime() > todayMs) {
      weekEnd = todayObj;
    }
    let labelDate = null;
    if (weekIdx === 0) {
      // 第 0 列若跨月且新月占多数天数（如周日 11/30 + 周一~周六 12/1-6），直接标为新月
      if (weekSun.getMonth() !== weekEnd.getMonth() && weekEnd.getDate() >= 4) {
        labelDate = new Date(weekEnd.getFullYear(), weekEnd.getMonth(), 1);
      } else {
        labelDate = weekSun;
      }
    } else if (weekSun.getMonth() !== weekEnd.getMonth()) {
      labelDate = new Date(weekEnd.getFullYear(), weekEnd.getMonth(), 1);
    } else if (weekSun.getDate() === 1) {
      labelDate = weekSun;
    }
    if (!labelDate || labelDate.getTime() > todayMs) continue;
    const mk = `${labelDate.getFullYear()}-${labelDate.getMonth() + 1}`;
    if (mk === prevMonthKey) continue;
    if (monthLabels.length > 0 && weekIdx - monthLabels[monthLabels.length - 1].weekIndex < 3) {
      if (monthLabels.length === 1 && monthLabels[0].weekIndex === 0) {
        monthLabels[0] = {
          weekIndex: weekIdx,
          year: labelDate.getFullYear(),
          month: labelDate.getMonth() + 1,
        };
        prevMonthKey = mk;
      }
      continue;
    }
    monthLabels.push({
      weekIndex: weekIdx,
      year: labelDate.getFullYear(),
      month: labelDate.getMonth() + 1,
    });
    prevMonthKey = mk;
  }

  const availableWorkspaces = Array.from(workspaceMap.values())
    .filter((w) => w.totalTokens > 0 || w.calls > 0)
    .sort((a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls)
    .slice(0, maxWorkspaces)
    .map((w) => ({
      workspaceKey: w.workspaceKey,
      label: w.label,
      workspacePath: w.workspacePath,
      sessionCount: w.sessionIds.size,
      calls: w.calls,
      totalTokens: w.totalTokens,
      lastTimestampMs: w.lastTimestampMs,
    }));

  const promptTokens = totalInputTokens + totalCacheReadTokens;
  const cacheHitPct =
    promptTokens > 0 ? +((totalCacheReadTokens / promptTokens) * 100).toFixed(1) : 0;

  return {
    lifetimeTokens,
    totalInputTokens,
    totalCacheReadTokens,
    totalOutputTokens,
    totalThinkingTokens,
    cacheHitPct,
    totalCalls,
    totalConversations: uniqueConversations.size,
    activeDays,
    peakDay,
    longestTask,
    longestStreakDays,
    currentStreakDays,
    heatmap: {
      weeks: PROFILE_HEATMAP_WEEKS,
      priorTokens,
      maxDailyTokens: dailyThresholds.max,
      maxWeeklyTokens: weeklyThresholds.max,
      monthLabels,
      daily: dailyCells,
      weekly: weeklyBuckets,
      cumulative: cumulativePoints,
    },
    availableWorkspaces,
  };
}

/**
 * 构建 `/api/profile` 完整响应载荷。
 *
 * @param {{
 *   endpoint?: object|null,
 *   nowMs?: number,
 *   accountHint?: { name?: string, email?: string }|null,
 *   profileFilePath?: string,
 *   entriesOverride?: object[]|null
 * }} [options]
 */
export function buildProfilePayload({
  endpoint = null,
  nowMs = Date.now(),
  accountHint = null,
  profileFilePath = PROFILE_SHOWCASE_FILE,
  entriesOverride = null,
} = {}) {
  const stored = loadProfileConfig(profileFilePath);
  const defaults = profileResolveDefaultIdentity(accountHint);
  const entries = Array.isArray(entriesOverride)
    ? entriesOverride
    : collectUsageEntriesToAggregate(new Set(), endpoint);
  const analytics = computeProfileAnalytics(entries, { nowMs });

  const wsLookup = new Map(
    analytics.availableWorkspaces.map((w) => [w.workspaceKey, w])
  );
  const enrichedShowcase = stored.showcase.map((item) => {
    const matchedWs = item.workspaceKey ? wsLookup.get(item.workspaceKey) || null : null;
    return {
      ...item,
      ...(matchedWs
        ? {
            workspaceLabel: matchedWs.label,
            workspaceTokens: matchedWs.totalTokens,
            workspaceSessions: matchedWs.sessionCount,
          }
        : {}),
    };
  });

  return {
    ok: true,
    profile: {
      ...stored,
      effectiveDisplayName: stored.displayName || defaults.displayName,
      effectiveHandle: stored.handle || defaults.handle,
      showcase: enrichedShowcase,
    },
    defaults,
    stats: {
      lifetimeTokens: analytics.lifetimeTokens,
      totalInputTokens: analytics.totalInputTokens,
      totalCacheReadTokens: analytics.totalCacheReadTokens,
      totalOutputTokens: analytics.totalOutputTokens,
      totalThinkingTokens: analytics.totalThinkingTokens,
      cacheHitPct: analytics.cacheHitPct,
      totalCalls: analytics.totalCalls,
      totalConversations: analytics.totalConversations,
      activeDays: analytics.activeDays,
      peakDay: analytics.peakDay,
      longestTask: analytics.longestTask,
      longestStreakDays: analytics.longestStreakDays,
      currentStreakDays: analytics.currentStreakDays,
    },
    heatmap: analytics.heatmap,
    availableWorkspaces: analytics.availableWorkspaces,
    generatedAtMs: Date.now(),
  };
}
