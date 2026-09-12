/**
 * Jellyfin Audio-Only Context Menu Item (v11)
 * -----------------------------------------------------------------------
 * v10 fixes carried over: /Audio/{id}/stream, codec-aware container
 * selection, clipboard fallback for HTTP contexts, correct icon.
 *
 * v11 fixes:
 *
 * 1. ITEM ID RESOLUTION (the main bug) -- previously only captured at
 *    click time, which is why it "worked by coincidence" when a click
 *    happened to pass through an element carrying the id (e.g. clicking
 *    a search result to navigate) and failed whenever no such click
 *    preceded the menu (page refresh, or card types that expose the id
 *    differently). Now resolved with two independent strategies, tried
 *    in order when the menu item is clicked:
 *      a) If the current URL is a details page (#/details?id=...), use
 *         that directly -- authoritative, works regardless of click
 *         history, fixes the refresh case.
 *      b) Otherwise, fall back to the click-time capture, but broadened
 *         to scan ALL attributes on nearby elements for anything
 *         GUID-shaped, not just data-id/href -- different card types
 *         apparently expose the id under different attribute names.
 *
 * 2. MENU CLOSE + TOAST -- can't call Jellyfin's actual close/toast
 *    functions (only ApiClient is exposed globally in this build, no
 *    access to internal UI modules). Instead: trigger close the way a
 *    real outside-click would (click the action sheet's backdrop, which
 *    already has its own dismiss listener), and show our own toast
 *    styled to match rather than borrowing an unverified internal class.
 *
 * INSTALL: same as before -- paste into Custom JavaScript / JS Injector.
 */
