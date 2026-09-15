(function () {
	'use strict';

	// item id guessing
	const GUID_RE = /[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}/;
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
		console.warn('[jellyfin-web-audio-only] Could not determine item (hash:', location.hash, ', lastClick:', lastClickItemId, ')');
		return null;
	}

	// codec-aware URL building
	const DIRECT_COPY_MAP = {
		aac: { container: 'aac', audioCodec: 'aac' },
		mp3: { container: 'mp3', audioCodec: 'mp3' },
		flac: { container: 'flac', audioCodec: 'flac' },
		opus: { container: 'ogg', audioCodec: 'opus' },
		vorbis: { container: 'ogg', audioCodec: 'vorbis' }
	};
	async function buildAudioOnlyUrl(itemId, startPositionSeconds) {
		const api = window.ApiClient;
		const server = api.serverAddress();
		const token = api.accessToken();
		const userId = api.getCurrentUserId ? api.getCurrentUserId() : undefined;
		const deviceId = api.deviceId ? api.deviceId() : undefined;
		const { container, audioCodec } = await (async function (itemId) {
			try {
				const api = window.ApiClient;
				const userId = api.getCurrentUserId();
				const item = await api.getItem(userId, itemId);
				const streams = item && item.MediaStreams ? item.MediaStreams : [];
				const audioStream = streams.find(function (s) { return s.Type === 'Audio'; });
				const codec = audioStream && audioStream.Codec ? audioStream.Codec.toLowerCase() : null;
				if (codec && DIRECT_COPY_MAP[codec]) return DIRECT_COPY_MAP[codec];
				console.warn('[jellyfin-web-audio-only] codec lookup failed, using fallback');
				return DIRECT_COPY_MAP['aac'];
			}
			catch (e) {
				console.warn('[jellyfin-web-audio-only] codec lookup failed, using fallback', e);
				return DIRECT_COPY_MAP['aac'];
			}
		})(itemId);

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

	// observe the UI and insert menu item based on the "Copy Stream URL" menu item
	function injectMenuItem2() {
		let original = document.querySelector('button[data-id="copy-stream"]');
		if (!original) {
			console.warn('[jellyfin-web-audio-only] could not find Copy Stream URL item');
			return;
		}
		
		const clone = original.cloneNode(true);
		clone.classList.add('audio-only-menu-item');
		clone.removeAttribute('data-id');

		clone.querySelector('.listItemBodyText').textContent = 'Copy Audio-Only URL';

		clone.addEventListener('click', async function (ev) {
			ev.preventDefault();
			ev.stopImmediatePropagation();

			try {
				const itemId = resolveItemId();
				const url = await buildAudioOnlyUrl(itemId, 0);
				window.copy(url);
				console.log('[jellyfin-web-audio-only] copied', url);
				window.toast('Audio-only URL copied');
			}
			catch (e) {
				console.error('[jellyfin-web-audio-only] failed to build/copy url', e);
			}

			window.menuclose();
		}, true);

		original.insertAdjacentElement('afterend', clone);
		console.log('[jellyfin-web-audio-only] injected menu item');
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

	// observe the UI and insert video OSD button
	let audioOnlyPlaybackState = false;
	function injectVideoOsdButton() {
		const row = document.querySelector('.buttons.focuscontainer-x');
		if (row.querySelector('.btnAudioOnly')) return; // already injected for this player instance

		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'btnAudioOnly autoSize paper-icon-button-light ';
		btn.title = 'Switch to audio-only';
		btn.innerHTML = '<span class="material-icons" aria-hidden="true">' + (audioOnlyPlaybackState ? "image" : "hide_image") + '</span>';
		btn.addEventListener('click', async function () {
			audioOnlyPlaybackState = !audioOnlyPlaybackState;
			btn.innerHTML = '<span class="material-icons" aria-hidden="true">' + (audioOnlyPlaybackState ? "image" : "hide_image") + '</span>';
			if (audioOnlyPlaybackState) {
				switchToAudioOnly();
			}
			else {
				// FIXME: switching back to audio+video asap (currently starts taking effect on next media)
			}
		});

		row.insertBefore(btn, row.querySelector('.btnUserRating'));
		console.log('[jellyfin-web-audio-only] injected OSD audio-only button');
	}
	const videoObserver = new MutationObserver(function (mutations) {
		for (const m of mutations) {
			if (m.type !== 'childList') continue;
			for (const node of m.addedNodes) {
				if (node.nodeType !== 1) continue;
				if (node.matches?.('.videoOsdBottom') || node.querySelector?.('.videoOsdBottom .buttons')) {
					injectVideoOsdButton();
					return;
				}
			}
		}
	});
	videoObserver.observe(document.body, { childList: true, subtree: true });

	// item id guessing, via network sniffing (helps with playlists)
	const PLAYBACK_ITEM_ID_RE = /\/(?:videos|Videos|Items|Audio)\/([0-9a-fA-F-]{32,36})\b.*?(PlaybackInfo|master\.m3u8|\/stream)/i;
	let lastPlayingItemId = null;
	const origFetch = window.fetch;
	window.fetch = function (input, init) {
		try {
			const url = typeof input === 'string' ? input : input && input.url;
			const m = url && url.match(PLAYBACK_ITEM_ID_RE);
			if (m) lastPlayingItemId = m[1].replace(/-/g, '');
		}
		catch (e) {}
		return origFetch.apply(this, arguments);
	};
	const origXhrOpen = XMLHttpRequest.prototype.open;
	XMLHttpRequest.prototype.open = function (method, url) {
		try {
			const m = url && url.match(PLAYBACK_ITEM_ID_RE);
			if (m) lastPlayingItemId = m[1].replace(/-/g, '');
		} 
		catch (e) {}
		return origXhrOpen.apply(this, arguments);
	};

	// swap video source for audio only one
	async function switchToAudioOnly () {
		const video = document.querySelector('video');
		if (!video) {
			console.warn('[jellyfin-web-audio-only] no video element found');
			return;
		}
		const resumeAt = video.currentTime || 0;
		const url = await buildAudioOnlyUrl(lastPlayingItemId, 0);
		const paused = video.paused;
		video.pause();
		video.src = url;
		video.load();
		video.currentTime = resumeAt; // FIXME: (firefox) this wont jump to the right timestamp and starts from the start (cant make a jump if video not buffered) alternative way is 'startPositionSeconds' arg of 'buildAudioOnlyUrl' (but this breaks timestamp consistency)
		if (!paused) {
			const p = video.play();
			if (p && p.catch) p.catch(function (e) { console.warn('[jellyfin-web-audio-only] play() rejected', e); });
		}
		console.log('[jellyfin-web-audio-only] switched video src to', url);
	}




	/*let lastAutoSwitchedItemId = null;
	let mutedForAutoSwitch = false;

	setInterval(function () {
		if (!audioOnlyPlaybackState) return;
		if (!lastPlayingItemId) return;
		const video = document.querySelector('video');
		if (!video) return;

		if (lastPlayingItemId === lastAutoSwitchedItemId) return; // nothing new to do

		// new item detected -- mute right away so nothing is heard while
		// Jellyfin finishes setting up its own normal playback
		if (!mutedForAutoSwitch) {
			video.muted = true; // FIXME: hide volume overlay ('.iconOsd.volumeOsd')
			mutedForAutoSwitch = true;
			console.log('[jellyfin-web-audio-only] new item detected, muted and waiting for real playback:', lastPlayingItemId);
		}

		// don't swap until Jellyfin's own playback has genuinely started --
		// swapping earlier races its own src assignment and gets overwritten
		const reallyPlaying = !video.paused && video.readyState >= 3 && video.currentTime > 0;
		if (!reallyPlaying) return;

		lastAutoSwitchedItemId = lastPlayingItemId;
		switchToAudioOnly().then(function () {
			// unmute once the audio-only source is itself actually flowing
			const check = setInterval(function () {
				const v = document.querySelector('video');
				if (!v) return;
				if (!v.paused && v.readyState >= 3) {
					v.muted = false;
					mutedForAutoSwitch = false;
					clearInterval(check);
				}
			}, 100);
		});
	}, 300);*/
	
	document.addEventListener('playing', function (ev) {
		const video = ev.target;
		if (!(video instanceof HTMLVideoElement)) return;
		if (!lastPlayingItemId) return;

		if (video.dataset.audioOnly === lastPlayingItemId) {
			// this IS our own audio-only swap for the current item confirming it's really playing
			video.muted = false;
			return;
		}

		if (!audioOnlyPlaybackState) return;

		// a different item just started playing normally -- mute immediately,
		// mark it BEFORE swapping so the 'playing' event the swap itself
		// triggers is recognized above as the confirmation, not a new item
		video.muted = true; // FIXME: hide volume overlay ('.iconOsd.volumeOsd')
		video.dataset.audioOnly = lastPlayingItemId;
		switchToAudioOnly();
	}, true);
	
	
	console.log('[jellyfin-web-audio-only] script loaded');
})();

// correctly emulate click outside of the 3-dot menu to close it
window.menuclose = function() {
	const menu = document.querySelector('body > div.dialogContainer > div');
	if (!menu) {
		console.warn('[jellyfin-web-audio-only] Menu element not found');
		return;
	}
	const target = document.elementFromPoint(1, 1);
	if (menu.contains(target)) {
		console.warn('[jellyfin-web-audio-only] Refusing to click (1,1) inside the menu');
		return;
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
}

// get jellyfin's native 'copy()' function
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
		console.warn('[jellyfin-web-audio-only] Jellyfin Webpack require not available');
		return;
	}
	for (const [id, factory] of Object.entries(req.m)) {
		const src = Function.prototype.toString.call(factory);
		if ( src.includes('copy') ) {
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
	console.warn('[jellyfin-web-audio-only] Copy function not found');
	return;
};

// get jellyfin's native 'toast()' function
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
		console.warn('[jellyfin-web-audio-only] Jellyfin Webpack require not available');
		return;
	}
	for (const [id, factory] of Object.entries(req.m)) {
		const src = Function.prototype.toString.call(factory);
		if ( src.includes('components/toast') || src.includes('toast-container') || src.includes('toast') ) {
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
	console.warn('[jellyfin-web-audio-only] Toast function not found');
	return;
};

/*
...usage, src https://github.com/jellyfin/jellyfin-web/blob/937f603fbf997920bf1e8f615846ef3252dddd47/src/components/itemContextMenu.js#L483
                copy(downloadHref).then(() => {
                    toast(globalize.translate('CopyStreamURLSuccess'));
                }).catch(() => {
                    prompt(globalize.translate('CopyStreamURL'), downloadHref);
                });
*/