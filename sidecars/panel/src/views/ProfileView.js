/**
 * @fileoverview ProfileView — 暗黑极简风个人 Token 战绩主页与 Showcase 展示视图。
 *
 * 视觉与功能设计：
 * 1. 顶部居中圆形头像、显示名称与 `@handle`；
 * 2. 5 项生涯核心指标胶囊条（Lifetime tokens / Peak tokens / Longest task / Longest streak / Current streak）；
 * 3. Showcase 作品集展示区（支持自定义上传封面、内置暗黑渐变艺术封面、关联本地 Antigravity 工作区自动显示项目 Token）；
 * 4. Token activity 53 周蓝点热力图（Daily / Weekly / Cumulative 三视图切换 + 悬停圆角深色浮层气泡）；
 * 5. 同时适配插件侧边栏/弹窗与浏览器 `/profile` 全屏沉浸式大屏模式。
 */

import { defineComponent } from '../core/component.js';
import { h, patchAttr, patchClasses, patchText } from '../core/domPatch.js';
import { isWindowOverlayMode } from '../core/httpClient.js';
import { copyTextWithFeedback } from '../core/fileExportClient.js';
import {
  formatProfileDayLabel,
  formatProfileDuration,
  formatProfileMonthAxis,
  formatProfileTokens,
  formatProfileWeekRange,
} from '../core/profileFormatters.js';
import { getEffectiveLocale, i18nStore, t } from '../i18n/index.js';
import { createSvgIcon, patchSvgIcon } from '../icons/SvgIcon.js';
import { CustomScrollbar } from '../components/ui/CustomScrollbar.js';
import {
  compressImageFileToDataUrl,
  fetchProfile,
  profileStore,
  saveProfile,
  setProfileFullscreen,
} from '../store/profileStore.js';
import { telemetryStore } from '../store/telemetryStore.js';
import { showUiToast, uiStore } from '../store/uiStore.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const SHOWCASE_ACCENT_OPTIONS = Object.freeze([
  { value: 'sunset', label: 'Sunset' },
  { value: 'ocean', label: 'Ocean' },
  { value: 'midnight', label: 'Midnight' },
  { value: 'aurora', label: 'Aurora' },
  { value: 'ember', label: 'Ember' },
  { value: 'violet', label: 'Violet' },
]);

function isStandaloneWebRuntime() {
  return (
    typeof window !== 'undefined' &&
    !window.sidecar?.fetch &&
    !isWindowOverlayMode()
  );
}

function createSvgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) {
      el.setAttribute(k, String(v));
    }
  }
  return el;
}

function formatExactNumber(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '0';
  return Math.round(num).toLocaleString('en-US');
}

function resolveInitialChar(name) {
  const clean = String(name || '').trim();
  if (!clean) return 'A';
  return clean.slice(0, 1).toUpperCase();
}

function replaceElementChildren(parentEl, nodes = []) {
  if (!parentEl) return;
  if (typeof parentEl.replaceChildren === 'function') {
    parentEl.replaceChildren(...nodes);
    return;
  }
  while (parentEl.firstChild) {
    parentEl.removeChild(parentEl.firstChild);
  }
  for (const node of nodes) {
    if (node) parentEl.appendChild(node);
  }
}