(function () {
  'use strict';

  const GUID_RE = /[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}/;
  const COPY_MENU_TEXT_RE = /copy stream url/i;

  const DIRECT_COPY_MAP = {
    aac: { container: 'aac', audioCodec: 'aac' },
    mp3: { container: 'mp3', audioCodec: 'mp3' },
    flac: { container: 'flac', audioCodec: 'flac' },
    opus: { container: 'ogg', audioCodec: 'opus' },
    vorbis: { container: 'ogg', audioCodec: 'vorbis' }
  };
  const FALLBACK = { container: 'aac', audioCodec: 'aac' };

  // ---- item id resolution ----
  let lastClickItemId = null;

  document.addEventListener('click', function (ev) {
    let el = ev.target;
    for (let i = 0; el && i < 12; i++, el = el.parentElement) {
      if (!el.attributes) continue;
      for (const attr of el.attributes) {
        const m = attr.value && attr.value.match(GUID_RE);
        if (m) {
          lastClickItemId = m[0].replace(/-/g, '');
          return;
        }
      }
    }
  }, true);

  function resolveItemId() {
    const hashMatch = location.hash.match(/[?&]id=([0-9a-fA-F-]{32,36})/);
    if (/#\/details/.test(location.hash) && hashMatch) {
      return hashMatch[1].replace(/-/g, '');
    }
    if (lastClickItemId) return lastClickItemId;
    if (hashMatch) return hashMatch[1].replace(/-/g, ''); // last resort
    return null;
  }

  // ---- clipboard (navigator.clipboard needs a secure context; plain LAN
  // http doesn't have it at all, so fall back to execCommand) ----
  async function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try { await navigator.clipboard.writeText(text); return true; }
      catch (e) { console.warn('[audio-only-menu] navigator.clipboard failed, trying fallback', e); }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      console.error('[audio-only-menu] fallback copy failed', e);
      return false;
    }
  }

  // ---- toast ----
  function showToast(message) {
    const el = document.createElement('div');
    el.textContent = message;
    el.style.cssText = [
      'position:fixed', 'left:50%', 'bottom:64px', 'transform:translateX(-50%)',
      'background:#2b2b2b', 'color:#fff', 'padding:10px 20px', 'border-radius:4px',
      'font-family:sans-serif', 'font-size:14px', 'z-index:99999',
      'box-shadow:0 2px 8px rgba(0,0,0,0.4)', 'opacity:0', 'transition:opacity 0.2s'
    ].join(';');
    document.body.appendChild(el);
    requestAnimationFrame(function () { el.style.opacity = '1'; });
    setTimeout(function () {
      el.style.opacity = '0';
      setTimeout(function () { el.remove(); }, 250);
    }, 2500);
  }

  // ---- close the action sheet the way an outside click would ----
  // Escape didn't work (confirmed) -- this app uses React Router, so the
  // action sheet is likely a React modal that listens for an outside
  // pointerdown/mousedown/click rather than a keyboard shortcut. Try a
  // real backdrop element first if one exists, otherwise synthesize a
  // full pointer/mouse event sequence at a point clearly outside the
  // menu's bounding box, dispatched at document level so a delegated
  // "did you click outside me?" listener has a real event to catch.
  function closeActionSheet(actionSheetRoot) {
    const backdrop = document.querySelector(
      '.actionSheetBackdrop, .dialogBackdrop, .dialog-backdrop, .actionsheetBackdrop'
    );
    if (backdrop) {
      backdrop.click();
      return;
    }

    let x = 5, y = 5;
    if (actionSheetRoot) {
      const rect = actionSheetRoot.getBoundingClientRect();
      if (rect.left < 20 && rect.top < 20) { x = window.innerWidth - 5; y = window.innerHeight - 5; }
    }
    const target = document.elementFromPoint(x, y) || document.body;
    ['pointerdown', 'mousedown', 'mouseup', 'click'].forEach(function (type) {
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }));
    });
  }

  // ---- codec-aware url building ----
  async function pickAudioParams(itemId) {
    try {
      const api = window.ApiClient;
      const userId = api.getCurrentUserId();
      const item = await api.getItem(userId, itemId);
      const streams = item && item.MediaStreams ? item.MediaStreams : [];
      const audioStream = streams.find(function (s) { return s.Type === 'Audio'; });
      const codec = audioStream && audioStream.Codec ? audioStream.Codec.toLowerCase() : null;
      if (codec && DIRECT_COPY_MAP[codec]) return DIRECT_COPY_MAP[codec];
      return FALLBACK;
    } catch (e) {
      console.warn('[audio-only-menu] codec lookup failed, using fallback', e);
      return FALLBACK;
    }
  }

  async function buildAudioOnlyUrl(itemId, startPositionSeconds) {
    const api = window.ApiClient;
    const server = api.serverAddress();
    const token = api.accessToken();
    const userId = api.getCurrentUserId ? api.getCurrentUserId() : undefined;
    const deviceId = api.deviceId ? api.deviceId() : undefined;
    const { container, audioCodec } = await pickAudioParams(itemId);

    const params = new URLSearchParams({
      Container: container,
      AudioCodec: audioCodec,
      Static: 'false',
      api_key: token
    });
    if (userId) params.set('UserId', userId);
    if (deviceId) params.set('DeviceId', deviceId);
    if (startPositionSeconds && startPositionSeconds > 0) {
      params.set('StartTimeTicks', String(Math.floor(startPositionSeconds * 10000000)));
    }
    return server + '/Audio/' + itemId + '/stream.' + container + '?' + params.toString();
  }

  // ---- find + clone the "Copy Stream URL" menu item ----
  function findCopyStreamUrlItem(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.children.length === 0 && COPY_MENU_TEXT_RE.test(node.textContent || '')) {
        return node.closest('button, [role="button"], .listItem') || node;
      }
    }
    return null;
  }

  function injectMenuItem(actionSheetRoot) {
    if (actionSheetRoot.querySelector('.audio-only-menu-item')) return;

    const original = findCopyStreamUrlItem(actionSheetRoot);
    if (!original) {
      console.warn('[audio-only-menu] could not find Copy Stream URL item in', actionSheetRoot);
      return;
    }

    const clone = original.cloneNode(true);
    clone.classList.add('audio-only-menu-item');
    Array.from(clone.attributes).forEach(function (attr) {
      if (attr.name.indexOf('data-') === 0) clone.removeAttribute(attr.name);
    });

    const textNode = Array.from(clone.querySelectorAll('*')).find(function (n) {
      return n.children.length === 0 && COPY_MENU_TEXT_RE.test(n.textContent || '');
    });
    if (textNode) textNode.textContent = 'Copy Audio-Only URL';

    const icons = Array.from(clone.querySelectorAll('.material-icons'));
    const contentIcon = icons.find(function (el) { return (el.textContent || '').trim().length > 0; });
    if (contentIcon) contentIcon.textContent = 'headphones';

    clone.addEventListener('click', async function (ev) {
      ev.preventDefault();
      ev.stopImmediatePropagation();

      const itemId = resolveItemId();
      if (!itemId) {
        console.warn('[audio-only-menu] no item id resolved (hash:', location.hash, ', lastClick:', lastClickItemId, ')');
        showToast('Could not determine item');
        closeActionSheet(actionSheetRoot);
        return;
      }

      try {
        const url = await buildAudioOnlyUrl(itemId, 0);
        const ok = await copyToClipboard(url);
        console.log(ok ? '[audio-only-menu] copied' : '[audio-only-menu] copy failed', url);
        showToast(ok ? 'Audio-only URL copied' : 'Copy failed');
      } catch (e) {
        console.error('[audio-only-menu] failed to build/copy url', e);
        showToast('Failed to build URL');
      }
      closeActionSheet(actionSheetRoot);
    }, true);

    original.insertAdjacentElement('afterend', clone);
    console.log('[audio-only-menu] injected menu item');
  }

  const observer = new MutationObserver(function (mutations) {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (COPY_MENU_TEXT_RE.test(node.textContent || '')) {
          injectMenuItem(node);
        }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  console.log('[audio-only-menu] script loaded (v11)');
})();