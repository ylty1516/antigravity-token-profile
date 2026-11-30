/**
 * @fileoverview Formatters dedicated to the Profile Showcase view (tokens in
 * Chinese 亿/万 or Western B/M/K compact units, durations like `1d 2h`, and
 * localized month/day labels for the 53-week activity heatmap).
 */

import { getEffectiveLocale } from '../i18n/index.js';
import { formatShortMonthName } from './formatters.js';

function stripTrailingDotZero(str) {
  return String(str).replace(/\.0$/, '');
}

/**
 * 格式化个人主页 Token 数值（中文环境使用 `亿` / `万` 匹配参考图效果，其余语言使用 `B` / `M` / `K`）。
 *
 * @param {number} rawTokens
 * @param {string} [locale]
 * @returns {string}
 */
export function formatProfileTokens(rawTokens, locale = getEffectiveLocale()) {
  const n = Number(rawTokens);
  if (!Number.isFinite(n) || n <= 0) return '0';
  const loc = String(locale || 'zh-CN');
  if (loc === 'zh-CN' || loc === 'zh-TW') {
    const unitYi = loc === 'zh-TW' ? '億' : '亿';
    const unitWan = loc === 'zh-TW' ? '萬' : '万';
    if (n >= 1e8) {
      const val = n / 1e8;
      return `${val >= 1000 ? Math.round(val) : stripTrailingDotZero(val.toFixed(1))}${unitYi}`;
    }
    if (n >= 1e4) {
      const val = n / 1e4;
      return `${val >= 100 ? Math.round(val) : stripTrailingDotZero(val.toFixed(1))}${unitWan}`;
    }
    return Math.round(n).toLocaleString('en-US');
  }
  if (n >= 1e9) {
    return `${stripTrailingDotZero((n / 1e9).toFixed(1))}B`;
  }
  if (n >= 1e6) {
    return `${stripTrailingDotZero((n / 1e6).toFixed(1))}M`;
  }
  if (n >= 1e3) {
    return `${stripTrailingDotZero((n / 1e3).toFixed(1))}K`;
  }
  return String(Math.round(n));
}

/**
 * 格式化最长任务时长（如 `1d 2h`、`5h 18m`、`42m`、`<1m`、`0m`）。
 *
 * @param {number} durationMs
 * @returns {string}
 */
export function formatProfileDuration(durationMs) {
  const ms = Number(durationMs);
  if (!Number.isFinite(ms) || ms <= 0) return '0m';
  const totalMins = Math.floor(ms / 60_000);
  if (totalMins < 1) return '<1m';
  const days = Math.floor(totalMins / (24 * 60));
  const hours = Math.floor((totalMins % (24 * 60)) / 60);
  const mins = totalMins % 60;
  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  return `${mins}m`;
}

/**
 * 格式化热力图底部月份刻度标签（中文/日文 `12月`、`1月`；韩文 `12월`；其余短月名）。
 *
 * @param {number} month 1..12
 * @param {string} [locale]
 * @returns {string}
 */
export function formatProfileMonthAxis(month, locale = getEffectiveLocale()) {
  const m = Number(month);
  if (!(m >= 1 && m <= 12)) return '';
  const loc = String(locale || 'zh-CN');
  if (loc === 'zh-CN' || loc === 'zh-TW' || loc === 'ja-JP') {
    return `${m}月`;
  }
  if (loc === 'ko-KR') {
    return `${m}월`;
  }
  return formatShortMonthName(m - 1, loc, { stripTrailingDot: true });
}

/**
 * 格式化热力图悬浮气泡日期（中文/日文 `11月24日`；韩文 `11월 24일`；英文 `Nov 24`）。
 *
 * @param {number} month 1..12
 * @param {number} day 1..31
 * @param {string} [locale]
 * @returns {string}
 */
export function formatProfileDayLabel(month, day, locale = getEffectiveLocale()) {
  const m = Number(month);
  const d = Number(day);
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return '';
  const loc = String(locale || 'zh-CN');
  if (loc === 'zh-CN' || loc === 'zh-TW' || loc === 'ja-JP') {
    return `${m}月${d}日`;
  }
  if (loc === 'ko-KR') {
    return `${m}월 ${d}일`;
  }
  return `${formatShortMonthName(m - 1, loc, { stripTrailingDot: true })} ${d}`;
}

/**
 * 格式化周视图悬浮气泡日期区间。
 */
export function formatProfileWeekRange(weekObj, locale = getEffectiveLocale()) {
  if (!weekObj) return '';
  const startStr = formatProfileDayLabel(weekObj.startMonth, weekObj.startDay, locale);
  const endStr = formatProfileDayLabel(weekObj.endMonth, weekObj.endDay, locale);
  return startStr === endStr ? startStr : `${startStr} – ${endStr}`;
}
