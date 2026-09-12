(function () {
  'use strict';
  
  const GUID_RE = /[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}/;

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
function injectMenuItem2() {
	let original = document.querySelector('button[data-id="copy-stream"]');
	if (!original) {
      console.warn('[audio-only-menu] could not find Copy Stream URL item');
      return;
    }
	
	const clone = original.cloneNode(true);
    clone.classList.add('audio-only-menu-item');
	clone.removeAttribute('data-id');
	
	clone.querySelector('.listItemBodyText').textContent = 'Copy Audio-Only URL';

    clone.addEventListener('click', async function (ev) {
      ev.preventDefault();
      ev.stopImmediatePropagation();

      const itemId = resolveItemId();
      if (!itemId) {
        console.warn('[audio-only-menu] no item id resolved (hash:', location.hash, ', lastClick:', lastClickItemId, ')');
        //toast('Could not determine item');
        window.menuclose();
        return;
      }

      try {
        const url = await buildAudioOnlyUrl(itemId, 0);
        window.copy(url);
        console.log('[audio-only-menu] copied', url);
        window.toast('Audio-only URL copied');
      } catch (e) {
        console.error('[audio-only-menu] failed to build/copy url', e);
        //toast('Failed to build URL');
      }
      window.menuclose();
    }, true);

    original.insertAdjacentElement('afterend', clone);
    console.log('[audio-only-menu2] injected menu item');

}

const observer = new MutationObserver(function (mutations) {
    for (const m of mutations) {
        if (m.type !== 'childList') continue;

        for (const node of m.addedNodes) {
            if (node.nodeType !== 1) continue;

            if (node.dataset?.id === 'copy-stream' || node.querySelector?.('button[data-id="copy-stream"]')) {
                injectMenuItem2();
                return;
            }
        }
    }
});

observer.observe(document.body, { childList: true, subtree: true });

  console.log('[audio-only-menu] script loaded (v11)');
  
})();


// JELLYFIN USES THIS FUNCTION TO COPY TO CLIPBOARD
window.copy = function(e) {
    let req;

    window.webpackChunk.push([
        [Symbol()],
        {},
        function(r) {
            req = r;
        }
    ]);

    if (!req?.m) {
        console.warn('Jellyfin Webpack require not available');
        return false;
    }

    for (const [id, factory] of Object.entries(req.m)) {
        const src = Function.prototype.toString.call(factory);

        if (
            /*src.includes('components/toast') ||
            src.includes('toast-container') ||*/
            src.includes('copy')
        ) {
            try {
                const mod = req(id);

                for (const value of Object.values(mod)) {
                    if (typeof value === 'function') {
                        return value(e);
                    }
                }
            } catch {}
        }
    }

    console.warn('Copy function not found');
    return false;
};

/*
...usage, src https://github.com/jellyfin/jellyfin-web/blob/937f603fbf997920bf1e8f615846ef3252dddd47/src/components/itemContextMenu.js#L483
                copy(downloadHref).then(() => {
                    toast(globalize.translate('CopyStreamURLSuccess'));
                }).catch(() => {
                    prompt(globalize.translate('CopyStreamURL'), downloadHref);
                });
*/

// CORRECTLY EMULATE CLICK OUTSIDE OF 3-DOT MENU
window.menuclose = function() {
    const menu = document.querySelector('body > div.dialogContainer > div');
    if (!menu) return false;

    const target = document.elementFromPoint(1, 1);

    if (menu.contains(target)) {
        console.warn('Refusing to click: (1,1) is inside the menu');
        return false;
    }

    const opts = {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: 1,
        clientY: 1,
        button: 0
    };

    target?.dispatchEvent(new PointerEvent('pointerdown', opts));
    target?.dispatchEvent(new MouseEvent('mousedown', opts));
    target?.dispatchEvent(new MouseEvent('mouseup', opts));
    target?.dispatchEvent(new PointerEvent('pointerup', opts));
    target?.dispatchEvent(new MouseEvent('click', opts));

    return true;
}


// GET JELLYFINS NATIVE TOAST FUNCTION
window.toast = function(e) {
    let req;

    window.webpackChunk.push([
        [Symbol()],
        {},
        function(r) {
            req = r;
        }
    ]);

    if (!req?.m) {
        console.warn('Jellyfin Webpack require not available');
        return false;
    }

    for (const [id, factory] of Object.entries(req.m)) {
        const src = Function.prototype.toString.call(factory);

        if (
            src.includes('components/toast') ||
            src.includes('toast-container') ||
            src.includes('toast')
        ) {
            try {
                const mod = req(id);

                for (const value of Object.values(mod)) {
                    if (typeof value === 'function') {
                        return value(e);
                    }
                }
            } catch {}
        }
    }

    console.warn('Toast function not found');
    return false;
};
