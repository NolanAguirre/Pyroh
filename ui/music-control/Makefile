.DEFAULT_GOAL := help
.PHONY: help

help:
	@printf '%s\n' \
	  'Harness Music Control — Chromium MV3, Chrome/Chromium 120 or newer' \
	  '' \
	  'Setup:' \
	  '  Open chrome://extensions, enable Developer mode, choose Load unpacked.' \
	  '  Select the ui/music-control directory. No build or install is needed.' \
	  '  Allow browser site access to HTTP(S) pages and pin the toolbar action.' \
	  '  On a reader page, click the action: OFF -> ON authorizes its exact origin.' \
	  '  Click again: ON -> OFF revokes that origin and releases its sessions.' \
	  '  N/A means unsupported page. ERR means the action failed; click to retry.' \
	  '  Scheme, host, and port define an origin. Grants persist in this browser profile.' \
	  '  To authorize a cross-origin reader iframe, open its origin in a tab and enable it.' \
	  '  All HTTP(S) frames receive media monitoring, including unauthorized media sites.' \
	  '  Only authorized origins may request control. Browser host access alone is not a grant.' \
	  '  Toolbar use and acquisition attempt dynamic injection into existing accessible frames.' \
	  '  Reload pages if injection fails or after updating/reloading the extension.' \
	  '' \
	  'Page API (window.postMessage to location.origin, never a wildcard):' \
	  '  {source:"harness-speech-music",version:1,type:"request",id:<UUID>,' \
	  '   operation:"acquire"|"heartbeat"|"release",sessionId:<UUID>}' \
	  '  Reply: {source:"harness-speech-music",version:1,type:"response",' \
	  '          id,sessionId,ok:<boolean>,warning?:<string>}' \
	  '  Use a fresh session UUID per activation and request UUID per message.' \
	  '  Await successful acquire before speaking. Repeated acquire is idempotent.' \
	  '  Hold the session across speech gaps. Heartbeat every 8000ms.' \
	  '  Use 4500ms helper timeouts. Release on stop; release may be fire-and-forget.' \
	  '  Release is terminal, including when received before acquire.' \
	  '  A failed or expired session needs a fresh activation/session UUID.' \
	  '  An authorized origin includes all scripts running there; there are no shared secrets.' \
	  '' \
	  'Lease and failure behavior:' \
	  '  Worker request deadline: 3300ms. Bridge response deadline: 4100ms.' \
	  '  Reachable media is paused before acquire acknowledgement.' \
	  '  Partial frame access/media errors can return ok:true with a warning.' \
	  '  Each session has a 30000ms lease; heartbeats refresh it.' \
	  '  Nested/concurrent sessions coexist. Every active reader tab is excluded.' \
	  '  Session storage survives worker suspension; media ownership stays in each document.' \
	  '  Content scripts use local monotonic expiry timers; a 30-second alarm sweeps worker state.' \
	  '  Close/navigation/revocation/release remove sessions; failed acquire requests attempt cleanup.' \
	  '  Failed cleanup leaves only a bounded lease, not an indefinite pause.' \
	  '  Browser sleep, frozen pages, and timer throttling can delay cleanup until execution resumes.' \
	  '  Expiry is checked again on visibility/pageshow. Expired leases do not require worker recovery.' \
	  '  Autoplay/play errors appear in response warnings and the affected page console.' \
	  '  Failed automatic resume is not retried; use the player manually.' \
	  '' \
	  'Media and access limits:' \
	  '  Uses explicit HTMLMediaElement.pause() and play(), never playback toggles.' \
	  '  Resumes only connected, unchanged elements actually paused by this extension.' \
	  '  Automatic playback restarts are paused again while a speech lease remains active.' \
	  '  Ordinary seeking, volume, rate, and DOM updates do not cancel the speech hold.' \
	  '  Source changes or detachment discard automatic resume ownership for the old media.' \
	  '  Trusted pointer/player-key gestures conservatively cancel automatic resume in that frame.' \
	  '  User playback overrides a lease; it may remain audible during speech.' \
	  '  Existing and discovered open shadow roots are supported; closed roots are not.' \
	  '  Late open roots are discovered on DOM/lease updates; no DOM polling is used.' \
	  '  No WebAudio, protected-player, browser/internal-page, or non-HTTP(S)-frame guarantees.' \
	  '  No support for inaccessible/opaque sandbox frames or pages where Chrome forbids injection.' \
	  '  Already-paused media is left alone. Detached or changed media is never auto-resumed.' \
	  '  Custom controls and unobservable no-op pause calls cannot be identified perfectly.' \
	  '  Limits: 128 global sessions, 16 per document, 256 session IDs per document until reload.' \
	  '  Limits: 512 reader documents/origins, 256 tabs and 128 frames per tab per synchronization.' \
	  '  Limits: 2048 total frames per synchronization; inaccessible or excess frames warn.' \
	  '  Limits: 2048 media elements and 256 observed roots per document; excess work warns.' \
	  '  Chromium is the supported target. Firefox needs a separate manifest/API compatibility pass.'
