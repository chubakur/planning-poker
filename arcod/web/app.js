(function () {
  'use strict';

  var DECKS = [
    { id: 'fibonacci', name: 'Фибоначчи', cards: ['0', '1', '2', '3', '5', '8', '13', '21', '34', '55', '?', '☕'] },
    { id: 'modified', name: 'Mod. Fibonacci', cards: ['0', '½', '1', '2', '3', '5', '8', '13', '20', '40', '100', '?'] },
    { id: 'sequential', name: 'Последовательные', cards: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'] },
    { id: 'tshirt', name: 'T-shirt', cards: ['XS', 'S', 'M', 'L', 'XL', 'XXL', '?'] },
    { id: 'powers', name: 'Степени 2', cards: ['1', '2', '4', '8', '16', '32', '64'] }
  ];

  function $(sel) { return document.querySelector(sel); }
  function esc(value) {
    return String(value == null ? '' : value)
      .split('&').join('&amp;')
      .split('<').join('&lt;')
      .split('>').join('&gt;')
      .split('"').join('&quot;');
  }
  function toast(message) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.className = 'toast show';
    clearTimeout(el._timer);
    el._timer = setTimeout(function () { el.className = 'toast'; }, 2200);
  }
  function api(method, path, body) {
    var opts = { method: method, headers: {} };
    if (body !== undefined && body !== null) {
      opts.headers['content-type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(path, opts).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        if (text) {
          try { data = JSON.parse(text); } catch (error) { data = text; }
        }
        if (!response.ok) {
          var message = '';
          if (data && typeof data === 'object') {
            message = data.error || data.message || '';
            if (message && typeof message === 'object') message = message.code || message.message || JSON.stringify(message);
          } else if (typeof data === 'string') {
            message = data;
          }
          var err = new Error(String(message || ('HTTP ' + response.status)));
          err.status = response.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }
  function errorText(err) {
    if (!err) return 'Что-то пошло не так';
    if (err.status === 404) return 'Комната не найдена или её срок истёк';
    if (err.status === 403) return 'Нет доступа — возможно, ссылка или сессия устарели';
    if (String(err.message) === 'Invalid') return 'Проверьте введённые данные';
    return String(err.message || 'Что-то пошло не так');
  }

  function sessionKey(id) { return 'pp:session:' + id; }
  function saveSession(id, session) {
    try { localStorage.setItem(sessionKey(id), JSON.stringify(session)); } catch (error) { /* ignore */ }
  }
  function loadSession(id) {
    try {
      var raw = localStorage.getItem(sessionKey(id));
      return raw ? JSON.parse(raw) : null;
    } catch (error) { return null; }
  }
  function clearSession(id) {
    try { localStorage.removeItem(sessionKey(id)); } catch (error) { /* ignore */ }
  }

  var App = {
    view: 'loading',
    roomId: null,
    session: null,
    info: null,
    state: null,
    selectedDeck: 'fibonacci',
    landingName: '',
    landingTopic: '',
    joinName: '',
    topicDraft: '',
    topicTouched: false,
    busy: false,
    error: '',
    ws: null,
    wsConnected: false,
    wsRetry: 1000,
    wsTimer: null,
    pollTimer: null
  };

  function roomFromHash() {
    var hash = String(location.hash || '');
    if (hash.charAt(0) === '#') hash = hash.slice(1);
    if (!hash) return null;
    var parts = hash.split('&');
    for (var i = 0; i < parts.length; i += 1) {
      var pair = parts[i].split('=');
      if (pair[0] === 'room') {
        try { return decodeURIComponent(pair.slice(1).join('=')); } catch (error) { return null; }
      }
    }
    return null;
  }
  function roomLink(id) {
    return location.origin + location.pathname + '#room=' + encodeURIComponent(id);
  }

  function cleanupRoom() {
    if (App.wsTimer) { clearTimeout(App.wsTimer); App.wsTimer = null; }
    if (App.pollTimer) { clearInterval(App.pollTimer); App.pollTimer = null; }
    if (App.ws) {
      var old = App.ws;
      App.ws = null;
      old.onopen = null;
      old.onmessage = null;
      old.onclose = null;
      old.onerror = null;
      try { old.close(); } catch (error) { /* ignore */ }
    }
    App.wsConnected = false;
  }
  function stopPolling() {
    if (App.pollTimer) { clearInterval(App.pollTimer); App.pollTimer = null; }
  }
  function startPolling() {
    if (App.pollTimer) return;
    App.pollTimer = setInterval(function () {
      if (App.roomId && App.session) loadState();
    }, 3000);
  }

  function route() {
    cleanupRoom();
    var id = roomFromHash();
    App.roomId = id;
    App.info = null;
    App.state = null;
    App.error = '';
    App.joinName = '';
    App.topicDraft = '';
    App.topicTouched = false;
    App.session = null;
    if (!id) {
      App.view = 'landing';
      render();
      return;
    }
    var session = loadSession(id);
    if (session && session.token) {
      App.session = session;
      App.view = 'room';
      render();
      loadState();
      connectWS(id);
    } else {
      App.view = 'join';
      render();
      loadInfo(id);
    }
  }

  function loadInfo(id) {
    api('GET', '/v1/rooms/' + encodeURIComponent(id)).then(function (info) {
      if (App.roomId !== id) return;
      App.info = info;
      App.view = 'join';
      render();
    }).catch(function (err) {
      if (App.roomId !== id) return;
      if (err.status === 404) {
        App.view = 'missing';
        App.error = 'Комната не найдена или срок её жизни истёк.';
      } else {
        App.view = 'error';
        App.error = errorText(err);
      }
      render();
    });
  }

  function loadState() {
    if (!App.session || !App.roomId) return Promise.resolve(null);
    var id = App.roomId;
    var token = App.session.token;
    return api('GET', '/v1/rooms/' + encodeURIComponent(id) + '/state?token=' + encodeURIComponent(token))
      .then(function (state) {
        if (App.roomId !== id) return null;
        var previous = App.state;
        App.state = state;
        if (!previous || previous.round !== state.round) {
          App.topicDraft = state.topic || '';
          App.topicTouched = false;
        }
        render();
        return state;
      })
      .catch(function (err) {
        if (App.roomId !== id) return null;
        if (err.status === 403 || err.status === 404) {
          cleanupRoom();
          clearSession(id);
          App.session = null;
          App.state = null;
          App.view = 'join';
          render();
          loadInfo(id);
        } else {
          toast('Не удалось обновить состояние');
        }
        return null;
      });
  }

  function connectWS(id) {
    cleanupRoom();
    if (typeof WebSocket === 'undefined') {
      startPolling();
      return;
    }
    var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    var socket;
    try {
      socket = new WebSocket(proto + location.host + '/ws?topic=' + encodeURIComponent('room:' + id));
    } catch (error) {
      startPolling();
      return;
    }
    App.ws = socket;
    socket.onopen = function () {
      if (App.ws !== socket) return;
      App.wsConnected = true;
      App.wsRetry = 1000;
      stopPolling();
      render();
      loadState();
    };
    socket.onmessage = function (event) {
      if (App.ws !== socket) return;
      try {
        var message = JSON.parse(event.data);
        if (message && message.type === 'changed') loadState();
      } catch (error) { /* ignore */ }
    };
    socket.onclose = function () {
      if (App.ws !== socket) return;
      App.ws = null;
      App.wsConnected = false;
      render();
      startPolling();
      var delay = App.wsRetry;
      App.wsRetry = Math.min(App.wsRetry * 2, 10000);
      App.wsTimer = setTimeout(function () {
        if (App.roomId === id && App.session) connectWS(id);
      }, delay);
    };
    socket.onerror = function () {
      try { socket.close(); } catch (error) { /* ignore */ }
    };
  }

  function createRoom() {
    if (App.busy) return;
    var name = String(App.landingName || '').trim();
    if (!name) {
      toast('Введите имя');
      var input = $('#landing-name');
      if (input) input.focus();
      return;
    }
    App.busy = true;
    render();
    api('POST', '/v1/rooms', {
      name: name,
      deck: App.selectedDeck,
      topic: String(App.landingTopic || '').trim()
    }).then(function (created) {
      App.busy = false;
      var session = { token: created.hostToken, memberId: created.memberId, name: created.name };
      saveSession(created.id, session);
      App.session = session;
      App.state = null;
      App.roomId = created.id;
      App.topicDraft = created.topic || '';
      App.view = 'room';
      location.hash = 'room=' + encodeURIComponent(created.id);
      // If the hash was already the same, hashchange will not fire.
      if (roomFromHash() !== created.id) route();
      else { render(); loadState(); connectWS(created.id); }
    }).catch(function (err) {
      App.busy = false;
      toast(errorText(err));
      render();
    });
  }

  function joinRoom() {
    if (App.busy || !App.roomId) return;
    var name = String(App.joinName || '').trim();
    if (!name) {
      toast('Введите имя');
      var input = $('#join-name');
      if (input) input.focus();
      return;
    }
    App.busy = true;
    render();
    var id = App.roomId;
    api('POST', '/v1/rooms/' + encodeURIComponent(id) + '/join', { name: name }).then(function (joined) {
      App.busy = false;
      var session = { token: joined.token, memberId: joined.memberId, name: joined.name };
      saveSession(id, session);
      App.session = session;
      App.view = 'room';
      render();
      loadState();
      connectWS(id);
    }).catch(function (err) {
      App.busy = false;
      toast(errorText(err));
      render();
    });
  }

  function sendVote(card) {
    if (App.busy || !App.state || !App.session || App.state.phase !== 'voting') return;
    App.busy = true;
    render();
    var id = App.roomId;
    api('POST', '/v1/rooms/' + encodeURIComponent(id) + '/vote', { token: App.session.token, card: card })
      .then(function () { App.busy = false; return loadState(); })
      .catch(function (err) { App.busy = false; toast(errorText(err)); render(); });
  }

  function revealCards() {
    if (App.busy || !App.state || !App.session || !App.state.isHost) return;
    App.busy = true;
    render();
    var id = App.roomId;
    api('POST', '/v1/rooms/' + encodeURIComponent(id) + '/reveal', { token: App.session.token })
      .then(function () { App.busy = false; return loadState(); })
      .catch(function (err) { App.busy = false; toast(errorText(err)); render(); });
  }

  function startRound() {
    if (App.busy || !App.state || !App.session || !App.state.isHost) return;
    App.busy = true;
    render();
    var id = App.roomId;
    api('POST', '/v1/rooms/' + encodeURIComponent(id) + '/start', {
      token: App.session.token,
      topic: String(App.topicDraft || '').trim()
    }).then(function () {
      App.busy = false;
      App.topicTouched = false;
      return loadState();
    }).catch(function (err) {
      App.busy = false;
      toast(errorText(err));
      render();
    });
  }

  function copyLink() {
    if (!App.roomId) return;
    var link = roomLink(App.roomId);
    function fallback() {
      var area = document.createElement('textarea');
      area.value = link;
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy'); toast('Ссылка скопирована'); }
      catch (error) { toast('Не удалось скопировать'); }
      document.body.removeChild(area);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(function () { toast('Ссылка скопирована'); }, fallback);
    } else {
      fallback();
    }
  }

  function leaveRoom() {
    if (App.roomId) clearSession(App.roomId);
    cleanupRoom();
    App.session = null;
    App.state = null;
    App.info = null;
    App.roomId = null;
    location.hash = '';
    route();
  }

  function parseCard(card) {
    var value = String(card == null ? '' : card).replace(',', '.');
    if (value === '½') return 0.5;
    if (value === '?' || value === '☕') return NaN;
    if (value === '') return NaN;
    return Number(value);
  }
  function formatNumber(value) {
    if (!isFinite(value)) return '—';
    return String(Math.round(value * 100) / 100);
  }
  function analysis(state) {
    var cards = [];
    state.participants.forEach(function (person) {
      if (person.card !== null && person.card !== undefined) cards.push(String(person.card));
    });
    var numeric = [];
    cards.forEach(function (card) {
      var value = parseCard(card);
      if (isFinite(value)) numeric.push(value);
    });
    var average = null;
    var min = null;
    var max = null;
    if (numeric.length) {
      average = numeric.reduce(function (sum, value) { return sum + value; }, 0) / numeric.length;
      min = Math.min.apply(null, numeric);
      max = Math.max.apply(null, numeric);
    }
    var consensus = 'нет оценок';
    if (cards.length === 1) consensus = 'одна оценка';
    else if (cards.length > 1) {
      var same = cards.every(function (card) { return card === cards[0]; });
      consensus = same ? 'единогласно' : 'есть расхождения';
    }
    var counts = {};
    cards.forEach(function (card) { counts[card] = (counts[card] || 0) + 1; });
    var distribution = [];
    (state.cards || []).forEach(function (card) {
      if (counts[card]) distribution.push({ card: card, count: counts[card] });
    });
    return { average: average, min: min, max: max, consensus: consensus, distribution: distribution };
  }

  function topbar(connection) {
    return '<div class="topbar"><div class="brand"><div class="logo">🃏</div>Planning Poker</div>' +
      '<div class="row">' + (connection || '') + '<button type="button" class="ghost small-btn" data-act="leave">Выйти</button></div></div>';
  }
  function footer() {
    return '<footer>Arcod · kv + websocket · без авторизации</footer>';
  }

  function viewLanding() {
    var decks = DECKS.map(function (deck) {
      var mini = deck.cards.slice(0, 10).map(function (card) { return '<span>' + esc(card) + '</span>'; }).join('');
      if (deck.cards.length > 10) mini += '<span>…</span>';
      return '<button type="button" class="deck ' + (App.selectedDeck === deck.id ? 'sel' : '') +
        '" data-act="deck" data-deck="' + esc(deck.id) + '"><div class="nm">' + esc(deck.name) +
        '</div><div class="mini">' + mini + '</div></button>';
    }).join('');
    return '<div class="hero"><h1>Planning Poker</h1>' +
      '<p>Оценка задач без лишней суеты: создайте комнату, отправьте ссылку команде, проголосуйте и вскройте карты.</p></div>' +
      '<div class="card grid" style="max-width:780px;margin:18px auto 0">' +
      '<div><label for="landing-name">Ваше имя</label>' +
      '<input id="landing-name" type="text" maxlength="40" placeholder="Например, Аня" autocomplete="off" value="' + esc(App.landingName) + '"></div>' +
      '<div><label>Колода</label><div class="decks">' + decks + '</div></div>' +
      '<div><label for="landing-topic">Первая задача <span class="muted">(необязательно)</span></label>' +
      '<input id="landing-topic" type="text" maxlength="240" placeholder="Например, Оценка входа в личный кабинет" autocomplete="off" value="' + esc(App.landingTopic) + '"></div>' +
      '<div class="row"><button type="button" class="primary big" data-act="create"' + (App.busy ? ' disabled' : '') + '>Создать комнату</button>' +
      '<span class="muted small">Ссылка для участников появится сразу</span></div>' +
      '</div>' + footer();
  }

  function viewJoin() {
    if (!App.info) {
      return topbar() + '<div class="center"><div style="text-align:center"><div class="spin"></div><div class="muted">Открываем комнату…</div></div></div>';
    }
    var info = App.info;
    var detail = info.topic ? 'Задача: ' + esc(info.topic) : 'Укажите имя, чтобы присоединиться к голосованию.';
    return topbar() + '<div class="card grid" style="max-width:540px;margin:30px auto 0">' +
      '<div class="row"><span class="chip">🃏 ' + esc(info.deckName) + '</span><span class="chip">Раунд ' + info.round + '</span><span class="chip">Участников: ' + info.participants + '</span></div>' +
      '<h2>Войти в комнату</h2>' +
      '<p class="muted small" style="margin:0">' + detail + '</p>' +
      '<div><label for="join-name">Ваше имя</label><input id="join-name" type="text" maxlength="40" placeholder="Например, Борис" autocomplete="off" value="' + esc(App.joinName) + '"></div>' +
      '<div class="row"><button type="button" class="primary big" data-act="join"' + (App.busy ? ' disabled' : '') + '>Войти</button>' +
      '<button type="button" class="ghost" data-act="home">На главную</button></div>' +
      '</div>' + footer();
  }

  function viewRoom() {
    var state = App.state;
    if (!state) {
      return topbar() + '<div class="center"><div style="text-align:center"><div class="spin"></div><div class="muted">Загружаем комнату…</div></div></div>';
    }
    var connection = App.wsConnected
      ? '<span class="chip"><span class="dot on"></span>live</span>'
      : '<span class="chip"><span class="dot off"></span>переподключение</span>';
    var phaseTag = state.phase === 'voting'
      ? '<span class="tag vote">голосование</span>'
      : '<span class="tag rev">карты вскрыты</span>';
    var topic = state.topic ? state.topic : 'Задача #' + state.round;
    var controls = '';
    if (state.isHost) {
      if (state.phase === 'voting') {
        controls = '<div class="row" style="margin-top:14px"><button type="button" class="primary big" data-act="reveal"' + (App.busy ? ' disabled' : '') + '>🃏 Вскрыть карты</button>' +
          '<span class="muted small">Карты откроются для всех участников</span></div>' +
          '<div class="divider"></div><label for="topic-input">Следующая задача / сброс голосов</label>' +
          '<div class="row"><input id="topic-input" type="text" maxlength="240" placeholder="Тема новой задачи" autocomplete="off" value="' + esc(App.topicDraft) + '" style="flex:1;min-width:220px">' +
          '<button type="button" class="ghost" data-act="start"' + (App.busy ? ' disabled' : '') + '>Новый раунд</button></div>';
      } else {
        controls = '<div class="divider"></div><label for="topic-input">Следующая задача</label>' +
          '<div class="row"><input id="topic-input" type="text" maxlength="240" placeholder="Тема новой задачи" autocomplete="off" value="' + esc(App.topicDraft) + '" style="flex:1;min-width:220px">' +
          '<button type="button" class="primary" data-act="start"' + (App.busy ? ' disabled' : '') + '>Начать новый раунд</button></div>';
      }
    } else {
      controls = '<div class="row" style="margin-top:10px"><span class="muted small">' +
        (state.phase === 'voting' ? 'Выберите карту — остальные увидят только, что вы проголосовали.' : 'Хост может начать следующий раунд.') +
        '</span></div>';
    }

    var votedCount = state.participants.filter(function (person) { return person.voted; }).length;
    var total = state.participants.length;
    var people = state.participants.map(function (person) {
      var sub = [];
      if (person.isHost) sub.push('ведущий');
      if (person.isMe) sub.push('вы');
      if (state.phase === 'revealed' && (person.card === null || person.card === undefined)) sub.push('без оценки');
      var right = '';
      if (state.phase === 'revealed') {
        right = '<div class="reveal">' + esc(person.card == null ? '—' : person.card) + '</div>';
      } else if (person.isMe && person.card != null) {
        right = '<div class="reveal">' + esc(person.card) + '</div>';
      } else if (person.voted) {
        right = '<span class="badge ok">✓ готов</span>';
      } else {
        right = '<span class="badge">выбирает…</span>';
      }
      return '<div class="person' + (person.isMe ? ' me' : '') + '"><div class="av">' +
        esc(String(person.name || '?').charAt(0).toUpperCase()) + '</div><div class="meta"><div class="nm">' +
        esc(person.name) + '</div><div class="sub">' + esc(sub.join(' · ')) + '</div></div>' + right + '</div>';
    }).join('');

    var cards = state.cards.map(function (card) {
      var selected = state.myCard === card;
      var disabled = state.phase !== 'voting' || App.busy;
      return '<button type="button" class="pcard' + (selected ? ' sel' : '') + (disabled && !selected ? ' dis' : '') +
        '" data-act="vote" data-card="' + esc(card) + '"' + (disabled ? ' disabled' : '') + '>' + esc(card) + '</button>';
    }).join('');

    var stats = '';
    if (state.phase === 'revealed') {
      var analyzed = analysis(state);
      var dist = analyzed.distribution.map(function (item) {
        return '<div class="d">' + esc(item.card) + '<span>× ' + item.count + '</span></div>';
      }).join('');
      stats = '<div class="card" style="margin-top:16px"><div class="spread"><h2>Результат раунда</h2><span class="chip">' +
        esc(analyzed.consensus) + '</span></div><div class="stat" style="margin-top:12px">' +
        '<div class="box"><div class="v">' + formatNumber(analyzed.average) + '</div><div class="k">среднее</div></div>' +
        '<div class="box"><div class="v">' + formatNumber(analyzed.min) + '</div><div class="k">минимум</div></div>' +
        '<div class="box"><div class="v">' + formatNumber(analyzed.max) + '</div><div class="k">максимум</div></div>' +
        '<div class="box"><div class="v">' + votedCount + ' / ' + total + '</div><div class="k">проголосовали</div></div>' +
        '</div>' + (dist ? '<div class="dist" style="margin-top:12px">' + dist + '</div>' : '') + '</div>';
    }

    return topbar(connection) +
      '<div class="card" style="margin-bottom:16px"><div class="spread" style="align-items:flex-end">' +
      '<div style="flex:1;min-width:240px"><label>Ссылка для участников</label>' +
      '<div class="linkbox"><input id="room-link" type="text" readonly value="' + esc(roomLink(state.id)) + '"></div></div>' +
      '<button type="button" class="primary" data-act="copy">Скопировать</button></div></div>' +
      '<div class="card" style="margin-bottom:16px"><div class="spread"><div><div class="row"><span class="chip">🃏 ' +
      esc(state.deckName) + '</span><span class="chip">Раунд ' + state.round + '</span>' + phaseTag + '</div>' +
      '<div class="topic-title">' + esc(topic) + '</div></div></div>' + controls + '</div>' +
      '<div class="card" style="margin-bottom:16px"><div class="spread" style="margin-bottom:12px"><h2 style="margin:0">Участники (' + total + ')</h2>' +
      '<span class="muted small">Проголосовали: ' + votedCount + ' из ' + total + '</span></div>' +
      '<div class="people">' + people + '</div></div>' +
      '<div class="card"><div class="spread" style="margin-bottom:12px"><h2 style="margin:0">Ваша карта</h2>' +
      '<span class="muted small">' + (state.phase === 'voting' ? 'Нажмите на карту, чтобы проголосовать' : 'Голосование завершено') + '</span></div>' +
      '<div class="cards">' + cards + '</div></div>' + stats + footer();
  }

  function viewError() {
    var title = App.view === 'missing' ? 'Комната не найдена' : 'Не удалось открыть комнату';
    return topbar() + '<div class="card errorbox grid" style="max-width:520px;margin:40px auto 0">' +
      '<h2>' + esc(title) + '</h2><p class="muted" style="margin:0">' + esc(App.error || 'Попробуйте ещё раз.') + '</p>' +
      '<div class="row"><button type="button" class="primary" data-act="home">На главную</button></div></div>' + footer();
  }

  function render() {
    var active = document.activeElement;
    var activeId = active && active.id ? active.id : null;
    var selection = null;
    try { if (activeId && active.selectionStart != null) selection = [active.selectionStart, active.selectionEnd]; } catch (error) { selection = null; }
    var html = '';
    if (App.view === 'landing') html = viewLanding();
    else if (App.view === 'join') html = viewJoin();
    else if (App.view === 'room') html = viewRoom();
    else if (App.view === 'missing' || App.view === 'error') html = viewError();
    else html = '<div class="center"><div style="text-align:center"><div class="spin"></div><div class="muted">Загрузка…</div></div></div>';
    var root = $('#app');
    if (!root) return;
    root.innerHTML = html;
    if (activeId) {
      var next = document.getElementById(activeId);
      if (next && next.focus && !next.disabled) {
        next.focus();
        if (selection && next.setSelectionRange) {
          try { next.setSelectionRange(selection[0], selection[1]); } catch (error) { /* ignore */ }
        }
      }
    }
  }

  document.addEventListener('click', function (event) {
    var target = event.target.closest ? event.target.closest('[data-act]') : null;
    if (!target) return;
    var act = target.getAttribute('data-act');
    if (act === 'deck') {
      App.selectedDeck = target.getAttribute('data-deck');
      render();
    } else if (act === 'create') {
      createRoom();
    } else if (act === 'join') {
      joinRoom();
    } else if (act === 'home') {
      leaveRoom();
    } else if (act === 'leave') {
      leaveRoom();
    } else if (act === 'copy') {
      copyLink();
    } else if (act === 'vote') {
      sendVote(target.getAttribute('data-card'));
    } else if (act === 'reveal') {
      revealCards();
    } else if (act === 'start') {
      startRound();
    }
  });

  document.addEventListener('input', function (event) {
    var target = event.target;
    if (!target || !target.id) return;
    if (target.id === 'landing-name') App.landingName = target.value;
    else if (target.id === 'landing-topic') App.landingTopic = target.value;
    else if (target.id === 'join-name') App.joinName = target.value;
    else if (target.id === 'topic-input') { App.topicDraft = target.value; App.topicTouched = true; }
  });

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter') return;
    var target = event.target;
    if (!target || !target.id) return;
    if (target.id === 'landing-name' || target.id === 'landing-topic') {
      event.preventDefault();
      createRoom();
    } else if (target.id === 'join-name') {
      event.preventDefault();
      joinRoom();
    } else if (target.id === 'topic-input') {
      event.preventDefault();
      startRound();
    }
  });

  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', cleanupRoom);
  route();
})();
