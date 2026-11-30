import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildProfilePayload,
  computeProfileAnalytics,
  loadProfileConfig,
  sanitizeProfileConfig,
  saveProfileConfig,
} from '../backend/profile-stats.mjs';
import { createStandaloneWebServer } from '../backend/standalone-server.mjs';
import {
  formatProfileDayLabel,
  formatProfileDuration,
  formatProfileMonthAxis,
  formatProfileTokens,
} from '../src/core/profileFormatters.js';

function makeLocalMs(year, month, day, hour = 12, minute = 0) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

test('computeProfileAnalytics computes lifetime, peak day, longest task, streaks, and 53-week series accurately', () => {
  const nowMs = makeLocalMs(2026, 11, 30, 15, 0); // Monday Nov 30, 2026

  const entries = [
    // Historical 4-day streak in June 2026 (Jun 10-13)
    {
      cascadeId: 'conv-june',
      title: 'June Sprint',
      workspaceUri: 'file:///E:/projects/vice-city',
      steps: [
        { createdAtMs: makeLocalMs(2026, 6, 10, 10, 0), inputTokens: 1_000_000, cacheReadTokens: 2_000_000, outputTokens: 500_000, totalDurationSec: 30 },
        { createdAtMs: makeLocalMs(2026, 6, 11, 10, 0), inputTokens: 2_000_000, cacheReadTokens: 3_000_000, outputTokens: 500_000, totalDurationSec: 40 },
        { createdAtMs: makeLocalMs(2026, 6, 12, 10, 0), inputTokens: 1_500_000, cacheReadTokens: 1_500_000, outputTokens: 200_000, totalDurationSec: 20 },
        { createdAtMs: makeLocalMs(2026, 6, 13, 10, 0), inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 100_000, totalDurationSec: 15 },
      ],
    },
    // Long continuous overnight task (26h = 1d 2h) spanning Nov 24-25 + separate later step (>6h gap)
    {
      cascadeId: 'conv-marathon',
      title: 'Overnight Refactor',
      workspaceUri: 'file:///E:/projects/vice-city',
      steps: [
        { createdAtMs: makeLocalMs(2026, 11, 24, 10, 0), inputTokens: 200_000_000, cacheReadTokens: 1_000_000_000, outputTokens: 40_000_000, totalDurationSec: 60 },
        { createdAtMs: makeLocalMs(2026, 11, 24, 15, 0), inputTokens: 10_000_000, cacheReadTokens: 20_000_000, outputTokens: 2_000_000, totalDurationSec: 45 },
        { createdAtMs: makeLocalMs(2026, 11, 24, 20, 0), inputTokens: 5_000_000, cacheReadTokens: 10_000_000, outputTokens: 1_000_000, totalDurationSec: 30 },
        { createdAtMs: makeLocalMs(2026, 11, 25, 1, 0), inputTokens: 5_000_000, cacheReadTokens: 10_000_000, outputTokens: 1_000_000, totalDurationSec: 30 },
        { createdAtMs: makeLocalMs(2026, 11, 25, 6, 0), inputTokens: 5_000_000, cacheReadTokens: 10_000_000, outputTokens: 1_000_000, totalDurationSec: 30 },
        { createdAtMs: makeLocalMs(2026, 11, 25, 12, 0), inputTokens: 5_000_000, cacheReadTokens: 10_000_000, outputTokens: 1_000_000, totalDurationSec: 0 },
        // Gap > 6h (Nov 29) -> starts a new cluster, should NOT inflate longestTask to 5 days
        { createdAtMs: makeLocalMs(2026, 11, 29, 14, 0), inputTokens: 2_000_000, cacheReadTokens: 4_000_000, outputTokens: 500_000, totalDurationSec: 20 },
      ],
    },
    // Current 2-day streak: Nov 29 (above) + Nov 30 (today)
    {
      cascadeId: 'conv-today',
      title: 'Today Polish',
      workspaceUri: 'file:///E:/projects/other-app',
      steps: [
        { createdAtMs: makeLocalMs(2026, 11, 30, 11, 0), inputTokens: 500_000, cacheReadTokens: 1_500_000, outputTokens: 200_000, totalDurationSec: 25 },
      ],
    },
  ];

  const stats = computeProfileAnalytics(entries, { nowMs });

  const expectedLifetime =
    3_500_000 + 5_500_000 + 3_200_000 + 2_100_000 +
    1_240_000_000 + 32_000_000 + 16_000_000 + 16_000_000 + 16_000_000 + 16_000_000 +
    6_500_000 + 2_200_000;
  assert.equal(stats.lifetimeTokens, expectedLifetime);
  assert.equal(stats.peakDay.dateKey, '2026-11-24');
  assert.equal(stats.peakDay.tokens, 1_240_000_000 + 32_000_000 + 16_000_000);
  assert.equal(stats.longestTask.durationMs, 26 * 3600 * 1000);
  assert.equal(stats.longestTask.title, 'Overnight Refactor');
  assert.equal(stats.longestStreakDays, 4);
  assert.equal(stats.currentStreakDays, 2);
  assert.equal(stats.activeDays, 8);

  // 53-week heatmap invariants
  assert.equal(stats.heatmap.weeks, 53);
  assert.equal(stats.heatmap.daily.length, 53 * 7);
  assert.equal(stats.heatmap.weekly.length, 53);
  // Last column (week 52) on Monday Nov 30 should have 2 non-future cells (Sun + Mon) and 5 future cells
  const lastWeekCells = stats.heatmap.daily.filter((c) => c.weekIndex === 52);
  assert.equal(lastWeekCells.filter((c) => !c.isFuture).length, 2);
  assert.equal(lastWeekCells.filter((c) => c.isFuture).length, 5);
  // Month labels on Nov 30, 2026 should cleanly span Dec 2025 -> Nov 2026 with zero future Dec 2026 label
  assert.deepEqual(
    stats.heatmap.monthLabels.map((m) => m.month),
    [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
  );
  // Cumulative endpoint matches lifetime tokens exactly
  const lastCum = stats.heatmap.cumulative[stats.heatmap.cumulative.length - 1];
  assert.equal(lastCum.cumulativeTokens, stats.lifetimeTokens);
  // Workspaces ranked by tokens descending
  assert.equal(stats.availableWorkspaces.length, 2);
  assert.equal(stats.availableWorkspaces[0].label, 'vice-city');
});

test('sanitizeProfileConfig rejects unsafe URLs/SVG data URIs and persists cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ag-profile-test-'));
  const filePath = join(dir, 'profile_showcase.json');
  try {
    const cleaned = sanitizeProfileConfig({
      displayName: '  cheng  ',
      handle: '@@vintageghost116',
      avatarDataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      showcase: [
        {
          id: 'sc_1',
          title: 'WELCOME TO VICE CITY.',
          imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
          linkUrl: 'javascript:alert(1)',
          workspaceKey: 'e:/projects/vice-city',
          accent: 'sunset',
        },
        {
          id: 'sc_2',
          title: 'Valid Link',
          linkUrl: 'https://github.com/example/repo',
          accent: 'invalid-accent',
        },
      ],
    });
    assert.equal(cleaned.displayName, 'cheng');
    assert.equal(cleaned.handle, 'vintageghost116');
    assert.equal(cleaned.avatarDataUrl, '', 'must strip SVG data URLs');
    assert.equal(cleaned.showcase.length, 2);
    assert.equal(cleaned.showcase[0].linkUrl, '', 'must strip javascript: links');
    assert.equal(cleaned.showcase[0].imageDataUrl, 'data:image/png;base64,iVBORw0KGgo=');
    assert.equal(cleaned.showcase[1].linkUrl, 'https://github.com/example/repo');
    assert.equal(cleaned.showcase[1].accent, 'sunset');

    const saved = saveProfileConfig(cleaned, filePath);
    assert.equal(saved.ok, true);
    const reloaded = loadProfileConfig(filePath);
    assert.equal(reloaded.displayName, 'cheng');
    assert.equal(reloaded.handle, 'vintageghost116');
    assert.equal(reloaded.showcase.length, 2);

    const payload = buildProfilePayload({
      profileFilePath: filePath,
      entriesOverride: [
        {
          cascadeId: 'c1',
          workspaceUri: 'file:///E:/projects/vice-city',
          steps: [
            { createdAtMs: makeLocalMs(2026, 11, 30, 9, 0), inputTokens: 500_000, cacheReadTokens: 0, outputTokens: 100_000 },
          ],
        },
      ],
      nowMs: makeLocalMs(2026, 11, 30, 12, 0),
    });
    assert.equal(payload.profile.effectiveDisplayName, 'cheng');
    assert.equal(payload.profile.showcase[0].workspaceTokens, 600_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('profileFormatters formats Chinese 亿/万, Western B/M/K, durations, and dates', () => {
  assert.equal(formatProfileTokens(13_520_000_000, 'zh-CN'), '135.2亿');
  assert.equal(formatProfileTokens(1_240_000_000, 'zh-CN'), '12.4亿');
  assert.equal(formatProfileTokens(452_000, 'zh-CN'), '45.2万');
  assert.equal(formatProfileTokens(13_520_000_000, 'en-US'), '13.5B');
  assert.equal(formatProfileTokens(12_400_000, 'en-US'), '12.4M');
  assert.equal(formatProfileDuration(26 * 3600 * 1000), '1d 2h');
  assert.equal(formatProfileDuration(95 * 60 * 1000), '1h 35m');
  assert.equal(formatProfileDuration(30_000), '<1m');
  assert.equal(formatProfileDayLabel(11, 24, 'zh-CN'), '11月24日');
  assert.equal(formatProfileDayLabel(11, 24, 'en-US'), 'Nov 24');
  assert.equal(formatProfileMonthAxis(12, 'zh-CN'), '12月');
});

test('standalone server serves /profile HTML and dispatches GET/POST /api/profile', async (t) => {
  let receivedCalls = [];
  const controller = createStandaloneWebServer({
    host: '127.0.0.1',
    port: 0,
    readAssetFn: async (name) => {
      if (name === 'index.html') return '<!DOCTYPE html><html lang="zh-CN"><head><title>用量监控</title></head><body><div id="app-root"></div></body></html>';
      return '';
    },
    handleApiRequest: async (pathname, method, data) => {
      receivedCalls.push({ pathname, method, data });
      return {
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({ ok: true, echo: { pathname, method, data } }),
      };
    },
  });
  const status = await controller.start();
  t.after(() => controller.stop());

  const pageRes = await fetch(`${status.url}/profile`);
  assert.equal(pageRes.status, 200);
  const pageHtml = await pageRes.text();
  assert.match(pageHtml, /app-root/);

  const getRes = await fetch(`${status.url}/api/profile?force=1`);
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.equal(getJson.ok, true);
  assert.equal(getJson.echo.pathname, '/api/profile');
  assert.equal(getJson.echo.data.force, '1');

  const postRes = await fetch(`${status.url}/api/profile`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName: 'cheng', handle: 'vintageghost116' }),
  });
  assert.equal(postRes.status, 200);
  const postJson = await postRes.json();
  assert.equal(postJson.echo.data.displayName, 'cheng');
  assert.equal(receivedCalls.length, 2);
});

