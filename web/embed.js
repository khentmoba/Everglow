(function () {
  'use strict';

  var UPSTREAMS = [
    {
      id: 'cinesrc',
      label: 'Everglow',
      movie: function (tmdbId) {
        return 'https://cinesrc.st/embed/movie/' + tmdbId;
      },
      tv: function (tmdbId, s, e) {
        return 'https://cinesrc.st/embed/tv/' + tmdbId + '?s=' + s + '&e=' + e;
      }
    }
  ];

  var LOAD_TIMEOUT_MS = 12000;
  var MEDIA_TIMEOUT_MS = 12000;

  var COMMANDS = ['play', 'pause', 'seek', 'setMuted', 'getPaused'];
  var EVENTS = [
    'cinesrc:ready',
    'cinesrc:loadedmetadata',
    'cinesrc:play',
    'cinesrc:pause',
    'cinesrc:timeupdate',
    'cinesrc:seeking',
    'cinesrc:seeked',
    'cinesrc:ended',
    'cinesrc:response'
  ];

  try { window.open = function () { return null; }; } catch (e) {}
  window.addEventListener('beforeunload', function (e) {
    e.preventDefault();
    e.returnValue = '';
  });

  var observer = new MutationObserver(function (mutations) {
    for (var i = 0; i < mutations.length; i++) {
      var added = mutations[i].addedNodes;
      for (var j = 0; j < added.length; j++) {
        var node = added[j];
        if (node && node.tagName === 'IFRAME' && node.id !== 'upstream') {
          node.remove();
        }
      }
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  var ALLOWED_PARENT_ORIGINS = [
    'https://everglow-1c6db.web.app',
    'https://everglow-1c6db.firebaseapp.com'
  ];

  function isAllowedParentOrigin(origin) {
    return (
      ALLOWED_PARENT_ORIGINS.indexOf(origin) !== -1 ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
    );
  }

  function resolveParentOrigin() {
    if (document.referrer) {
      try {
        var refOrigin = new URL(document.referrer).origin;
        if (isAllowedParentOrigin(refOrigin)) {
          return refOrigin;
        }
      } catch (e) {}
    }
    return window.location.origin;
  }

  var PARENT_ORIGIN = resolveParentOrigin();
  var learnedParentOrigin = null;

  function currentParentOrigin() {
    return learnedParentOrigin || PARENT_ORIGIN;
  }

  document.addEventListener('wheel', function (e) {
    try {
      window.parent.postMessage({
        type: 'everglow-embed-scroll',
        deltaX: Number(e.deltaX) || 0,
        deltaY: Number(e.deltaY) || 0,
        deltaMode: Number(e.deltaMode) || 0
      }, currentParentOrigin());
    } catch (err) {}
  }, { passive: true });

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || typeof d.type !== 'string') return;

    if (d.type === 'cinesrc:command') {
      if (e.source !== window.parent || !frame.contentWindow) return;
      if (!isAllowedParentOrigin(e.origin)) return;
      learnedParentOrigin = e.origin;
      if (COMMANDS.indexOf(d.command) === -1) return;
      try {
        frame.contentWindow.postMessage(
          { type: 'cinesrc:command', command: d.command, args: d.args || [] },
          'https://cinesrc.st'
        );
      } catch (err) {}
      return;
    }

    if (e.origin !== 'https://cinesrc.st' || e.source !== frame.contentWindow) return;

    if (
      (d.type === 'cinesrc:loadedmetadata' || d.type === 'cinesrc:timeupdate') &&
      typeof d.duration === 'number' &&
      isFinite(d.duration) &&
      d.duration > 0
    ) {
      mediaReady = true;
      clearTimeout(mediaTimer);
    }

    if (EVENTS.indexOf(d.type) !== -1) {
      var out = { type: d.type };
      if (typeof d.currentTime === 'number') out.currentTime = d.currentTime;
      if (typeof d.duration === 'number') out.duration = d.duration;
      if (typeof d.command === 'string') out.command = d.command;
      if (typeof d.result === 'boolean' || typeof d.result === 'number') {
        out.result = d.result;
      }
      try {
        window.parent.postMessage(out, currentParentOrigin());
      } catch (err) {}
      if (d.type === 'cinesrc:timeupdate') {
        try {
          if (window.EverglowPlayer && window.EverglowPlayer.postMessage) {
            window.EverglowPlayer.postMessage(JSON.stringify(out));
          }
        } catch (err) {}
      }
      return;
    }

    if (d.type !== 'cinesrc:nextepisode') return;
    var season = parseInt(d.season, 10) || 0;
    var episode = parseInt(d.episode, 10) || 0;
    if (season <= 0 || episode <= 0) return;
    try {
      window.parent.postMessage(
        { type: 'cinesrc:nextepisode', season: season, episode: episode },
        currentParentOrigin()
      );
    } catch (err) {}
    try {
      if (window.EverglowPlayer && window.EverglowPlayer.postMessage) {
        window.EverglowPlayer.postMessage(JSON.stringify({
          type: 'cinesrc:nextepisode',
          season: season,
          episode: episode
        }));
      }
    } catch (err) {}
  });

  function readParams() {
    var q = new URLSearchParams(window.location.search);
    var rawId = (q.get('tmdbId') || '').trim();
    return {
      tmdbId: /^\d+$/.test(rawId) ? rawId : '',
      type: q.get('type') === 'tv' ? 'tv' : 'movie',
      s: parseInt(q.get('s') || '1', 10) || 1,
      e: parseInt(q.get('e') || '1', 10) || 1,
      start: parseInt(q.get('start') || '0', 10) || 0
    };
  }

  var p = readParams();
  var frame = document.getElementById('upstream');
  var loader = document.getElementById('loader');
  var serverName = document.getElementById('serverName');
  var bar = document.getElementById('bar');
  var errorBox = document.getElementById('error');
  var retryBtn = document.getElementById('retry');

  if (UPSTREAMS.length <= 1) {
    bar.style.display = 'none';
  }

  var queue = [0];
  var queuePos = 0;
  var current = -1;
  var timer = null;
  var mediaTimer = null;
  var mediaReady = false;
  var exhausted = false;

  function upstreamUrl(u) {
    var url = p.type === 'tv' ? u.tv(p.tmdbId, p.s, p.e) : u.movie(p.tmdbId);
    if (p.start > 0) {
      url += (url.indexOf('?') === -1 ? '?' : '&') + 'start=' + p.start;
    }
    return url;
  }

  function markBar(activeId) {
    var buttons = bar.querySelectorAll('button');
    for (var i = 0; i < buttons.length; i++) {
      var on = buttons[i].getAttribute('data-id') === activeId;
      if (on) {
        buttons[i].classList.add('active');
      } else {
        buttons[i].classList.remove('active');
      }
    }
  }

  function failAll() {
    exhausted = true;
    clearTimeout(timer);
    clearTimeout(mediaTimer);
    mediaReady = false;
    loader.classList.add('hidden');
    errorBox.classList.add('visible');
    try {
      window.parent.postMessage({ type: 'everglow-embed-failed' }, currentParentOrigin());
    } catch (e) {}
    try {
      if (window.EverglowPlayer && window.EverglowPlayer.postMessage) {
        window.EverglowPlayer.postMessage(JSON.stringify({ type: 'everglow-embed-failed' }));
      }
    } catch (e) {}
  }

  function loadPos(pos) {
    queuePos = pos;
    if (!p.tmdbId || pos >= queue.length) {
      failAll();
      return;
    }
    current = queue[pos];
    var u = UPSTREAMS[current];
    loader.classList.remove('hidden');
    frame.classList.add('hidden');
    serverName.textContent = u.label;
    markBar(u.id);
    clearTimeout(timer);
    clearTimeout(mediaTimer);
    mediaReady = false;
    frame.src = upstreamUrl(u);
    timer = setTimeout(function () {
      if (current === queue[queuePos]) {
        loadPos(queuePos + 1);
      }
    }, LOAD_TIMEOUT_MS);
  }

  function defaultQueue() {
    return [0];
  }

  frame.addEventListener('load', function () {
    clearTimeout(timer);
    loader.classList.add('hidden');
    frame.classList.remove('hidden');
    if (!mediaReady) {
      clearTimeout(mediaTimer);
      mediaTimer = setTimeout(function () {
        if (current === queue[queuePos] && !mediaReady) {
          loadPos(queuePos + 1);
        }
      }, MEDIA_TIMEOUT_MS);
    }
  });
  frame.addEventListener('error', function () {
    clearTimeout(timer);
    clearTimeout(mediaTimer);
    loadPos(queuePos + 1);
  });

  UPSTREAMS.forEach(function (u, i) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = u.label;
    btn.setAttribute('data-id', u.id);
    btn.addEventListener('click', function () {
      exhausted = false;
      errorBox.classList.remove('visible');
      var rest = [];
      for (var k = 0; k < UPSTREAMS.length; k++) {
        if (k !== i) rest.push(k);
      }
      queue = [i].concat(rest);
      loadPos(0);
    });
    bar.appendChild(btn);
  });

  retryBtn.addEventListener('click', function () {
    exhausted = false;
    errorBox.classList.remove('visible');
    queue = defaultQueue();
    loadPos(0);
  });

  if (!p.tmdbId) {
    loader.classList.add('hidden');
    errorBox.classList.add('visible');
    errorBox.querySelector('p').textContent = 'Missing tmdbId parameter.';
    return;
  }

  loadPos(0);
})();
