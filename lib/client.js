window.__ModuleLoader__.load({
  id: 'dsh-notice',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    var React = require('react');
    var h = React.createElement;
    var NS = 'dsh-notice';
    var STORAGE_KEY = 'dsh.notice.v1';
    var MAX_TOASTS = 3;
    var SETTLED = { completed: true, killed: true, failed: true };

    var DEFAULTS = Object.freeze({
      enabled: true,
      turnMode: 'unfocused',
      job: true,
      failure: true,
      toast: true,
      sound: 'chime',
      volume: 0.7,
      toastSeconds: 6,
      openOnClick: true,
      quietEnabled: false,
      quietFrom: '23:00',
      quietTo: '07:00',
    });

    /* ---------------------------------------------------------------------
     * Small helpers
     * ------------------------------------------------------------------- */

    function isObject(value) {
      return value !== null && typeof value === 'object';
    }

    function clamp(value, min, max) {
      return value < min ? min : value > max ? max : value;
    }

    function normalizeText(text) {
      return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    }

    function snippet(text, max) {
      var value = normalizeText(text);
      var limit = typeof max === 'number' && max > 8 ? max : 160;
      if (value.length <= limit) return value;
      return value.slice(0, limit - 1) + '…';
    }

    function safeGet(ctx, name) {
      try {
        if (ctx && typeof ctx.get === 'function') return ctx.get(name);
        return ctx ? ctx[name] : undefined;
      } catch (error) {
        return undefined;
      }
    }

    function safeCall(label, fn) {
      try {
        return fn();
      } catch (error) {
        try {
          console.warn('[dsh-notice] ' + label + ': ' + String((error && error.message) || error));
        } catch (ignored) {
          /* no-op */
        }
        return undefined;
      }
    }

    /* ---------------------------------------------------------------------
     * Pure detection
     * ------------------------------------------------------------------- */

    function buildView(list, jobsSnapshot) {
      var sessions = {};
      var byId = list && isObject(list.byId) ? list.byId : {};
      Object.keys(byId).forEach(function (id) {
        var row = byId[id] || {};
        var title = typeof row.displayTitle === 'string' ? normalizeText(row.displayTitle) : '';
        var view = {
          running: !!row.running,
        };
        if (title !== '') view.title = title;
        sessions[id] = view;
      });
      var jobs = {};
      var rows = jobsSnapshot && isObject(jobsSnapshot.rows) ? jobsSnapshot.rows : {};
      Object.keys(rows).forEach(function (sessionId) {
        var listRows = Array.isArray(rows[sessionId]) ? rows[sessionId] : [];
        jobs[sessionId] = listRows.map(function (job) {
          return {
            id: String(job && job.id != null ? job.id : ''),
            kind: String(job && job.kind != null ? job.kind : ''),
            label: String(job && job.label != null ? job.label : ''),
            status: String(job && job.status != null ? job.status : ''),
          };
        });
      });
      return { sessions: sessions, jobs: jobs };
    }

    function diffSnapshots(prev, next) {
      if (!prev || !next) return [];
      var events = [];
      Object.keys(next.sessions).forEach(function (sessionId) {
        var row = next.sessions[sessionId];
        var before = prev.sessions ? prev.sessions[sessionId] : undefined;
        if (!before) return;
        if (before.running && !row.running) {
          var turn = { kind: 'turn', sessionId: sessionId };
          if (row.title) turn.title = row.title;
          events.push(turn);
        }
      });
      Object.keys(next.jobs || {}).forEach(function (sessionId) {
        var previousRows = (prev.jobs && prev.jobs[sessionId]) || [];
        var beforeById = new Map();
        previousRows.forEach(function (job) {
          beforeById.set(job.id, job);
        });
        (next.jobs[sessionId] || []).forEach(function (job) {
          var before = beforeById.get(job.id);
          if (before && !SETTLED[before.status] && SETTLED[job.status]) {
            events.push({ kind: 'job', sessionId: sessionId, job: job });
          }
        });
      });
      return events;
    }

    function errorText(error) {
      if (!error) return '';
      if (typeof error === 'string') return normalizeText(error);
      if (isObject(error)) {
        if (typeof error.message === 'string' && normalizeText(error.message) !== '') {
          return normalizeText(error.message);
        }
        if (error.error) {
          var nested = errorText(error.error);
          if (nested) return nested;
        }
        if (error.cause) {
          var caused = errorText(error.cause);
          if (caused) return caused;
        }
        if (typeof error.code === 'string') return normalizeText(error.code);
      }
      return '';
    }

    /**
     * Normalize one durable `turn/end` entry from the session event stream.
     * Only `completed` and `error` are reportable outcomes; cancellations and
     * other terminal reasons must not be presented as a finished task.
     */
    function turnEndRecord(entry) {
      var event = entry && entry.event ? entry.event : entry;
      if (!event || event.type !== 'turn/end') return null;
      var data = isObject(event.data) ? event.data : {};
      var reason = isObject(data.reason) ? data.reason : {};
      var kind = typeof reason.kind === 'string' ? reason.kind : '';
      var record = {
        kind: kind,
        turn: typeof data.turn === 'number' ? data.turn : null,
        message: kind === 'error' ? errorText(reason.error) : '',
      };
      if (typeof event.seq === 'number') record.seq = event.seq;
      return record;
    }

    /**
     * Only live appends are new outcomes. Initial/history loads use `replace`
     * or `prepend`, so they can never replay old turn endings as reminders.
     */
    function readTurnEnds(snapshot) {
      var change = snapshot && isObject(snapshot.change) ? snapshot.change : null;
      if (!change || change.kind !== 'append' || !Array.isArray(change.entries)) return [];
      var records = [];
      change.entries.forEach(function (entry) {
        var record = turnEndRecord(entry);
        if (record) records.push(record);
      });
      return records;
    }

    /* ---------------------------------------------------------------------
     * Settings store
     * ------------------------------------------------------------------- */

    function booleanOr(value, fallback) {
      return typeof value === 'boolean' ? value : fallback;
    }

    function enumOr(value, allowed, fallback) {
      return typeof value === 'string' && allowed.indexOf(value) !== -1 ? value : fallback;
    }

    function clockOr(value, fallback) {
      if (typeof value !== 'string') return fallback;
      if (value === '') return '';
      return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback;
    }

    function sanitizeSettings(raw) {
      var input = isObject(raw) ? raw : {};
      var volume = typeof input.volume === 'number' && Number.isFinite(input.volume)
        ? clamp(input.volume, 0, 1)
        : DEFAULTS.volume;
      var seconds = typeof input.toastSeconds === 'number' && Number.isFinite(input.toastSeconds)
        ? clamp(Math.round(input.toastSeconds), 3, 15)
        : DEFAULTS.toastSeconds;
      return {
        enabled: booleanOr(input.enabled, DEFAULTS.enabled),
        turnMode: enumOr(input.turnMode, ['off', 'unfocused', 'always'], DEFAULTS.turnMode),
        job: booleanOr(input.job, DEFAULTS.job),
        failure: booleanOr(input.failure, DEFAULTS.failure),
        toast: booleanOr(input.toast, DEFAULTS.toast),
        sound: enumOr(input.sound, ['chime', 'classic', 'none'], DEFAULTS.sound),
        volume: volume,
        toastSeconds: seconds,
        openOnClick: booleanOr(input.openOnClick, DEFAULTS.openOnClick),
        quietEnabled: booleanOr(input.quietEnabled, DEFAULTS.quietEnabled),
        quietFrom: clockOr(input.quietFrom, DEFAULTS.quietFrom),
        quietTo: clockOr(input.quietTo, DEFAULTS.quietTo),
      };
    }

    function loadSettings() {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return sanitizeSettings({});
        var stored = window.localStorage.getItem(STORAGE_KEY);
        if (!stored) return sanitizeSettings({});
        return sanitizeSettings(JSON.parse(stored));
      } catch (error) {
        return sanitizeSettings({});
      }
    }

    var settingsCache = loadSettings();
    var settingsListeners = new Set();

    function getSettings() {
      return settingsCache;
    }

    function emitSettings() {
      Array.from(settingsListeners).forEach(function (listener) {
        try {
          listener();
        } catch (error) {
          /* a broken listener must not stop the watcher */
        }
      });
    }

    function persistSettings() {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settingsCache));
        }
      } catch (error) {
        /* private mode or a full quota: keep the in-memory copy */
      }
    }

    function writeSetting(key, value) {
      if (!(key in DEFAULTS)) return;
      var patch = {};
      patch[key] = value;
      var next = sanitizeSettings(Object.assign({}, settingsCache, patch));
      if (JSON.stringify(next) === JSON.stringify(settingsCache)) return;
      settingsCache = next;
      persistSettings();
      emitSettings();
    }

    function resetSettings() {
      var next = sanitizeSettings({});
      if (JSON.stringify(next) === JSON.stringify(settingsCache)) return;
      settingsCache = next;
      persistSettings();
      emitSettings();
    }

    function subscribeSettings(listener) {
      settingsListeners.add(listener);
      return function () {
        settingsListeners.delete(listener);
      };
    }

    function reloadSettings() {
      var next = loadSettings();
      if (JSON.stringify(next) === JSON.stringify(settingsCache)) return;
      settingsCache = next;
      emitSettings();
    }

    /* ---------------------------------------------------------------------
     * Quiet hours and focus
     * ------------------------------------------------------------------- */

    function minutesFromClock(value) {
      var match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
      if (!match) return null;
      var hours = Number(match[1]);
      var minutes = Number(match[2]);
      if (hours > 23 || minutes > 59) return null;
      return hours * 60 + minutes;
    }

    function inQuietHours(settings, date) {
      if (!settings || !settings.quietEnabled) return false;
      var start = minutesFromClock(settings.quietFrom);
      var end = minutesFromClock(settings.quietTo);
      if (start === null || end === null || start === end) return false;
      var now = date instanceof Date ? date : new Date();
      var minutes = now.getHours() * 60 + now.getMinutes();
      if (start < end) return minutes >= start && minutes < end;
      return minutes >= start || minutes < end;
    }

    function isWindowUnfocused() {
      try {
        if (typeof document === 'undefined') return true;
        if (document.visibilityState === 'hidden') return true;
        if (typeof document.hasFocus === 'function') return !document.hasFocus();
      } catch (error) {
        /* fall through */
      }
      return true;
    }

    /* ---------------------------------------------------------------------
     * Event copy
     * ------------------------------------------------------------------- */

    function describeEvent(event, t) {
      var lines = [];
      var title = '';
      var accent = '#5b8cff';
      if (event.kind === 'turn') {
        var completed = event.completed === true;
        title = t(completed ? 'event.turn' : 'event.turnEnded');
        if (event.title) lines.push(event.title);
        accent = completed ? '#3fb950' : '#5b8cff';
      } else if (event.kind === 'job') {
        var job = event.job || {};
        if (job.status === 'failed') {
          title = t('event.jobFailed');
          accent = '#f85149';
        } else if (job.status === 'killed') {
          title = t('event.jobKilled');
          accent = '#d29922';
        } else {
          title = t('event.jobCompleted');
          accent = '#3fb950';
        }
        if (event.title) lines.push(event.title);
        var jobText = [job.kind, job.label].filter(function (part) {
          return typeof part === 'string' && part.trim() !== '';
        }).join(' · ');
        if (jobText) lines.push(jobText);
      } else if (event.kind === 'failure') {
        title = t('event.failure');
        accent = '#f85149';
        if (event.title) lines.push(event.title);
        if (event.message) lines.push(snippet(event.message, 120));
      }
      return {
        kind: event.kind,
        title: title,
        lines: lines.filter(function (line) { return line !== ''; }),
        preview: '',
        sessionId: event.sessionId || '',
        accent: accent,
      };
    }

    function eventKey(event) {
      if (event.kind === 'job' && event.job) {
        return 'job:' + event.sessionId + ':' + event.job.id + ':' + event.job.status;
      }
      if (event.kind === 'failure') return 'failure:' + event.sessionId + ':' + snippet(event.message, 60);
      if (event.kind === 'turn') {
        return 'turn:' + event.sessionId + (event.turn != null ? ':' + event.turn : '');
      }
      return event.kind + ':' + event.sessionId;
    }

    /* ---------------------------------------------------------------------
     * In-window toast and synthesized sound
     * ------------------------------------------------------------------- */

    var toastHost = null;
    var toastStack = null;
    var activeToasts = new Set();
    var audioContext = null;
    var sessionOpener = null;
    var baseTranslate = function (key) {
      return zh[key] || en[key] || key;
    };
    var translate = baseTranslate;

    var TOAST_CSS = `
      :host { all: initial; }
      .stack { display: flex; flex-direction: column; gap: 6px; align-items: flex-end; pointer-events: none; }
      .toast {
        --accent: #5b8cff;
        pointer-events: auto;
        box-sizing: border-box;
        width: min(268px, calc(100vw - 24px));
        padding: 7px 9px 8px 10px;
        border-radius: 10px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, .25));
        border-left: 3px solid var(--accent);
        background: var(--dsw-alias-bg-overlay, Canvas);
        color: var(--dsw-alias-label-primary, CanvasText);
        box-shadow: 0 6px 18px rgba(0, 0, 0, .28);
        font: 12px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
        animation: dsh-notice-in .16s ease-out;
      }
      .toast.clickable { cursor: pointer; }
      .toast.clickable:hover { background: rgba(127, 127, 127, .10); }
      @keyframes dsh-notice-in {
        from { opacity: 0; transform: translateY(4px); }
        to { opacity: 1; transform: none; }
      }
      @media (prefers-reduced-motion: reduce) {
        .toast { animation: none; }
      }
      .head { display: flex; align-items: flex-start; gap: 6px; }
      .title { flex: 1; min-width: 0; font-size: 12px; font-weight: 600; overflow-wrap: anywhere; }
      .close {
        flex: 0 0 auto; width: 18px; height: 18px; margin: -1px -2px 0 0; padding: 0;
        border: 0; border-radius: 5px; background: transparent;
        color: inherit; opacity: .6; cursor: pointer; font: 14px/16px inherit;
      }
      .close:hover { opacity: 1; background: rgba(127, 127, 127, .18); }
      .context {
        margin-top: 2px; color: var(--dsw-alias-label-secondary, GrayText); font-size: 11.5px;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
    `;

    function ensureToastStack() {
      try {
        if (toastHost && document.body && document.body.contains(toastHost)) return toastStack;
        var host = document.createElement('div');
        host.setAttribute('data-dsh-notice', 'toast-layer');
        host.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483000;pointer-events:none;';
        var root = host;
        if (typeof host.attachShadow === 'function') {
          root = host.attachShadow({ mode: 'open' });
          var style = document.createElement('style');
          style.textContent = TOAST_CSS;
          root.appendChild(style);
        } else {
          var fallbackStyle = document.createElement('style');
          fallbackStyle.textContent = TOAST_CSS;
          document.head.appendChild(fallbackStyle);
        }
        var stack = document.createElement('div');
        stack.className = 'stack';
        stack.setAttribute('role', 'region');
        stack.setAttribute('aria-live', 'polite');
        stack.setAttribute('aria-label', translate('toast.region'));
        if (!host.shadowRoot) {
          stack.style.cssText = 'display:flex;flex-direction:column;gap:8px;align-items:flex-end;pointer-events:none;';
        }
        root.appendChild(stack);
        document.body.appendChild(host);
        toastHost = host;
        toastStack = stack;
        return stack;
      } catch (error) {
        return null;
      }
    }

    function removeToastHost() {
      Array.from(activeToasts).forEach(function (remove) {
        try {
          remove();
        } catch (error) {
          /* no-op */
        }
      });
      activeToasts.clear();
      try {
        if (toastHost && toastHost.parentNode) toastHost.parentNode.removeChild(toastHost);
      } catch (error) {
        /* no-op */
      }
      toastHost = null;
      toastStack = null;
    }

    function canOpenSession(sessionId, settings) {
      return !!(sessionId && settings && settings.openOnClick && typeof sessionOpener === 'function');
    }

    function tryOpenSession(sessionId) {
      if (!sessionId || typeof sessionOpener !== 'function') return false;
      try {
        return sessionOpener(sessionId) !== false;
      } catch (error) {
        return false;
      }
    }

    function showToast(info, settings) {
      var stack = ensureToastStack();
      if (!stack) return;
      while (stack.children.length >= MAX_TOASTS) {
        var first = stack.firstElementChild;
        if (!first) break;
        if (typeof first.__dshNoticeRemove === 'function') first.__dshNoticeRemove();
        else first.remove();
      }
      var clickable = canOpenSession(info.sessionId, settings);
      var card = document.createElement('div');
      card.className = 'toast' + (clickable ? ' clickable' : '');
      card.setAttribute('role', clickable ? 'button' : 'status');
      card.style.setProperty('--accent', info.accent || '#5b8cff');
      var head = document.createElement('div');
      head.className = 'head';
      var title = document.createElement('div');
      title.className = 'title';
      title.textContent = info.title;
      var close = document.createElement('button');
      close.type = 'button';
      close.className = 'close';
      close.setAttribute('aria-label', translate('toast.close'));
      close.textContent = '×';
      head.appendChild(title);
      head.appendChild(close);
      card.appendChild(head);
      for (var i = 0; i < info.lines.length; i++) {
        var line = document.createElement('div');
        line.className = 'context';
        line.textContent = info.lines[i];
        card.appendChild(line);
      }
      var timer = null;
      var remove = function () {
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
        activeToasts.delete(remove);
        try {
          card.remove();
        } catch (error) {
          /* no-op */
        }
      };
      var arm = function () {
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(remove, clamp(settings.toastSeconds || 6, 3, 15) * 1000);
      };
      var pause = function () {
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
      };
      activeToasts.add(remove);
      card.__dshNoticeRemove = remove;
      arm();
      card.addEventListener('mouseenter', pause);
      card.addEventListener('mouseleave', arm);
      card.addEventListener('focusin', pause);
      card.addEventListener('focusout', arm);
      if (clickable) {
        card.tabIndex = 0;
        card.setAttribute('aria-label', info.title + ' · ' + translate('toast.open'));
        card.addEventListener('click', function () {
          tryOpenSession(info.sessionId);
          remove();
        });
        card.addEventListener('keydown', function (event) {
          if (event.target !== card) return;
          if (event.key !== 'Enter' && event.key !== ' ') return;
          try {
            event.preventDefault();
          } catch (error) {
            /* no-op */
          }
          tryOpenSession(info.sessionId);
          remove();
        });
      }
      close.addEventListener('click', function (event) {
        try {
          if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
        } catch (error) {
          /* no-op */
        }
        remove();
      });
      stack.appendChild(card);
    }

    function audioConstructor() {
      try {
        if (typeof window === 'undefined') return null;
        return window.AudioContext || window.webkitAudioContext || null;
      } catch (error) {
        return null;
      }
    }

    function ensureAudioContext() {
      if (audioContext) return audioContext;
      var Ctor = audioConstructor();
      if (!Ctor) return null;
      try {
        audioContext = new Ctor();
      } catch (error) {
        audioContext = null;
      }
      return audioContext;
    }

    function playSound(mode, volume) {
      if (mode === 'none') return;
      var level = typeof volume === 'number' && Number.isFinite(volume) ? clamp(volume, 0, 1) : 0.7;
      if (level <= 0) return;
      var context = ensureAudioContext();
      if (!context) return;
      var notes = mode === 'classic'
        ? [[0, 523.25], [0.14, 659.25], [0.28, 783.99]]
        : [[0, 659.25], [0.13, 880]];
      var run = function () {
        if (context.state !== 'running') return;
        var now = context.currentTime + 0.02;
        notes.forEach(function (pair) {
          try {
            var oscillator = context.createOscillator();
            var gain = context.createGain();
            var start = now + pair[0];
            var peak = Math.max(0.0001, 0.16 * level);
            oscillator.type = 'sine';
            oscillator.frequency.value = pair[1];
            gain.gain.setValueAtTime(0.0001, start);
            gain.gain.exponentialRampToValueAtTime(peak, start + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
            oscillator.connect(gain);
            gain.connect(context.destination);
            oscillator.start(start);
            oscillator.stop(start + 0.34);
          } catch (error) {
            /* a missed note is non-fatal */
          }
        });
      };
      try {
        Promise.resolve(context.resume()).then(run).catch(function () { /* no-op */ });
      } catch (error) {
        try {
          run();
        } catch (ignored) {
          /* no-op */
        }
      }
    }

    function installAudioUnlock() {
      if (typeof document === 'undefined') return function () {};
      var unlock = function () {
        var context = ensureAudioContext();
        if (context) {
          try {
            Promise.resolve(context.resume()).catch(function () { /* no-op */ });
          } catch (error) {
            /* no-op */
          }
        }
        try {
          document.removeEventListener('pointerdown', unlock);
          document.removeEventListener('keydown', unlock);
        } catch (error) {
          /* no-op */
        }
      };
      try {
        document.addEventListener('pointerdown', unlock, { passive: true });
        document.addEventListener('keydown', unlock);
      } catch (error) {
        /* no-op */
      }
      return function () {
        try {
          document.removeEventListener('pointerdown', unlock);
          document.removeEventListener('keydown', unlock);
        } catch (error) {
          /* no-op */
        }
      };
    }

    function releaseAudio() {
      var context = audioContext;
      audioContext = null;
      if (!context) return;
      try {
        var closing = context.close();
        if (closing && typeof closing.catch === 'function') closing.catch(function () {});
      } catch (error) {
        /* already closed or unsupported */
      }
    }

    function presentNotification(info, settings) {
      if (settings.toast) showToast(info, settings);
      if (settings.sound && settings.sound !== 'none') playSound(settings.sound, settings.volume);
    }

    var recentNotifications = new Map();

    function dispatchEvent(event, settings, t) {
      if (!settings.enabled || inQuietHours(settings)) return;
      if (event.kind === 'turn') {
        if (settings.turnMode === 'off') return;
        if (settings.turnMode === 'unfocused' && !isWindowUnfocused()) return;
      } else if (event.kind === 'job') {
        var failed = event.job && (event.job.status === 'failed' || event.job.status === 'killed');
        if (failed && !settings.failure) return;
        if (!failed && !settings.job) return;
      } else if (event.kind === 'failure') {
        if (!settings.failure) return;
      } else {
        return;
      }
      var now = Date.now();
      var key = eventKey(event);
      var previous = recentNotifications.get(key);
      if (typeof previous === 'number' && now - previous < 2000) return;
      recentNotifications.set(key, now);
      if (recentNotifications.size > 200) {
        var iterator = recentNotifications.keys();
        while (recentNotifications.size > 150) {
          var oldest = iterator.next();
          if (oldest.done) break;
          recentNotifications.delete(oldest.value);
        }
      }
      presentNotification(describeEvent(event, t), settings);
    }

    function sendTestNotification(t) {
      var settings = getSettings();
      presentNotification({
        kind: 'test',
        title: t('testTitle'),
        lines: [t('testBody')],
        preview: '',
        sessionId: '',
        accent: '#5b8cff',
      }, settings);
    }

    /* ---------------------------------------------------------------------
     * Locale
     * ------------------------------------------------------------------- */

    var zh = {
      'nav': '任务通知',
      'title': '任务通知',
      'lead': '在对话任务结束、后台任务结束或任务失败时，在 DSH 窗口内提醒你。',
      'enabled': '启用通知',
      'enabledHint': '总开关；关闭后不弹出窗口内提醒，也不发出提示音。',
      'turnMode': '对话任务提醒时机',
      'turnModeHint': '默认仅在 DSH 窗口不在前台时提醒；也可以始终提醒。',
      'turnOff': '关闭',
      'turnUnfocused': '仅后台（窗口不在前台）',
      'turnAlways': '始终提醒',
      'job': '后台任务完成',
      'jobHint': '命令、子代理等后台作业结束时提醒（窗口在前台也会显示）。',
      'jobUnavailable': '当前 DSH 版本未提供后台任务服务，此开关暂时不会触发。',
      'failure': '失败时提醒',
      'failureHint': '对话任务报错（仅限已打开或保留的会话），或后台任务失败 / 被终止时提醒。',
      'channels': '提醒方式',
      'toast': '窗口内提醒',
      'toastHint': '在 DSH 窗口右下角显示一条简短提醒。',
      'test': '发送测试提醒',
      'reset': '恢复默认',
      'sound': '提示音',
      'soundHint': '提示音由 Web Audio 合成，不依赖外部音频文件。',
      'soundChime': '默认双音',
      'soundClassic': '经典三音',
      'soundNone': '静音',
      'volume': '音量',
      'previewSound': '试听',
      'behavior': '行为',
      'toastSeconds': '页面提醒停留时间',
      'openOnClick': '点击通知时打开对应会话',
      'openOnClickHint': '会切换到发起该任务的会话。',
      'openUnavailable': '当前版本未提供会话导航服务，点击通知无法自动跳转。',
      'quiet': '免打扰时段',
      'quietHint': '该时段内不发送任何提醒；支持跨零点，例如 23:00 到 07:00。',
      'quietFrom': '开始',
      'quietTo': '结束',
      'saved': '设置立即生效并保存在本机。',
      'event.turn': '任务已完成',
      'event.turnEnded': '任务已结束',
      'event.unknownError': '未提供错误详情',
      'event.jobCompleted': '后台任务已完成',
      'event.jobFailed': '后台任务失败',
      'event.jobKilled': '后台任务已终止',
      'event.failure': '任务失败',
      'testTitle': '测试提醒',
      'testBody': '这是一条来自 DSH Notice 的测试通知。',
      'toast.region': '任务提醒',
      'toast.close': '关闭提醒',
      'toast.open': '打开会话',
    };

    var en = {
      'nav': 'Task notifications',
      'title': 'Task notifications',
      'lead': 'Get reminded inside the DSH window when a turn ends, a background task ends, or a task fails.',
      'enabled': 'Enable notifications',
      'enabledHint': 'Master switch. When off, no in-window reminder or sound is sent.',
      'turnMode': 'Turn notification timing',
      'turnModeHint': 'By default notifications fire only while the DSH window is in the background.',
      'turnOff': 'Off',
      'turnUnfocused': 'Background only (window unfocused)',
      'turnAlways': 'Always',
      'job': 'Background job finished',
      'jobHint': 'Remind when a command, subagent, or other background job settles (even while focused).',
      'jobUnavailable': 'This DSH version does not expose a background job service; this switch cannot fire yet.',
      'failure': 'Failure',
      'failureHint': 'Remind when a turn errors (open or retained sessions only) or a background job fails or is terminated.',
      'channels': 'Channels',
      'toast': 'In-window reminder',
      'toastHint': 'Shows a short reminder in the corner of the DSH window.',
      'test': 'Send test notification',
      'reset': 'Reset to defaults',
      'sound': 'Sound',
      'soundHint': 'Tones are synthesized with Web Audio; no external audio file is needed.',
      'soundChime': 'Default two-tone',
      'soundClassic': 'Classic three-tone',
      'soundNone': 'Silent',
      'volume': 'Volume',
      'previewSound': 'Preview',
      'behavior': 'Behavior',
      'toastSeconds': 'Toast duration',
      'openOnClick': 'Open the session when a notification is clicked',
      'openOnClickHint': 'Switches to the session that started the task.',
      'openUnavailable': 'This version does not expose session navigation; clicking cannot open the session.',
      'quiet': 'Quiet hours',
      'quietHint': 'No reminders during this period. Ranges crossing midnight (for example 23:00 to 07:00) are supported.',
      'quietFrom': 'From',
      'quietTo': 'To',
      'saved': 'Changes apply immediately and are stored on this machine.',
      'event.turn': 'Task finished',
      'event.turnEnded': 'Turn ended',
      'event.unknownError': 'No error details provided',
      'event.jobCompleted': 'Background job finished',
      'event.jobFailed': 'Background job failed',
      'event.jobKilled': 'Background job terminated',
      'event.failure': 'Task failed',
      'testTitle': 'Test notification',
      'testBody': 'This is a test notification from DSH Notice.',
      'toast.region': 'Task notifications',
      'toast.close': 'Dismiss notification',
      'toast.open': 'Open session',
    };

    /* ---------------------------------------------------------------------
     * Settings UI
     * ------------------------------------------------------------------- */

    function useSettings() {
      var pair = React.useState(getSettings);
      var settings = pair[0];
      var setSettings = pair[1];
      React.useEffect(function () {
        return subscribeSettings(function () {
          setSettings(getSettings());
        });
      }, []);
      return settings;
    }

    function ToggleRow(props) {
      return h('label', {
        style: Object.assign({}, styles.row, props.disabled ? styles.disabled : {}),
      },
      h('input', {
        type: 'checkbox',
        style: styles.checkbox,
        checked: !!props.checked,
        disabled: !!props.disabled,
        onChange: function (event) {
          props.onChange(event.target.checked);
        },
      }),
      h('span', { style: styles.rowText },
        h('span', { style: styles.label }, props.label),
        props.hint ? h('span', { style: styles.hint }, props.hint) : null
      ));
    }

    function Field(props) {
      return h('div', { style: styles.field },
        h('span', { style: styles.label }, props.label),
        props.hint ? h('span', { style: styles.hint }, props.hint) : null,
        props.children
      );
    }

    function SelectField(props) {
      return h(Field, { label: props.label, hint: props.hint },
        h('select', {
          style: styles.input,
          value: props.value,
          onChange: function (event) {
            props.onChange(event.target.value);
          },
        }, props.options.map(function (option) {
          return h('option', { key: option.value, value: option.value }, option.label);
        })));
    }

    function SettingsPage(props) {
      var t = props.t || function (key) { return zh[key] || en[key] || key; };
      var caps = props.caps || {};
      var settings = useSettings();

      var set = function (key, value) {
        writeSetting(key, value);
      };
      var jobHint = t('jobHint') + (caps.jobs ? '' : ' ' + t('jobUnavailable'));
      var openHint = t('openOnClickHint') + (caps.workspace ? '' : ' ' + t('openUnavailable'));

      return h('section', {
        style: styles.page,
        'data-dsh-notice': 'settings',
      },
      h('h2', { style: styles.title }, t('title')),
      h('p', { style: styles.lead }, t('lead')),

      h(ToggleRow, {
        label: t('enabled'),
        hint: t('enabledHint'),
        checked: settings.enabled,
        onChange: function (value) { set('enabled', value); },
      }),
      h(SelectField, {
        label: t('turnMode'),
        hint: t('turnModeHint'),
        value: settings.turnMode,
        options: [
          { value: 'off', label: t('turnOff') },
          { value: 'unfocused', label: t('turnUnfocused') },
          { value: 'always', label: t('turnAlways') },
        ],
        onChange: function (value) { set('turnMode', value); },
      }),
      h(ToggleRow, {
        label: t('job'),
        hint: jobHint,
        checked: settings.job,
        disabled: !caps.jobs,
        onChange: function (value) { set('job', value); },
      }),
      h(ToggleRow, {
        label: t('failure'),
        hint: t('failureHint'),
        checked: settings.failure,
        onChange: function (value) { set('failure', value); },
      }),

      h('div', { style: styles.sectionTitle }, t('channels')),
      h(ToggleRow, {
        label: t('toast'),
        hint: t('toastHint'),
        checked: settings.toast,
        onChange: function (value) { set('toast', value); },
      }),

      h('div', { style: styles.field },
        h('span', { style: styles.label }, t('sound')),
        h('span', { style: styles.hint }, t('soundHint')),
        h('div', { style: styles.inlineFields, paddingLeft: 0 },
          h('select', {
            style: styles.input,
            value: settings.sound,
            onChange: function (event) { set('sound', event.target.value); },
          },
          h('option', { value: 'chime' }, t('soundChime')),
          h('option', { value: 'classic' }, t('soundClassic')),
          h('option', { value: 'none' }, t('soundNone'))),
          settings.sound !== 'none'
            ? h('button', {
              type: 'button',
              style: styles.button,
              onClick: function () { playSound(settings.sound, settings.volume); },
            }, t('previewSound'))
            : null
        ),
        settings.sound !== 'none'
          ? h('label', { style: styles.inlineField },
            h('span', { style: styles.hint }, t('volume') + ' · ' + Math.round(settings.volume * 100) + '%'),
            h('input', {
              type: 'range',
              style: styles.range,
              min: 0,
              max: 1,
              step: 0.05,
              value: settings.volume,
              onChange: function (event) {
                set('volume', Number(event.target.value));
              },
            }))
          : null
      ),

      h('div', { style: styles.sectionTitle }, t('behavior')),
      h('label', { style: styles.inlineField },
        h('span', { style: styles.label }, t('toastSeconds') + ' · ' + settings.toastSeconds + 's'),
        h('input', {
          type: 'range',
          style: styles.range,
          min: 3,
          max: 15,
          step: 1,
          value: settings.toastSeconds,
          onChange: function (event) {
            set('toastSeconds', Number(event.target.value));
          },
        })),
      h(ToggleRow, {
        label: t('openOnClick'),
        hint: openHint,
        checked: settings.openOnClick,
        disabled: !caps.workspace,
        onChange: function (value) { set('openOnClick', value); },
      }),
      h(ToggleRow, {
        label: t('quiet'),
        hint: t('quietHint'),
        checked: settings.quietEnabled,
        onChange: function (value) { set('quietEnabled', value); },
      }),
      settings.quietEnabled
        ? h('div', { style: styles.inlineFields },
          h('label', { style: styles.inlineField },
            h('span', { style: styles.hint }, t('quietFrom')),
            h('input', {
              type: 'time',
              style: styles.input,
              value: settings.quietFrom,
              onChange: function (event) { set('quietFrom', event.target.value); },
            })),
          h('label', { style: styles.inlineField },
            h('span', { style: styles.hint }, t('quietTo')),
            h('input', {
              type: 'time',
              style: styles.input,
              value: settings.quietTo,
              onChange: function (event) { set('quietTo', event.target.value); },
            })))
        : null,

      h('div', { style: styles.actions },
        h('button', {
          type: 'button',
          style: styles.buttonPrimary,
          onClick: function () { sendTestNotification(t); },
        }, t('test')),
        h('button', {
          type: 'button',
          style: styles.button,
          onClick: resetSettings,
        }, t('reset'))
      ),
      h('div', { style: styles.note }, t('saved'))
      );
    }

    var styles = {
      page: {
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        minWidth: 0,
        maxWidth: '620px',
        paddingBottom: '24px',
      },
      title: {
        margin: 0,
        fontSize: '16px',
        fontWeight: 600,
        color: 'var(--dsw-alias-label-primary, CanvasText)',
      },
      lead: {
        margin: '0 0 4px',
        fontSize: '12px',
        lineHeight: 1.6,
        color: 'var(--dsw-alias-label-secondary, GrayText)',
      },
      sectionTitle: {
        marginTop: '8px',
        paddingTop: '10px',
        borderTop: '1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, .25))',
        fontSize: '12px',
        fontWeight: 600,
        letterSpacing: '.04em',
        textTransform: 'uppercase',
        color: 'var(--dsw-alias-label-secondary, GrayText)',
      },
      row: {
        display: 'flex',
        alignItems: 'flex-start',
        gap: '9px',
        minWidth: 0,
        cursor: 'pointer',
      },
      checkbox: {
        margin: '2px 0 0',
        flexShrink: 0,
      },
      rowText: {
        display: 'flex',
        flexDirection: 'column',
        gap: '2px',
        minWidth: 0,
      },
      label: {
        fontSize: '13px',
        fontWeight: 500,
        color: 'var(--dsw-alias-label-primary, CanvasText)',
      },
      hint: {
        fontSize: '12px',
        lineHeight: 1.5,
        color: 'var(--dsw-alias-label-secondary, GrayText)',
      },
      field: {
        display: 'flex',
        flexDirection: 'column',
        gap: '5px',
        minWidth: 0,
        paddingLeft: '22px',
      },
      input: {
        boxSizing: 'border-box',
        width: '100%',
        maxWidth: '360px',
        padding: '6px 9px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, .35))',
        background: 'var(--dsw-alias-bg-overlay, Canvas)',
        color: 'var(--dsw-alias-label-primary, CanvasText)',
        fontSize: '13px',
      },
      range: {
        width: '260px',
        maxWidth: '100%',
        accentColor: 'var(--dsw-alias-label-primary, CanvasText)',
      },
      inlineFields: {
        display: 'flex',
        alignItems: 'flex-end',
        gap: '10px',
        flexWrap: 'wrap',
        paddingLeft: '22px',
      },
      inlineField: {
        display: 'flex',
        flexDirection: 'column',
        gap: '3px',
        minWidth: 0,
      },
      actions: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        flexWrap: 'wrap',
        marginTop: '4px',
      },
      button: {
        border: '1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, .35))',
        borderRadius: '8px',
        padding: '6px 11px',
        cursor: 'pointer',
        background: 'var(--dsw-alias-bg-overlay, Canvas)',
        color: 'var(--dsw-alias-label-primary, CanvasText)',
        fontSize: '13px',
      },
      buttonPrimary: {
        border: '1px solid var(--dsw-alias-accent, #4f8cff)',
        borderRadius: '8px',
        padding: '6px 11px',
        cursor: 'pointer',
        background: 'var(--dsw-alias-accent, #4f8cff)',
        color: '#fff',
        fontSize: '13px',
      },
      disabled: {
        opacity: 0.55,
        cursor: 'not-allowed',
      },
      note: {
        marginTop: '2px',
        fontSize: '12px',
        color: 'var(--dsw-alias-label-secondary, GrayText)',
      },
    };

    /* ---------------------------------------------------------------------
     * Plugin entry
     * ------------------------------------------------------------------- */

    function apply(ctx) {
      var sessions = ctx && ctx.sessions;
      if (!sessions || !sessions.list || typeof sessions.list.getSnapshot !== 'function') {
        try {
          console.warn('[dsh-notice] sessions service is unavailable');
        } catch (error) {
          /* no-op */
        }
        return;
      }

      var boundT = null;
      safeCall('locale.register', function () {
        ctx.effect(function () {
          return ctx.locale.register(NS, { zh: zh, en: en });
        }, 'dsh-notice: locale');
      });
      boundT = safeCall('locale.bind', function () {
        return ctx.locale.bind(NS);
      }) || null;
      var activeT = function (key) {
        if (typeof boundT === 'function') return boundT(key);
        return zh[key] || en[key] || key;
      };
      translate = activeT;

      /* `jobs` is optional: never read ctx.jobs directly, since an undeclared
       * Cordis service would throw before the capability probe can run. */
      var jobService = safeGet(ctx, 'jobs');
      if (!(jobService
        && typeof jobService.watchRows === 'function'
        && jobService.state
        && typeof jobService.state.getSnapshot === 'function'
        && typeof jobService.state.subscribe === 'function')) {
        jobService = null;
      }
      var workspace = safeGet(ctx, 'uiWorkspace');
      var caps = {
        jobs: !!jobService,
        workspace: !!(workspace && typeof workspace.openSession === 'function'),
      };

      sessionOpener = function (sessionId) {
        var target = safeGet(ctx, 'uiWorkspace') || workspace;
        if (!target || typeof target.openSession !== 'function') return false;
        try {
          target.openSession(sessionId);
          return true;
        } catch (error) {
          safeCall('uiWorkspace.openSession', function () {
            throw error;
          });
          return false;
        }
      };

      safeCall('slots:settings.section', function () {
        ctx.slots.inject('settings.section', function () {
          return ctx.slots.register({
            name: 'settings.section',
            id: NS,
            order: 46,
            label: function () { return activeT('nav'); },
            locale: NS,
            inject: function () { return { t: activeT, caps: caps }; },
          }, SettingsPage);
        });
      });

      ctx.effect(function () {
        return installAudioUnlock();
      }, 'dsh-notice: audio');

      var jobWatchers = new Map();
      var turnWatchers = new Map();
      var previousView = null;
      var initialized = false;
      var reconciling = false;
      var queued = false;

      var titleFor = function (id) {
        try {
          var current = sessions.list.getSnapshot();
          var row = current && current.byId ? current.byId[id] : null;
          if (row && typeof row.displayTitle === 'string' && row.displayTitle.trim() !== '') {
            return row.displayTitle.trim();
          }
        } catch (error) {
          /* no-op */
        }
        return id;
      };

      var settleTurn = function (id, record) {
        var settings = getSettings();
        var title = titleFor(id);
        if (record.kind === 'completed') {
          dispatchEvent({
            kind: 'turn',
            sessionId: id,
            title: title,
            completed: true,
            turn: record.turn,
          }, settings, activeT);
        } else if (record.kind === 'error') {
          dispatchEvent({
            kind: 'failure',
            sessionId: id,
            title: title,
            message: snippet(record.message || activeT('event.unknownError'), 160),
          }, settings, activeT);
        }
      };

      var releaseTurnWatcher = function (id) {
        var entry = turnWatchers.get(id);
        if (!entry) return;
        turnWatchers.delete(id);
        try {
          if (typeof entry.unsubscribe === 'function') entry.unsubscribe();
        } catch (error) {
          /* no-op */
        }
      };

      var syncTurnWatchers = function (current) {
        var ids = new Set(Object.keys((current && current.byId) || {}));
        Array.from(turnWatchers.keys()).forEach(function (id) {
          if (!ids.has(id)) releaseTurnWatcher(id);
        });
        ids.forEach(function (id) {
          var binding = null;
          try {
            binding = typeof sessions.binding === 'function' ? sessions.binding(id) : null;
          } catch (error) {
            binding = null;
          }
          var source = binding && binding.eventSource;
          var existing = turnWatchers.get(id);
          if (existing && existing.source === source) return;
          if (existing) releaseTurnWatcher(id);
          if (!source || typeof source.getSnapshot !== 'function' || typeof source.subscribe !== 'function') return;
          var onChange = function () {
            var snapshot = null;
            try {
              snapshot = source.getSnapshot();
            } catch (error) {
              return;
            }
            readTurnEnds(snapshot).forEach(function (record) {
              settleTurn(id, record);
            });
          };
          var unsubscribe = null;
          try {
            unsubscribe = source.subscribe(onChange);
          } catch (error) {
            safeCall('session.events.subscribe', function () { throw error; });
            return;
          }
          turnWatchers.set(id, {
            source: source,
            unsubscribe: typeof unsubscribe === 'function' ? unsubscribe : function () {},
          });
        });
      };

      var readJobSnapshot = function () {
        if (!jobService) return null;
        try {
          return jobService.state.getSnapshot();
        } catch (error) {
          return null;
        }
      };

      var syncJobWatchers = function (targets) {
        if (!jobService) return;
        Array.from(jobWatchers.keys()).forEach(function (id) {
          if (targets.has(id)) return;
          var release = jobWatchers.get(id);
          try {
            if (typeof release === 'function') release();
          } catch (error) {
            /* no-op */
          }
          jobWatchers.delete(id);
        });
        targets.forEach(function (id) {
          if (jobWatchers.has(id)) return;
          var stop = null;
          try {
            stop = jobService.watchRows(id);
          } catch (error) {
            safeCall('jobs.watchRows', function () { throw error; });
          }
          var release = typeof stop === 'function'
            ? stop
            : stop && typeof stop.dispose === 'function'
              ? function () { stop.dispose(); }
              : function () {};
          jobWatchers.set(id, release);
        });
      };

      var reconcileOnce = function () {
        var current = sessions.list.getSnapshot();
        if (!current || !current.byId) return;
        var settings = getSettings();
        syncTurnWatchers(current);
        var targets = new Set();
        if (jobService && (settings.job || settings.failure)) {
          Object.keys(current.byId).forEach(function (id) {
            if (current.byId[id] && current.byId[id].running) targets.add(id);
          });
          var beforeJobs = readJobSnapshot();
          var rows = beforeJobs && isObject(beforeJobs.rows) ? beforeJobs.rows : {};
          jobWatchers.forEach(function (_release, id) {
            var list = Array.isArray(rows[id]) ? rows[id] : [];
            var pending = list.some(function (job) {
              return job && !SETTLED[String(job.status)];
            });
            if (pending) targets.add(id);
          });
        }
        syncJobWatchers(targets);
        var jobSnapshot = readJobSnapshot();
        var fresh = sessions.list.getSnapshot();
        if (!fresh || !fresh.byId) fresh = current;
        var next = buildView(fresh, jobSnapshot);
        if (!initialized) {
          previousView = next;
          initialized = true;
          return;
        }
        var events = diffSnapshots(previousView, next);
        previousView = next;
        events.forEach(function (event) {
          if (event.kind === 'turn') {
            if (turnWatchers.has(event.sessionId)) return;
            event.completed = false;
          }
          dispatchEvent(event, settings, activeT);
        });
      };

      var reconcile = function () {
        if (reconciling) {
          queued = true;
          return;
        }
        reconciling = true;
        try {
          reconcileOnce();
        } catch (error) {
          safeCall('reconcile', function () { throw error; });
        } finally {
          reconciling = false;
        }
        if (queued) {
          queued = false;
          reconcile();
        }
      };

      ctx.effect(function () {
        var unsubs = [];
        try {
          unsubs.push(sessions.list.subscribe(reconcile));
        } catch (error) {
          safeCall('sessions.list.subscribe', function () { throw error; });
        }
        if (jobService && jobService.state && typeof jobService.state.subscribe === 'function') {
          try {
            unsubs.push(jobService.state.subscribe(reconcile));
          } catch (error) {
            safeCall('jobs.state.subscribe', function () { throw error; });
          }
        }
        try {
          unsubs.push(subscribeSettings(reconcile));
        } catch (error) {
          /* no-op */
        }
        var onStorage = function (event) {
          if (event && event.key === STORAGE_KEY) reloadSettings();
        };
        try {
          window.addEventListener('storage', onStorage);
        } catch (error) {
          /* no-op */
        }
        reconcile();
        return function () {
          unsubs.forEach(function (unsubscribe) {
            try {
              if (typeof unsubscribe === 'function') unsubscribe();
            } catch (error) {
              /* no-op */
            }
          });
          try {
            window.removeEventListener('storage', onStorage);
          } catch (error) {
            /* no-op */
          }
          jobWatchers.forEach(function (release) {
            try {
              if (typeof release === 'function') release();
            } catch (error) {
              /* no-op */
            }
          });
          jobWatchers.clear();
          Array.from(turnWatchers.keys()).forEach(releaseTurnWatcher);
          turnWatchers.clear();
          previousView = null;
          initialized = false;
          removeToastHost();
          releaseAudio();
          translate = baseTranslate;
          sessionOpener = null;
        };
      }, 'dsh-notice: watchers');
    }

    exports.name = 'dsh-notice';
    exports.inject = ['locale', 'slots', 'sessions'];
    exports.apply = apply;
    exports.__test = {
      DEFAULTS: DEFAULTS,
      STORAGE_KEY: STORAGE_KEY,
      sanitizeSettings: sanitizeSettings,
      getSettings: getSettings,
      writeSetting: writeSetting,
      resetSettings: resetSettings,
      buildView: buildView,
      diffSnapshots: diffSnapshots,
      describeEvent: describeEvent,
      eventKey: eventKey,
      errorText: errorText,
      turnEndRecord: turnEndRecord,
      readTurnEnds: readTurnEnds,
      inQuietHours: inQuietHours,
      snippet: snippet,
      zh: zh,
      en: en,
    };
    return module.exports;
  },
});