test('ProfileView mounts hero, 5-metric pill, showcase, and 53-week heatmap into CustomScrollbar contentEl', async () => {
  const { createMockDom } = await import('./mock-dom.mjs');
  const mock = createMockDom();
  mock.document.createDocumentFragment = () => {
    const frag = mock.makeElement('#fragment');
    return frag;
  };
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = mock.document;
  globalThis.window = {
    location: { pathname: '/profile', search: '', href: 'http://127.0.0.1:8787/profile' },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  try {
    const { ProfileView } = await import('../src/views/ProfileView.js');
    const { profileStore } = await import('../src/store/profileStore.js');
    const { uiStore } = await import('../src/store/uiStore.js');

    uiStore.setState({ activeView: 'profile' });
    const samplePayload = buildProfilePayload({
      entriesOverride: [
        {
          cascadeId: 'conv-ui-1',
          title: 'UI Test',
          workspaceUri: 'file:///E:/projects/demo',
          steps: [
            {
              createdAtMs: makeLocalMs(2026, 11, 29, 10, 0),
              inputTokens: 100_000_000,
              cacheReadTokens: 500_000_000,
              outputTokens: 64_000_000,
              totalDurationSec: 45,
            },
          ],
        },
      ],
      nowMs: makeLocalMs(2026, 11, 30, 12, 0),
    });
    profileStore.setState({ data: samplePayload, loading: false, activityMode: 'daily' });

    const view = ProfileView();
    const statValues = view.el.querySelectorAll('.profile-stat-value').map((el) => el.textContent);
    assert.equal(statValues.length, 5, 'must render all 5 career stat values inside mounted DOM');
    assert.equal(statValues[0], '6.6亿');
    assert.equal(statValues[1], '6.6亿');
    assert.ok(view.el.querySelector('.profile-hm-grid'), 'must mount Daily heatmap grid');
    assert.equal(view.el.querySelectorAll('.profile-hm-dot').length, 53 * 7);
    const monthLabels = view.el.querySelectorAll('.profile-hm-month-lbl');
    assert.ok(monthLabels.length >= 11, 'must render ~12 month axis labels');
    assert.match(String(monthLabels[monthLabels.length - 1].style.left || ''), /%$/);

    profileStore.setState({ activityMode: 'weekly' });
    await Promise.resolve();
    assert.ok(view.el.querySelector('.profile-weekly-bars'), 'must switch to Weekly bars');

    profileStore.setState({ activityMode: 'cumulative' });
    await Promise.resolve();
    assert.ok(view.el.querySelector('.profile-cum-svg'), 'must switch to Cumulative SVG');

    view.destroy();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});