export const ProfileView = defineComponent({
  name: 'ProfileView',
  setup({ onCleanup }) {
    let hasInitialFetched = false;
    let lastAutoScrolledSig = '';

    // -----------------------------------------------------------------------
    // 顶部操作栏（大屏模式下淡雅悬浮在右上角；常规模式下贴齐内容顶部右侧）
    // -----------------------------------------------------------------------
    const modeSwitchIcon = createSvgIcon('maximize', { size: 13 });
    const modeSwitchText = h('span');
    const modeSwitchBtn = h(
      'button',
      {
        type: 'button',
        className: 'profile-action-btn',
        onClick: () => {
          const st = profileStore.getState();
          setProfileFullscreen(!st.fullscreen, { syncUrl: isStandaloneWebRuntime() });
        },
      },
      [modeSwitchIcon, modeSwitchText]
    );

    const openWebIcon = createSvgIcon('external-link', { size: 13 });
    const openWebText = h('span', { text: t('profile.openWebBtn') });
    const openWebBtn = h(
      'button',
      {
        type: 'button',
        className: 'profile-action-btn',
        hidden: isStandaloneWebRuntime(),
        onClick: () => {
          const st = profileStore.getState();
          const port = Number(st.data?.standalonePort || 0);
          if (port > 0) {
            const url = `http://127.0.0.1:${port}/profile`;
            try {
              window.open(url, '_blank', 'noopener,noreferrer');
            } catch {
              void copyTextWithFeedback(url, url);
            }
            return;
          }
          const cmd = 'node sidecars/panel/standalone.mjs --port 8787';
          void copyTextWithFeedback(cmd, t('profile.openWebCopied'));
        },
      },
      [openWebIcon, openWebText]
    );

    const editProfileBtnText = h('span', { text: t('profile.editBtn') });
    const editProfileBtn = h(
      'button',
      {
        type: 'button',
        className: 'profile-action-btn',
        onClick: () => openEditor(''),
      },
      [createSvgIcon('edit', { size: 13 }), editProfileBtnText]
    );

    const refreshBtn = h(
      'button',
      {
        type: 'button',
        className: 'profile-action-btn is-icon-only',
        'aria-label': t('profile.refreshBtn'),
        title: t('profile.refreshBtn'),
        onClick: () => {
          void fetchProfile({ force: true });
        },
      },
      [createSvgIcon('refresh', { size: 13 })]
    );

    const topActionsEl = h('div', { className: 'profile-top-actions' }, [
      modeSwitchBtn,
      openWebBtn,
      editProfileBtn,
      refreshBtn,
    ]);

    // -----------------------------------------------------------------------
    // 1. Hero 区域（头像、昵称、@handle）
    // -----------------------------------------------------------------------
    const avatarImgEl = h('img', {
      className: 'profile-avatar-img',
      alt: 'Avatar',
      hidden: true,
    });
    const avatarFallbackEl = h('span', { className: 'profile-avatar-fallback', text: 'A' });
    const avatarOverlayEl = h('span', { className: 'profile-avatar-hover', 'aria-hidden': 'true' }, [
      createSvgIcon('edit', { size: 16 }),
    ]);
    const avatarBtn = h(
      'button',
      {
        type: 'button',
        className: 'profile-avatar-btn',
        title: t('profile.editBtn'),
        onClick: () => openEditor(''),
      },
      [avatarImgEl, avatarFallbackEl, avatarOverlayEl]
    );

    const displayNameEl = h('h1', { className: 'profile-display-name', text: 'Antigravity' });
    const handleEl = h('div', { className: 'profile-handle', text: '@antigravity' });

    const heroEl = h('section', { className: 'profile-hero' }, [
      avatarBtn,
      displayNameEl,
      handleEl,
    ]);

    // -----------------------------------------------------------------------
    // 2. 生涯 5 指标胶囊条
    // -----------------------------------------------------------------------
    function createStatCell(labelKey) {
      const valueEl = h('div', { className: 'profile-stat-value', text: '—' });
      const labelEl = h('div', { className: 'profile-stat-label', text: t(labelKey) });
      const cellEl = h('div', { className: 'profile-stat-cell' }, [valueEl, labelEl]);
      return { cellEl, valueEl, labelEl, labelKey };
    }

    const statLifetime = createStatCell('profile.lifetimeTokens');
    const statPeak = createStatCell('profile.peakTokens');
    const statLongestTask = createStatCell('profile.longestTask');
    const statLongestStreak = createStatCell('profile.longestStreak');
    const statCurrentStreak = createStatCell('profile.currentStreak');
    const allStatCells = [
      statLifetime,
      statPeak,
      statLongestTask,
      statLongestStreak,
      statCurrentStreak,
    ];

    const statsPillEl = h('section', { className: 'profile-stats-pill', 'aria-label': 'Career stats' }, [
      statLifetime.cellEl,
      statPeak.cellEl,
      statLongestTask.cellEl,
      statLongestStreak.cellEl,
      statCurrentStreak.cellEl,
    ]);

    // -----------------------------------------------------------------------
    // 3. Showcase 作品集区域
    // -----------------------------------------------------------------------
    const showcaseHeadingEl = h('h2', {
      className: 'profile-section-title',
      text: t('profile.showcaseTitle'),
    });
    const addShowcaseInlineText = h('span', { text: t('profile.addShowcase') });
    const addShowcaseInlineBtn = h(
      'button',
      {
        type: 'button',
        className: 'profile-ghost-link',
        onClick: () => openEditor('__new__'),
      },
      [createSvgIcon('plus', { size: 12 }), addShowcaseInlineText]
    );
    const showcaseGridEl = h('div', { className: 'profile-showcase-grid' });
    const showcaseSectionEl = h('section', { className: 'profile-section profile-showcase-section' }, [
      h('div', { className: 'profile-section-head' }, [showcaseHeadingEl, addShowcaseInlineBtn]),
      showcaseGridEl,
    ]);

    // -----------------------------------------------------------------------
    // 4. Token activity 区域（Daily / Weekly / Cumulative + 悬浮圆角气泡）
    // -----------------------------------------------------------------------
    const activityHeadingEl = h('h2', {
      className: 'profile-section-title',
      text: t('profile.activityTitle'),
    });

    const activityTabButtons = {};
    const ACTIVITY_TABS = [
      { key: 'daily', labelKey: 'profile.tabDaily' },
      { key: 'weekly', labelKey: 'profile.tabWeekly' },
      { key: 'cumulative', labelKey: 'profile.tabCumulative' },
    ];
    const activityTabsEl = h(
      'div',
      { className: 'profile-activity-tabs', role: 'tablist' },
      ACTIVITY_TABS.map((tab) => {
        const btn = h('button', {
          type: 'button',
          role: 'tab',
          className: 'profile-activity-tab',
          text: t(tab.labelKey),
          onClick: () => {
            if (profileStore.getState().activityMode !== tab.key) {
              hideActivityTooltip();
              profileStore.setState({ activityMode: tab.key });
            }
          },
        });
        activityTabButtons[tab.key] = { btn, labelKey: tab.labelKey };
        return btn;
      })
    );

    const tooltipDateEl = h('div', { className: 'profile-tip-date' });
    const tooltipValEl = h('div', { className: 'profile-tip-val' });
    const tooltipSubEl = h('div', { className: 'profile-tip-sub', hidden: true });
    const activityTooltipEl = h(
      'div',
      { className: 'profile-activity-tooltip', role: 'tooltip', hidden: true },
      [tooltipDateEl, tooltipValEl, tooltipSubEl]
    );

    const activityCanvasHostEl = h('div', { className: 'profile-activity-canvas-host' });
    const activityBodyEl = h('div', { className: 'profile-activity-body' }, [
      activityCanvasHostEl,
      activityTooltipEl,
    ]);

    const activitySectionEl = h('section', { className: 'profile-section profile-activity-section' }, [
      h('div', { className: 'profile-section-head' }, [activityHeadingEl, activityTabsEl]),
      activityBodyEl,
    ]);

    const loadingNoticeEl = h('div', {
      className: 'profile-loading-hint',
      hidden: true,
      text: t('profile.loading'),
    });

    const stageInnerEl = h('div', { className: 'profile-stage-inner' }, [
      topActionsEl,
      heroEl,
      statsPillEl,
      loadingNoticeEl,
      showcaseSectionEl,
      activitySectionEl,
    ]);

    const scrollContentEl = h('div', { className: 'profile-scroll-content' }, [stageInnerEl]);
    const viewScrollbar = CustomScrollbar({
      className: 'profile-view-scroll',
      contentEl: scrollContentEl,
    });

    // -----------------------------------------------------------------------
    // 悬浮圆角气泡定位（对齐参考图 2：居中显示在悬停蓝点/柱体/曲线点上方）
    // -----------------------------------------------------------------------
    function hideActivityTooltip() {
      patchAttr(activityTooltipEl, 'hidden', true);
    }

    function showActivityTooltipAt(anchorX, anchorY, { dateText, valText, subText = '' }) {
      patchText(tooltipDateEl, dateText);
      patchText(tooltipValEl, valText);
      const hasSub = Boolean(subText);
      patchAttr(tooltipSubEl, 'hidden', !hasSub);
      if (hasSub) patchText(tooltipSubEl, subText);
      patchAttr(activityTooltipEl, 'hidden', false);

      const hostRect = activityBodyEl.getBoundingClientRect?.();
      const tipRect = activityTooltipEl.getBoundingClientRect?.();
      const hostW = hostRect?.width || 680;
      const tipW = tipRect?.width || 130;
      const tipH = tipRect?.height || 52;

      const halfW = tipW / 2;
      const clampedX = Math.max(halfW + 4, Math.min(hostW - halfW - 4, anchorX));
      let topY = anchorY - tipH - 12;
      if (topY < -tipH - 18) {
        topY = anchorY + 14;
      }
      activityTooltipEl.style.left = `${Math.round(clampedX)}px`;
      activityTooltipEl.style.top = `${Math.round(topY)}px`;
    }

    function positionTooltipForElement(targetEl, payload) {
      const hostRect = activityBodyEl.getBoundingClientRect?.();
      const elRect = targetEl?.getBoundingClientRect?.();
      if (!hostRect || !elRect) return;
      const cx = elRect.left - hostRect.left + elRect.width / 2;
      const cy = elRect.top - hostRect.top;
      showActivityTooltipAt(cx, cy, payload);
    }

    // -----------------------------------------------------------------------
    // 渲染底部月份刻度轴（严格对齐 53 周列位置）
    // -----------------------------------------------------------------------
    function buildMonthAxisEl(monthLabels, totalWeeks, locale) {
      const weeks = Math.max(1, Number(totalWeeks) || 53);
      const axisEl = h('div', { className: 'profile-hm-months' });
      for (const item of Array.isArray(monthLabels) ? monthLabels : []) {
        const pct = Math.min(95.5, (item.weekIndex / weeks) * 100);
        const lbl = h('span', {
          className: 'profile-hm-month-lbl',
          text: formatProfileMonthAxis(item.month, locale),
        });
        lbl.style.left = `${pct.toFixed(3)}%`;
        axisEl.appendChild(lbl);
      }
      return axisEl;
    }

    // -----------------------------------------------------------------------
    // 渲染 Daily 53×7 发光蓝点热力图（1:1 匹配参考图）
    // -----------------------------------------------------------------------
    function renderDailyHeatmap(heatmap, locale) {
      const weeks = Math.max(1, Number(heatmap?.weeks) || 53);
      const daily = Array.isArray(heatmap?.daily) ? heatmap.daily : [];

      const gridEl = h('div', {
        className: 'profile-hm-grid',
        onMouseleave: () => hideActivityTooltip(),
      });
      gridEl.style.setProperty?.('--hm-weeks', String(weeks));

      const frag =
        typeof document.createDocumentFragment === 'function'
          ? document.createDocumentFragment()
          : gridEl;
      for (let i = 0; i < daily.length; i++) {
        const cell = daily[i];
        const dotEl = document.createElement('button');
        dotEl.type = 'button';
        dotEl.className = cell.isFuture ? 'profile-hm-dot is-future' : 'profile-hm-dot';
        dotEl.setAttribute('data-level', String(cell.level || 0));
        if (cell.isFuture) {
          dotEl.disabled = true;
          dotEl.tabIndex = -1;
          dotEl.setAttribute('aria-hidden', 'true');
        } else {
          const dayLabel = formatProfileDayLabel(cell.month, cell.day, locale);
          const tokStr = formatProfileTokens(cell.tokens, locale);
          const valLine = t('profile.tokensUnit', { val: tokStr });
          dotEl.setAttribute('aria-label', `${dayLabel} ${valLine}`);
          const onEnter = () => {
            positionTooltipForElement(dotEl, {
              dateText: dayLabel,
              valText: valLine,
            });
          };
          dotEl.addEventListener('mouseenter', onEnter);
          dotEl.addEventListener('focus', onEnter);
          dotEl.addEventListener('blur', hideActivityTooltip);
        }
        frag.appendChild(dotEl);
      }
      if (frag !== gridEl) {
        gridEl.appendChild(frag);
      }

      const monthsEl = buildMonthAxisEl(heatmap?.monthLabels, weeks, locale);
      const matrixInner = h('div', { className: 'profile-hm-matrix-inner' }, [gridEl, monthsEl]);
      const scrollWrap = h(
        'div',
        {
          className: 'profile-hm-scroll',
          onScroll: () => hideActivityTooltip(),
        },
        [matrixInner]
      );

      replaceElementChildren(activityCanvasHostEl, [scrollWrap]);

      // 窄屏侧边栏中默认滚动到最右侧，优先呈现最新月份与今天
      const sig = `${weeks}:${daily.length}`;
      if (lastAutoScrolledSig !== sig && typeof requestAnimationFrame === 'function') {
        lastAutoScrolledSig = sig;
        requestAnimationFrame(() => {
          if (scrollWrap.scrollWidth > scrollWrap.clientWidth + 4) {
            scrollWrap.scrollLeft = scrollWrap.scrollWidth;
          }
        });
      }
    }

    // -----------------------------------------------------------------------
    // 渲染 Weekly 53 周发光蓝柱图
    // -----------------------------------------------------------------------
    function renderWeeklyChart(heatmap, locale) {
      const weeksList = Array.isArray(heatmap?.weekly) ? heatmap.weekly : [];
      const weeks = Math.max(1, weeksList.length || 53);
      const maxVal = Math.max(1, Number(heatmap?.maxWeeklyTokens) || 0);

      const barsEl = h('div', {
        className: 'profile-weekly-bars',
        onMouseleave: () => hideActivityTooltip(),
      });
      barsEl.style.setProperty?.('--hm-weeks', String(weeks));

      const frag =
        typeof document.createDocumentFragment === 'function'
          ? document.createDocumentFragment()
          : barsEl;
      for (let i = 0; i < weeksList.length; i++) {
        const wk = weeksList[i];
        const ratio = wk.tokens > 0 ? Math.max(0.08, Math.pow(wk.tokens / maxVal, 0.72)) : 0;
        const barCol = document.createElement('button');
        barCol.type = 'button';
        barCol.className = 'profile-weekly-col';
        const fill = document.createElement('span');
        fill.className = 'profile-weekly-bar';
        fill.setAttribute('data-level', String(wk.level || 0));
        fill.style.height = wk.tokens > 0 ? `${Math.round(ratio * 100)}%` : '5px';
        barCol.appendChild(fill);

        const rangeLabel = formatProfileWeekRange(wk, locale);
        const valLine = t('profile.tokensUnit', { val: formatProfileTokens(wk.tokens, locale) });
        const subLine =
          wk.calls > 0
            ? t('profile.tooltipActiveDays', { days: wk.activeDays, calls: wk.calls })
            : '';
        barCol.setAttribute('aria-label', `${rangeLabel} ${valLine}`);
        const onEnter = () => {
          positionTooltipForElement(fill, {
            dateText: rangeLabel,
            valText: valLine,
            subText: subLine,
          });
        };
        barCol.addEventListener('mouseenter', onEnter);
        barCol.addEventListener('focus', onEnter);
        barCol.addEventListener('blur', hideActivityTooltip);
        frag.appendChild(barCol);
      }
      if (frag !== barsEl) {
        barsEl.appendChild(frag);
      }

      const monthsEl = buildMonthAxisEl(heatmap?.monthLabels, weeks, locale);
      const inner = h('div', { className: 'profile-hm-matrix-inner' }, [barsEl, monthsEl]);
      const scrollWrap = h(
        'div',
        {
          className: 'profile-hm-scroll',
          onScroll: () => hideActivityTooltip(),
        },
        [inner]
      );
      replaceElementChildren(activityCanvasHostEl, [scrollWrap]);
    }

    // -----------------------------------------------------------------------
    // 渲染 Cumulative 累计 Token 曲线图（纯 SVG + 悬停指示点）
    // -----------------------------------------------------------------------
    function renderCumulativeChart(heatmap, locale) {
      const points = Array.isArray(heatmap?.cumulative) ? heatmap.cumulative : [];
      const weeks = Math.max(1, Number(heatmap?.weeks) || 53);
      if (points.length === 0) {
        replaceElementChildren(activityCanvasHostEl, [
          h('div', { className: 'profile-empty-note', text: t('profile.emptyActivity') }),
        ]);
        return;
      }

      const vbW = 795;
      const vbH = 114;
      const padTop = 10;
      const padBot = 6;
      const plotH = vbH - padTop - padBot;
      const minVal = points[0].cumulativeTokens;
      const maxVal = Math.max(minVal + 1, points[points.length - 1].cumulativeTokens);
      const totalSpanSlots = Math.max(1, weeks * 7 - 1);

      const coords = points.map((pt, idx) => {
        const x = (idx / totalSpanSlots) * vbW;
        const norm = (pt.cumulativeTokens - minVal) / (maxVal - minVal);
        const y = padTop + plotH * (1 - norm);
        return { x, y, pt };
      });

      const gradId = `profileCumGrad_${Math.random().toString(36).slice(2, 8)}`;
      const svg = createSvgEl('svg', {
        class: 'profile-cum-svg',
        viewBox: `0 0 ${vbW} ${vbH}`,
        preserveAspectRatio: 'none',
      });

      const defs = createSvgEl('defs');
      const grad = createSvgEl('linearGradient', {
        id: gradId,
        x1: '0',
        y1: '0',
        x2: '0',
        y2: '1',
      });
      grad.appendChild(createSvgEl('stop', { offset: '0%', 'stop-color': '#1282ff', 'stop-opacity': '0.32' }));
      grad.appendChild(createSvgEl('stop', { offset: '100%', 'stop-color': '#1282ff', 'stop-opacity': '0.0' }));
      defs.appendChild(grad);
      svg.appendChild(defs);

      // 细微水平参考线
      for (let g = 0; g < 3; g++) {
        const gy = padTop + (plotH * g) / 2;
        svg.appendChild(
          createSvgEl('line', {
            x1: 0,
            y1: gy.toFixed(1),
            x2: vbW,
            y2: gy.toFixed(1),
            class: 'profile-cum-gridline',
          })
        );
      }

      const lineParts = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'}${c.x.toFixed(2)},${c.y.toFixed(2)}`);
      const lineD = lineParts.join(' ');
      const lastC = coords[coords.length - 1];
      const firstC = coords[0];
      const areaD = `${lineD} L${lastC.x.toFixed(2)},${vbH} L${firstC.x.toFixed(2)},${vbH} Z`;

      svg.appendChild(createSvgEl('path', { d: areaD, fill: `url(#${gradId})` }));
      svg.appendChild(createSvgEl('path', { d: lineD, class: 'profile-cum-line' }));

      const hoverLine = createSvgEl('line', {
        x1: 0,
        y1: padTop,
        x2: 0,
        y2: vbH,
        class: 'profile-cum-crosshair',
        style: 'display:none',
      });
      const hoverDot = createSvgEl('circle', {
        cx: 0,
        cy: 0,
        r: 4.5,
        class: 'profile-cum-dot',
        style: 'display:none',
      });
      svg.appendChild(hoverLine);
      svg.appendChild(hoverDot);

      const svgStage = h(
        'div',
        {
          className: 'profile-cum-stage',
          onMousemove: (e) => {
            const rect = svgStage.getBoundingClientRect?.();
            const hostRect = activityBodyEl.getBoundingClientRect?.();
            if (!rect || !hostRect || rect.width <= 0) return;
            const relX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
            const targetVbX = (relX / rect.width) * vbW;
            let bestIdx = 0;
            let bestDist = Infinity;
            for (let i = 0; i < coords.length; i++) {
              const d = Math.abs(coords[i].x - targetVbX);
              if (d < bestDist) {
                bestDist = d;
                bestIdx = i;
              }
            }
            const hit = coords[bestIdx];
            hoverLine.setAttribute('x1', hit.x.toFixed(2));
            hoverLine.setAttribute('x2', hit.x.toFixed(2));
            hoverLine.style.display = '';
            hoverDot.setAttribute('cx', hit.x.toFixed(2));
            hoverDot.setAttribute('cy', hit.y.toFixed(2));
            hoverDot.style.display = '';

            const pxX = rect.left - hostRect.left + (hit.x / vbW) * rect.width;
            const pxY = rect.top - hostRect.top + (hit.y / vbH) * rect.height;
            showActivityTooltipAt(pxX, pxY, {
              dateText: formatProfileDayLabel(hit.pt.month, hit.pt.day, locale),
              valText: t('profile.tooltipCumulative', {
                val: formatProfileTokens(hit.pt.cumulativeTokens, locale),
              }),
              subText:
                hit.pt.dailyTokens > 0
                  ? `+${t('profile.tokensUnit', { val: formatProfileTokens(hit.pt.dailyTokens, locale) })}`
                  : '',
            });
          },
          onMouseleave: () => {
            hoverLine.style.display = 'none';
            hoverDot.style.display = 'none';
            hideActivityTooltip();
          },
        },
        [svg]
      );

      const monthsEl = buildMonthAxisEl(heatmap?.monthLabels, weeks, locale);
      const inner = h('div', { className: 'profile-hm-matrix-inner' }, [svgStage, monthsEl]);
      replaceElementChildren(activityCanvasHostEl, [
        h('div', { className: 'profile-hm-scroll' }, [inner]),
      ]);
    }

    // -----------------------------------------------------------------------
    // 渲染 Showcase 作品集卡片（含自动工作区推荐兜底）
    // -----------------------------------------------------------------------
    function buildShowcaseCardEl(item, { isAuto = false, locale }) {
      const hasCover = Boolean(item.imageDataUrl);
      const accentClass = `accent-${item.accent || 'sunset'}`;
      const tokBadgeText =
        Number(item.workspaceTokens) > 0
          ? t('profile.tokensUnit', { val: formatProfileTokens(item.workspaceTokens, locale) })
          : '';

      let artInner;
      if (hasCover) {
        artInner = h('div', { className: 'profile-showcase-art has-image' }, [
          h('img', {
            className: 'profile-showcase-img',
            src: item.imageDataUrl,
            alt: item.title || 'Showcase',
          }),
          h('div', { className: 'profile-showcase-overlay' }, [
            h('div', { className: 'profile-showcase-overlay-title', text: item.title || '' }),
            ...(item.subtitle
              ? [h('div', { className: 'profile-showcase-overlay-sub', text: item.subtitle })]
              : []),
            ...(tokBadgeText
              ? [h('div', { className: 'profile-showcase-token-pill', text: tokBadgeText })]
              : []),
          ]),
        ]);
      } else {
        artInner = h('div', { className: `profile-showcase-art is-generated ${accentClass}` }, [
          h('div', { className: 'profile-showcase-gen-glow', 'aria-hidden': 'true' }),
          h('div', { className: 'profile-showcase-gen-body' }, [
            ...(isAuto
              ? [
                  h('span', {
                    className: 'profile-showcase-auto-tag',
                    text: t('profile.autoProjectBadge'),
                  }),
                ]
              : []),
            h('div', { className: 'profile-showcase-gen-title', text: item.title || '' }),
            ...(item.subtitle
              ? [h('div', { className: 'profile-showcase-gen-sub', text: item.subtitle })]
              : []),
            ...(tokBadgeText
              ? [h('div', { className: 'profile-showcase-token-pill', text: tokBadgeText })]
              : []),
          ]),
        ]);
      }

      const editChipBtn = h(
        'button',
        {
          type: 'button',
          className: 'profile-showcase-edit-chip',
          title: t('profile.showcaseEditItem'),
          'aria-label': t('profile.showcaseEditItem'),
          onClick: (e) => {
            e.stopPropagation();
            if (isAuto) {
              openEditor('__new__', {
                title: item.title,
                subtitle: item.subtitle || '',
                workspaceKey: item.workspaceKey || '',
                accent: item.accent || 'sunset',
              });
            } else {
              openEditor(item.id);
            }
          },
        },
        [createSvgIcon('edit', { size: 12 })]
      );

      return h(
        'div',
        {
          className: isAuto ? 'profile-showcase-card is-auto' : 'profile-showcase-card',
          role: 'button',
          tabIndex: 0,
          onClick: () => {
            if (item.linkUrl) {
              try {
                window.open(item.linkUrl, '_blank', 'noopener,noreferrer');
                return;
              } catch {
                // fallback to editor
              }
            }
            if (isAuto) {
              openEditor('__new__', {
                title: item.title,
                subtitle: item.subtitle || '',
                workspaceKey: item.workspaceKey || '',
                accent: item.accent || 'sunset',
              });
            } else {
              openEditor(item.id);
            }
          },
          onKeydown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.currentTarget?.click?.();
            }
          },
        },
        [artInner, editChipBtn]
      );
    }

    function renderShowcase(data, locale) {
      const customList = Array.isArray(data?.profile?.showcase) ? data.profile.showcase : [];
      const workspaces = Array.isArray(data?.availableWorkspaces) ? data.availableWorkspaces : [];
      const nodes = [];

      if (customList.length > 0) {
        for (const item of customList) {
          nodes.push(buildShowcaseCardEl(item, { isAuto: false, locale }));
        }
      } else if (workspaces.length > 0) {
        const autoAccents = ['sunset', 'ocean'];
        const topAuto = workspaces.slice(0, 2);
        topAuto.forEach((ws, idx) => {
          nodes.push(
            buildShowcaseCardEl(
              {
                id: `auto_${idx}`,
                title: ws.label,
                subtitle: ws.workspacePath,
                workspaceKey: ws.workspaceKey,
                workspaceTokens: ws.totalTokens,
                accent: autoAccents[idx % autoAccents.length],
                imageDataUrl: '',
                linkUrl: '',
              },
              { isAuto: true, locale }
            )
          );
        });
      } else {
        nodes.push(
          h(
            'button',
            {
              type: 'button',
              className: 'profile-showcase-empty-card',
              onClick: () => openEditor('__new__'),
            },
            [
              createSvgIcon('image', { size: 22 }),
              h('span', { className: 'profile-showcase-empty-title', text: t('profile.addShowcase') }),
              h('span', { className: 'profile-showcase-empty-sub', text: t('profile.showcaseEmptyHint') }),
            ]
          )
        );
      }

      replaceElementChildren(showcaseGridEl, nodes);
    }

    // -----------------------------------------------------------------------
    // 5. 个人资料 & Showcase 编辑器弹窗
    // -----------------------------------------------------------------------
    let draftDisplayName = '';
    let draftHandle = '';
    let draftAvatarDataUrl = '';
    let draftShowcase = [];
    let cardDraft = {
      id: '',
      title: '',
      subtitle: '',
      imageDataUrl: '',
      linkUrl: '',
      workspaceKey: '',
      accent: 'sunset',
    };

    const modalTitleEl = h('h3', { className: 'profile-modal-title', text: t('profile.editModalTitle') });
    const modalCloseBtn = h(
      'button',
      {
        type: 'button',
        className: 'profile-modal-close',
        'aria-label': t('profile.cancelBtn'),
        onClick: () => closeEditor(),
      },
      [createSvgIcon('close', { size: 14 })]
    );

    const avatarPreviewImg = h('img', { className: 'profile-edit-avatar-img', alt: 'Preview', hidden: true });
    const avatarPreviewFallback = h('span', { className: 'profile-edit-avatar-fallback', text: 'A' });
    const avatarFileInput = h('input', {
      type: 'file',
      accept: 'image/png,image/jpeg,image/webp,image/gif',
      hidden: true,
      onChange: async (e) => {
        const file = e.target?.files?.[0];
        if (!file) return;
        try {
          draftAvatarDataUrl = await compressImageFileToDataUrl(file, {
            maxWidth: 256,
            maxHeight: 256,
            squareCrop: true,
            quality: 0.88,
          });
          syncEditorAvatarPreview();
        } catch {
          showUiToast({ message: t('profile.imageErrorToast'), tone: 'warn' });
        } finally {
          e.target.value = '';
        }
      },
    });
    const uploadAvatarBtnText = h('span', { text: t('profile.uploadAvatar') });
    const uploadAvatarBtn = h(
      'button',
      {
        type: 'button',
        className: 'profile-btn-secondary',
        onClick: () => avatarFileInput.click(),
      },
      [createSvgIcon('upload', { size: 12 }), uploadAvatarBtnText]
    );
    const clearAvatarBtn = h('button', {
      type: 'button',
      className: 'profile-btn-ghost',
      text: t('profile.clearAvatar'),
      onClick: () => {
        draftAvatarDataUrl = '';
        syncEditorAvatarPreview();
      },
    });

    const nameFieldLbl = h('label', { className: 'profile-field-label', text: t('profile.fieldName') });
    const nameInput = h('input', {
      type: 'text',
      className: 'profile-input',
      maxLength: 64,
      placeholder: t('profile.fieldNamePlaceholder'),
      onInput: (e) => {
        draftDisplayName = e.target.value;
        syncEditorAvatarPreview();
      },
    });

    const handleFieldLbl = h('label', { className: 'profile-field-label', text: t('profile.fieldHandle') });
    const handleInput = h('input', {
      type: 'text',
      className: 'profile-input',
      maxLength: 48,
      placeholder: t('profile.fieldHandlePlaceholder'),
      onInput: (e) => {
        draftHandle = e.target.value;
      },
    });

    // Showcase 编辑器区
    const showcaseManageTitleEl = h('div', {
      className: 'profile-editor-subhead',
      text: t('profile.showcaseManageTitle'),
    });
    const showcaseDraftListEl = h('div', { className: 'profile-draft-list' });

    const cardTitleLbl = h('label', { className: 'profile-field-label', text: t('profile.showcaseFieldTitle') });
    const cardTitleInput = h('input', {
      type: 'text',
      className: 'profile-input',
      maxLength: 80,
      placeholder: t('profile.showcaseFieldTitlePlaceholder'),
      onInput: (e) => {
        cardDraft.title = e.target.value;
      },
    });

    const cardSubLbl = h('label', { className: 'profile-field-label', text: t('profile.showcaseFieldSubtitle') });
    const cardSubInput = h('input', {
      type: 'text',
      className: 'profile-input',
      maxLength: 160,
      placeholder: t('profile.showcaseFieldSubtitlePlaceholder'),
      onInput: (e) => {
        cardDraft.subtitle = e.target.value;
      },
    });

    const cardLinkLbl = h('label', { className: 'profile-field-label', text: t('profile.showcaseFieldLink') });
    const cardLinkInput = h('input', {
      type: 'url',
      className: 'profile-input',
      maxLength: 512,
      placeholder: t('profile.showcaseFieldLinkPlaceholder'),
      onInput: (e) => {
        cardDraft.linkUrl = e.target.value;
      },
    });

    const cardWsLbl = h('label', {
      className: 'profile-field-label',
      text: t('profile.showcaseFieldWorkspace'),
    });
    const cardWsSelect = h('select', {
      className: 'profile-select',
      onChange: (e) => {
        cardDraft.workspaceKey = e.target.value;
        if (!cardDraft.title.trim() && e.target.value) {
          const ws = (profileStore.getState().data?.availableWorkspaces || []).find(
            (w) => w.workspaceKey === e.target.value
          );
          if (ws?.label) {
            cardDraft.title = ws.label;
            cardTitleInput.value = ws.label;
          }
        }
      },
    });

    const cardAccentLbl = h('label', {
      className: 'profile-field-label',
      text: t('profile.showcaseFieldAccent'),
    });
    const cardAccentSelect = h(
      'select',
      {
        className: 'profile-select',
        onChange: (e) => {
          cardDraft.accent = e.target.value;
          syncCardCoverPreview();
        },
      },
      SHOWCASE_ACCENT_OPTIONS.map((opt) =>
        h('option', { value: opt.value, text: opt.label })
      )
    );

    const coverPreviewEl = h('div', { className: 'profile-cover-mini-preview accent-sunset' });
    const coverFileInput = h('input', {
      type: 'file',
      accept: 'image/png,image/jpeg,image/webp,image/gif',
      hidden: true,
      onChange: async (e) => {
        const file = e.target?.files?.[0];
        if (!file) return;
        try {
          cardDraft.imageDataUrl = await compressImageFileToDataUrl(file, {
            maxWidth: 960,
            maxHeight: 600,
            squareCrop: false,
            quality: 0.85,
          });
          syncCardCoverPreview();
        } catch {
          showUiToast({ message: t('profile.imageErrorToast'), tone: 'warn' });
        } finally {
          e.target.value = '';
        }
      },
    });
    const uploadCoverBtnText = h('span', { text: t('profile.uploadCover') });
    const uploadCoverBtn = h(
      'button',
      {
        type: 'button',
        className: 'profile-btn-secondary',
        onClick: () => coverFileInput.click(),
      },
      [createSvgIcon('image', { size: 12 }), uploadCoverBtnText]
    );
    const clearCoverBtn = h('button', {
      type: 'button',
      className: 'profile-btn-ghost',
      text: t('profile.clearCover'),
      onClick: () => {
        cardDraft.imageDataUrl = '';
        syncCardCoverPreview();
      },
    });

    const commitCardBtn = h('button', {
      type: 'button',
      className: 'profile-btn-secondary',
      text: t('profile.showcaseAddBtn'),
      onClick: () => commitCardDraft(),
    });
    const cancelCardEditBtn = h('button', {
      type: 'button',
      className: 'profile-btn-ghost',
      hidden: true,
      text: t('profile.showcaseCancelEdit'),
      onClick: () => resetCardDraft(),
    });

    const saveModalBtn = h('button', {
      type: 'button',
      className: 'profile-btn-primary',
      text: t('profile.saveBtn'),
      onClick: async () => {
        // 若用户填好了卡片标题但忘了先点“添加到作品集”，保存时顺手自动纳入
        if (cardDraft.title.trim() || cardDraft.imageDataUrl) {
          commitCardDraft();
        }
        patchAttr(saveModalBtn, 'disabled', true);
        const res = await saveProfile({
          displayName: draftDisplayName.trim(),
          handle: draftHandle.trim().replace(/^@+/, ''),
          avatarDataUrl: draftAvatarDataUrl,
          showcase: draftShowcase,
        });
        patchAttr(saveModalBtn, 'disabled', false);
        if (res.ok) {
          closeEditor();
          showUiToast({ message: t('profile.savedToast'), tone: 'ok' });
        } else {
          showUiToast({
            message: t('profile.saveFailedToast', { error: res.error || 'Error' }),
            tone: 'warn',
          });
        }
      },
    });

    const cancelModalBtn = h('button', {
      type: 'button',
      className: 'profile-btn-ghost',
      text: t('profile.cancelBtn'),
      onClick: () => closeEditor(),
    });

    const editorBackdropEl = h(
      'div',
      {
        className: 'profile-modal-backdrop',
        hidden: true,
        onClick: (e) => {
          if (e.target === editorBackdropEl) closeEditor();
        },
      },
      [
        h('div', { className: 'profile-modal-dialog', role: 'dialog', 'aria-modal': 'true' }, [
          h('div', { className: 'profile-modal-header' }, [modalTitleEl, modalCloseBtn]),
          h('div', { className: 'profile-modal-body' }, [
            h('div', { className: 'profile-edit-avatar-row' }, [
              h('div', { className: 'profile-edit-avatar-box' }, [
                avatarPreviewImg,
                avatarPreviewFallback,
              ]),
              h('div', { className: 'profile-edit-avatar-actions' }, [
                uploadAvatarBtn,
                clearAvatarBtn,
                avatarFileInput,
              ]),
            ]),
            h('div', { className: 'profile-field-grid-2' }, [
              h('div', { className: 'profile-field' }, [nameFieldLbl, nameInput]),
              h('div', { className: 'profile-field' }, [handleFieldLbl, handleInput]),
            ]),
            h('div', { className: 'profile-editor-divider' }),
            showcaseManageTitleEl,
            showcaseDraftListEl,
            h('div', { className: 'profile-card-form' }, [
              h('div', { className: 'profile-field-grid-2' }, [
                h('div', { className: 'profile-field' }, [cardTitleLbl, cardTitleInput]),
                h('div', { className: 'profile-field' }, [cardSubLbl, cardSubInput]),
              ]),
              h('div', { className: 'profile-field-grid-2' }, [
                h('div', { className: 'profile-field' }, [cardWsLbl, cardWsSelect]),
                h('div', { className: 'profile-field' }, [cardAccentLbl, cardAccentSelect]),
              ]),
              h('div', { className: 'profile-field' }, [cardLinkLbl, cardLinkInput]),
              h('div', { className: 'profile-cover-row' }, [
                coverPreviewEl,
                h('div', { className: 'profile-cover-btns' }, [
                  uploadCoverBtn,
                  clearCoverBtn,
                  coverFileInput,
                ]),
              ]),
              h('div', { className: 'profile-card-form-actions' }, [
                commitCardBtn,
                cancelCardEditBtn,
              ]),
            ]),
          ]),
          h('div', { className: 'profile-modal-footer' }, [cancelModalBtn, saveModalBtn]),
        ]),
      ]
    );

    function syncEditorAvatarPreview() {
      const hasImg = Boolean(draftAvatarDataUrl);
      patchAttr(avatarPreviewImg, 'hidden', !hasImg);
      patchAttr(avatarPreviewFallback, 'hidden', hasImg);
      if (hasImg) {
        avatarPreviewImg.src = draftAvatarDataUrl;
      } else {
        const fallbackName =
          draftDisplayName || profileStore.getState().data?.defaults?.displayName || 'A';
        patchText(avatarPreviewFallback, resolveInitialChar(fallbackName));
      }
    }

    function syncCardCoverPreview() {
      coverPreviewEl.className = `profile-cover-mini-preview accent-${cardDraft.accent || 'sunset'}`;
      if (cardDraft.imageDataUrl) {
        replaceElementChildren(coverPreviewEl, [
          h('img', {
            src: cardDraft.imageDataUrl,
            alt: 'Cover',
            className: 'profile-cover-mini-img',
          }),
        ]);
      } else {
        replaceElementChildren(coverPreviewEl, []);
      }
    }

    function populateWorkspaceSelect() {
      const workspaces = profileStore.getState().data?.availableWorkspaces || [];
      const locale = getEffectiveLocale();
      const opts = [
        h('option', { value: '', text: t('profile.showcaseNoWorkspace') }),
        ...workspaces.map((w) =>
          h('option', {
            value: w.workspaceKey,
            text: `${w.label} (${formatProfileTokens(w.totalTokens, locale)})`,
          })
        ),
      ];
      replaceElementChildren(cardWsSelect, opts);
      cardWsSelect.value = cardDraft.workspaceKey || '';
    }

    function syncCardDraftInputs() {
      cardTitleInput.value = cardDraft.title || '';
      cardSubInput.value = cardDraft.subtitle || '';
      cardLinkInput.value = cardDraft.linkUrl || '';
      cardWsSelect.value = cardDraft.workspaceKey || '';
      cardAccentSelect.value = cardDraft.accent || 'sunset';
      const isEditingExisting = Boolean(cardDraft.id);
      patchText(
        commitCardBtn,
        isEditingExisting ? t('profile.showcaseUpdateBtn') : t('profile.showcaseAddBtn')
      );
      patchAttr(cancelCardEditBtn, 'hidden', !isEditingExisting);
      syncCardCoverPreview();
    }

    function resetCardDraft(prefill = null) {
      cardDraft = {
        id: '',
        title: String(prefill?.title || ''),
        subtitle: String(prefill?.subtitle || ''),
        imageDataUrl: String(prefill?.imageDataUrl || ''),
        linkUrl: String(prefill?.linkUrl || ''),
        workspaceKey: String(prefill?.workspaceKey || ''),
        accent: String(prefill?.accent || 'sunset'),
      };
      syncCardDraftInputs();
    }

    function commitCardDraft() {
      const title = String(cardDraft.title || '').trim();
      if (!title && !cardDraft.imageDataUrl && !cardDraft.workspaceKey) return;
      const item = {
        id: cardDraft.id || `sc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        title: title || 'Untitled Project',
        subtitle: String(cardDraft.subtitle || '').trim(),
        imageDataUrl: cardDraft.imageDataUrl || '',
        linkUrl: String(cardDraft.linkUrl || '').trim(),
        workspaceKey: cardDraft.workspaceKey || '',
        accent: cardDraft.accent || 'sunset',
      };
      const existingIdx = draftShowcase.findIndex((x) => x.id === item.id);
      if (existingIdx >= 0) {
        draftShowcase[existingIdx] = item;
      } else {
        draftShowcase.push(item);
      }
      renderDraftShowcaseList();
      resetCardDraft();
    }

    function renderDraftShowcaseList() {
      if (draftShowcase.length === 0) {
        replaceElementChildren(showcaseDraftListEl, []);
        patchAttr(showcaseDraftListEl, 'hidden', true);
        return;
      }
      patchAttr(showcaseDraftListEl, 'hidden', false);
      const rows = draftShowcase.map((item, idx) => {
        const thumb = item.imageDataUrl
          ? h('img', { src: item.imageDataUrl, className: 'profile-draft-thumb', alt: '' })
          : h('span', { className: `profile-draft-thumb is-grad accent-${item.accent || 'sunset'}` });
        return h('div', { className: 'profile-draft-row' }, [
          thumb,
          h('div', { className: 'profile-draft-meta' }, [
            h('div', { className: 'profile-draft-title', text: item.title }),
            ...(item.subtitle
              ? [h('div', { className: 'profile-draft-sub', text: item.subtitle })]
              : []),
          ]),
          h('div', { className: 'profile-draft-actions' }, [
            h('button', {
              type: 'button',
              className: 'profile-btn-ghost is-xs',
              text: t('profile.showcaseEditItem'),
              onClick: () => {
                cardDraft = { ...item };
                syncCardDraftInputs();
              },
            }),
            h('button', {
              type: 'button',
              className: 'profile-btn-ghost is-xs is-danger',
              text: t('profile.showcaseRemoveItem'),
              onClick: () => {
                draftShowcase.splice(idx, 1);
                if (cardDraft.id === item.id) resetCardDraft();
                renderDraftShowcaseList();
              },
            }),
          ]),
        ]);
      });
      replaceElementChildren(showcaseDraftListEl, rows);
    }

    function openEditor(targetCardId = '', prefill = null) {
      const data = profileStore.getState().data;
      const prof = data?.profile || {};
      draftDisplayName = prof.displayName || '';
      draftHandle = prof.handle || '';
      draftAvatarDataUrl = prof.avatarDataUrl || '';
      draftShowcase = Array.isArray(prof.showcase)
        ? prof.showcase.map((x) => ({
            id: x.id,
            title: x.title || '',
            subtitle: x.subtitle || '',
            imageDataUrl: x.imageDataUrl || '',
            linkUrl: x.linkUrl || '',
            workspaceKey: x.workspaceKey || '',
            accent: x.accent || 'sunset',
          }))
        : [];

      nameInput.value = draftDisplayName;
      nameInput.placeholder = data?.defaults?.displayName || t('profile.fieldNamePlaceholder');
      handleInput.value = draftHandle;
      handleInput.placeholder = data?.defaults?.handle || t('profile.fieldHandlePlaceholder');
      syncEditorAvatarPreview();
      populateWorkspaceSelect();
      renderDraftShowcaseList();

      if (targetCardId && targetCardId !== '__new__') {
        const hit = draftShowcase.find((x) => x.id === targetCardId);
        if (hit) {
          cardDraft = { ...hit };
          syncCardDraftInputs();
        } else {
          resetCardDraft(prefill);
        }
      } else {
        resetCardDraft(prefill);
      }

      profileStore.setState({ editorOpen: true });
      patchAttr(editorBackdropEl, 'hidden', false);
    }

    function closeEditor() {
      profileStore.setState({ editorOpen: false });
      patchAttr(editorBackdropEl, 'hidden', true);
    }

    // -----------------------------------------------------------------------
    // 主渲染同步函数
    // -----------------------------------------------------------------------
    function renderAll() {
      const st = profileStore.getState();
      const locale = getEffectiveLocale();
      const data = st.data;
      const isFull = Boolean(st.fullscreen);
      const isStandalone = isStandaloneWebRuntime();

      patchClasses(paneEl, { 'is-fullscreen': isFull });

      // 顶部切换按钮文案（支持独立 Web、侧边栏与悬浮弹窗全场景一键进出纯净全屏模式）
      patchSvgIcon(modeSwitchIcon, isFull ? 'minimize' : 'maximize');
      patchText(
        modeSwitchText,
        isFull ? t('profile.exitFullscreenBtn') : t('profile.fullscreenBtn')
      );
      patchAttr(openWebBtn, 'hidden', isStandalone);
      patchText(openWebText, t('profile.openWebBtn'));
      patchText(editProfileBtnText, t('profile.editBtn'));
      patchAttr(refreshBtn, 'aria-label', t('profile.refreshBtn'));
      patchAttr(refreshBtn, 'title', t('profile.refreshBtn'));
      patchClasses(refreshBtn, { 'is-spinning': Boolean(st.loading) });
      patchText(showcaseHeadingEl, t('profile.showcaseTitle'));
      patchText(addShowcaseInlineText, t('profile.addShowcase'));
      patchText(activityHeadingEl, t('profile.activityTitle'));
      patchText(loadingNoticeEl, t('profile.loading'));
      patchAttr(loadingNoticeEl, 'hidden', !(st.loading && !data));

      for (const sc of allStatCells) {
        patchText(sc.labelEl, t(sc.labelKey));
      }

      // 弹窗标签刷新
      patchText(modalTitleEl, t('profile.editModalTitle'));
      patchText(uploadAvatarBtnText, t('profile.uploadAvatar'));
      patchText(clearAvatarBtn, t('profile.clearAvatar'));
      patchText(nameFieldLbl, t('profile.fieldName'));
      patchText(handleFieldLbl, t('profile.fieldHandle'));
      patchText(showcaseManageTitleEl, t('profile.showcaseManageTitle'));
      patchText(cardTitleLbl, t('profile.showcaseFieldTitle'));
      patchText(cardSubLbl, t('profile.showcaseFieldSubtitle'));
      patchText(cardLinkLbl, t('profile.showcaseFieldLink'));
      patchText(cardWsLbl, t('profile.showcaseFieldWorkspace'));
      patchText(cardAccentLbl, t('profile.showcaseFieldAccent'));
      patchText(uploadCoverBtnText, t('profile.uploadCover'));
      patchText(clearCoverBtn, t('profile.clearCover'));
      patchText(saveModalBtn, t('profile.saveBtn'));
      patchText(cancelModalBtn, t('profile.cancelBtn'));

      // Activity Tab 激活态
      for (const tab of ACTIVITY_TABS) {
        const entry = activityTabButtons[tab.key];
        const isActive = st.activityMode === tab.key;
        patchText(entry.btn, t(tab.labelKey));
        patchClasses(entry.btn, { 'is-active': isActive });
        patchAttr(entry.btn, 'aria-selected', isActive ? 'true' : 'false');
      }

      if (!data) {
        return;
      }

      const prof = data.profile || {};
      const stats = data.stats || {};
      const effectiveName = prof.effectiveDisplayName || data.defaults?.displayName || 'Antigravity';
      const effectiveHandle = prof.effectiveHandle || data.defaults?.handle || 'antigravity';

      // Avatar
      const hasAvatar = Boolean(prof.avatarDataUrl);
      patchAttr(avatarImgEl, 'hidden', !hasAvatar);
      patchAttr(avatarFallbackEl, 'hidden', hasAvatar);
      if (hasAvatar) {
        if (avatarImgEl.getAttribute('src') !== prof.avatarDataUrl) {
          avatarImgEl.setAttribute('src', prof.avatarDataUrl);
        }
      } else {
        patchText(avatarFallbackEl, resolveInitialChar(effectiveName));
      }
      patchText(displayNameEl, effectiveName);
      patchText(handleEl, `@${effectiveHandle}`);

      // 5 项核心生涯指标
      patchText(statLifetime.valueEl, formatProfileTokens(stats.lifetimeTokens, locale));
      patchAttr(
        statLifetime.cellEl,
        'title',
        t('profile.tooltipLifetimeMeta', {
          exact: formatExactNumber(stats.lifetimeTokens),
          calls: formatExactNumber(stats.totalCalls),
          cache: stats.cacheHitPct ?? 0,
        })
      );

      const peakTok = stats.peakDay?.tokens || 0;
      patchText(statPeak.valueEl, formatProfileTokens(peakTok, locale));
      if (peakTok > 0 && stats.peakDay?.month) {
        patchAttr(
          statPeak.cellEl,
          'title',
          t('profile.tooltipPeakMeta', {
            date: formatProfileDayLabel(stats.peakDay.month, stats.peakDay.day, locale),
            exact: formatExactNumber(peakTok),
          })
        );
      } else {
        patchAttr(statPeak.cellEl, 'title', '');
      }

      patchText(statLongestTask.valueEl, formatProfileDuration(stats.longestTask?.durationMs || 0));
      if (stats.longestTask?.title) {
        patchAttr(
          statLongestTask.cellEl,
          'title',
          t('profile.tooltipLongestTaskMeta', {
            title: stats.longestTask.title,
            steps: stats.longestTask.steps || 0,
          })
        );
      } else {
        patchAttr(statLongestTask.cellEl, 'title', '');
      }

      patchText(
        statLongestStreak.valueEl,
        t('profile.daysValue', { n: Number(stats.longestStreakDays || 0) })
      );
      patchText(
        statCurrentStreak.valueEl,
        t('profile.daysValue', { n: Number(stats.currentStreakDays || 0) })
      );

      // Showcase
      renderShowcase(data, locale);

      // Token activity 图表
      const heatmap = data.heatmap || null;
      if (st.activityMode === 'weekly') {
        renderWeeklyChart(heatmap, locale);
      } else if (st.activityMode === 'cumulative') {
        renderCumulativeChart(heatmap, locale);
      } else {
        renderDailyHeatmap(heatmap, locale);
      }

      viewScrollbar.refresh();
    }

    const paneEl = h(
      'section',
      {
        className: 'view-pane profile-view',
        hidden: uiStore.getState().activeView !== 'profile',
      },
      [viewScrollbar.el, editorBackdropEl]
    );

    const onGlobalKeydown = (e) => {
      if (e?.key === 'Escape' && profileStore.getState().editorOpen) {
        e.preventDefault();
        closeEditor();
      }
    };
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('keydown', onGlobalKeydown);
    }

    const unsubProfile = profileStore.subscribe(
      (st) => ({
        data: st.data,
        loading: st.loading,
        activityMode: st.activityMode,
        fullscreen: st.fullscreen,
      }),
      () => renderAll()
    );

    const unsubUiView = uiStore.subscribe(
      (st) => st.activeView,
      (activeView) => {
        if (activeView === 'profile') {
          if (!hasInitialFetched) {
            hasInitialFetched = true;
            void fetchProfile({ force: false });
          } else {
            void fetchProfile({ force: false });
          }
          viewScrollbar.refresh();
        }
      }
    );

    // 若后台遥测刚完成一次增量更新且当前停留在 Profile 视图，静默刷新统计
    let lastSyncedUsageRev = 0;
    const unsubTelRev = telemetryStore.subscribe(
      (st) => st.telemetry?.usageRevision || 0,
      (rev) => {
        if (rev > 0 && rev !== lastSyncedUsageRev) {
          lastSyncedUsageRev = rev;
          if (uiStore.getState().activeView === 'profile') {
            void fetchProfile({ force: false });
          }
        }
      }
    );

    const unsubI18n = i18nStore.subscribe(
      (st) => st.locale,
      () => renderAll()
    );

    if (uiStore.getState().activeView === 'profile' && !hasInitialFetched) {
      hasInitialFetched = true;
      void fetchProfile({ force: false });
    }
    renderAll();

    onCleanup(() => {
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('keydown', onGlobalKeydown);
      }
      unsubProfile();
      unsubUiView();
      unsubTelRev();
      unsubI18n();
      viewScrollbar.destroy();
    });

    return {
      el: paneEl,
      refs: {
        viewScrollbar,
        openEditor,
        closeEditor,
        statsPillEl,
        showcaseGridEl,
        activitySectionEl,
      },
    };
  },
});
