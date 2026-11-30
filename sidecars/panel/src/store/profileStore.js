/**
 * @fileoverview Reactive store and API client for the Profile Showcase view.
 * Works identically across Sidecar Webview, CDP Window Overlay, and Standalone Web.
 */

import { createReactiveStore } from '../core/reactive.js';
import { callSidecarApi, isWindowOverlayMode } from '../core/httpClient.js';

export const profileStore = createReactiveStore({
  data: null,
  loading: false,
  saving: false,
  error: '',
  activityMode: 'daily', // 'daily' | 'weekly' | 'cumulative'
  fullscreen: false,
  editorOpen: false,
  editingShowcaseId: '',
});

let inFlightProfileFetch = null;

/**
 * 从 `/api/profile` 拉取个人主页生涯统计、热力图与作品集配置。
 *
 * @param {{ force?: boolean }} [options]
 */
export async function fetchProfile({ force = false } = {}) {
  if (!force && inFlightProfileFetch) {
    return inFlightProfileFetch;
  }
  profileStore.setState({ loading: true, error: '' });
  const qs = force ? '?force=1' : '';
  const req = callSidecarApi(`/api/profile${qs}`, {
    method: 'GET',
    cdpTimeoutMs: force ? 12000 : 8000,
  })
    .then((res) => {
      if (res && typeof res === 'object' && res.ok !== false) {
        profileStore.setState({
          data: res,
          loading: false,
          error: '',
        });
        return res;
      }
      throw new Error(res?.error || 'Failed to load profile');
    })
    .catch((err) => {
      profileStore.setState({
        loading: false,
        error: err?.message || 'Failed to load profile',
      });
      return null;
    })
    .finally(() => {
      if (inFlightProfileFetch === req) {
        inFlightProfileFetch = null;
      }
    });

  inFlightProfileFetch = req;
  return req;
}

/**
 * 持久化保存个人资料（昵称、@handle、头像、Showcase 作品集）。
 *
 * @param {Record<string, unknown>} patch
 */
export async function saveProfile(patch) {
  profileStore.setState({ saving: true, error: '' });
  try {
    const res = await callSidecarApi('/api/profile', {
      method: 'POST',
      body: patch,
      cdpTimeoutMs: 12000,
    });
    if (res && res.ok !== false) {
      profileStore.setState({
        data: res,
        saving: false,
        error: '',
      });
      return { ok: true, data: res };
    }
    throw new Error(res?.error || 'Failed to save profile');
  } catch (err) {
    const msg = err?.message || 'Failed to save profile';
    profileStore.setState({ saving: false, error: msg });
    return { ok: false, error: msg };
  }
}

/**
 * 在浏览器端通过 Canvas 压缩并裁剪用户上传的本地图片（头像或作品集封面），
 * 无需任何第三方依赖，确保保存的 Data URL 清晰且体积受控。
 *
 * @param {File} file
 * @param {{ maxWidth?: number, maxHeight?: number, squareCrop?: boolean, quality?: number }} [opts]
 * @returns {Promise<string>}
 */
export function compressImageFileToDataUrl(
  file,
  { maxWidth = 960, maxHeight = 600, squareCrop = false, quality = 0.86 } = {}
) {
  return new Promise((resolve, reject) => {
    if (!file || typeof FileReader === 'undefined') {
      reject(new Error('FileReader unavailable'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      if (!rawUrl.startsWith('data:image/')) {
        reject(new Error('Invalid image format'));
        return;
      }
      if (typeof Image === 'undefined' || typeof document === 'undefined') {
        resolve(rawUrl);
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error('Failed to decode image'));
      img.onload = () => {
        try {
          const nw = img.naturalWidth || img.width || 1;
          const nh = img.naturalHeight || img.height || 1;
          let sx = 0;
          let sy = 0;
          let sw = nw;
          let sh = nh;
          let dw = nw;
          let dh = nh;

          if (squareCrop) {
            const side = Math.min(nw, nh);
            sx = Math.floor((nw - side) / 2);
            sy = Math.floor((nh - side) / 2);
            sw = side;
            sh = side;
            const targetSide = Math.min(side, maxWidth, maxHeight);
            dw = targetSide;
            dh = targetSide;
          } else {
            const ratio = Math.min(1, maxWidth / nw, maxHeight / nh);
            dw = Math.max(1, Math.round(nw * ratio));
            dh = Math.max(1, Math.round(nh * ratio));
          }

          const canvas = document.createElement('canvas');
          canvas.width = dw;
          canvas.height = dh;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(rawUrl);
            return;
          }
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
          const mime = squareCrop ? 'image/png' : 'image/jpeg';
          let out = canvas.toDataURL(mime, quality);
          if (out.length > 500_000) {
            out = canvas.toDataURL('image/jpeg', 0.78);
          }
          resolve(out);
        } catch (err) {
          reject(err);
        }
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

export function setProfileFullscreen(nextVal, { syncUrl = true } = {}) {
  const active = Boolean(nextVal);
  profileStore.setState({ fullscreen: active });
  const inOverlay = isWindowOverlayMode();
  if (!inOverlay && typeof document !== 'undefined' && document.documentElement) {
    if (active) {
      document.documentElement.setAttribute('data-profile-fullscreen', 'true');
    } else {
      document.documentElement.removeAttribute('data-profile-fullscreen');
    }
  }
  if (
    syncUrl &&
    !inOverlay &&
    typeof window !== 'undefined' &&
    window.history &&
    typeof window.history.replaceState === 'function' &&
    !window.sidecar?.fetch
  ) {
    try {
      const curPath = String(window.location?.pathname || '/');
      if (active && curPath !== '/profile') {
        window.history.replaceState(null, '', '/profile');
      } else if (!active && (curPath === '/profile' || curPath === '/profile/')) {
        window.history.replaceState(null, '', '/');
      }
    } catch {
      // ignore history errors in sandboxed origins
    }
  }
}
