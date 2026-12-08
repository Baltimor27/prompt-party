const $ = id => document.getElementById(id);
const original = '/assets/original.jpg';
const defaultWords = ['кот', 'ёлка', 'колпак', 'диско-шар', 'рыжий'];
const penaltyPerWord = 15;
const starterCards = [
  { id: 'cat', name: 'Кот у ёлки', target: original, words: defaultWords },
  { id: 'penguin', name: 'Пингвин за рулём', target: '/assets/penguin.jpg', words: ['пингвин', 'автобус', 'шарф', 'снег', 'водитель'] },
  { id: 'snowman', name: 'Снеговик на кухне', target: '/assets/snowman.jpg', words: ['снеговик', 'кухня', 'блины', 'сковорода', 'морковь'] },
  { id: 'rocket', name: 'Мандариновая ракета', target: '/assets/rocket.jpg', words: ['мандарин', 'ракета', 'космос', 'луна', 'звезда'] },
  { id: 'raccoon', name: 'Енот в сугробе', target: '/assets/raccoon.jpg', words: ['енот', 'лыжи', 'снег', 'подарок', 'шапка'] },
];
const demoText = 'Реалистичный горизонтальный снимок. На бордовом фоне сидит полосатый усатый зверёк с золотым конусом на голове. Слева от него хвойное деревце с огоньками, справа серебристая сфера из зеркалец. Под ними узорчатый ковёр.';
const demoRound = {
  target: original,
  words: defaultWords,
  generated: '/assets/demo.jpg',
  transcript: demoText,
  prompt: demoText,
  violations: [],
  evaluation: {
    score: 91,
    scene: 94,
    layout: 91,
    appearance: 78,
    verdict: 'Совпали сюжет и расположение объектов. В результате кот серо-коричневый, шар крупнее, а у ёлки меньше украшений.',
  },
};

const initialState = {
  cards: starterCards,
  dealtCardIds: [],
  duration: 20,
  audioApp: null,
  zeroWhenAllWords: true,
  players: [],
  playerId: '',
  attempts: [],
  round: null,
};
const stages = {
  ready: ['До старта', 'Ждём описание', 'После хода здесь появится картинка ИИ'],
  arming: ['Микрофон', 'Включаем микрофон', 'Разрешите запись в браузере'],
  'arming-app': ['Источник звука', 'Подключаем приложение', 'При первом запуске macOS может попросить разрешение'],
  dealing: ['Подготовка', 'Готовим карточку', 'Картинка откроется вместе с таймером'],
  resetting: ['Подготовка', 'Завершаем ход', 'Следующая карточка откроется на старте'],
  recording: ['Идёт запись', 'Записываем описание', 'Можно закончить ход досрочно'],
  typing: ['Ответ текстом', 'Ждём описание', 'Время на ответ идёт'],
  transcribing: ['Обработка', 'Распознаём речь', 'Готовим расшифровку записи'],
  preparing: ['Обработка', 'Готовим промпт', ''],
  generating: ['Обработка', 'Рисуем картинку', ''],
  judging: ['Сравнение', 'Сравниваем картинки', 'Оцениваем сюжет, композицию и внешний вид'],
  failed: ['Пауза', 'Шаг прерван', 'Можно повторить или начать новый ход'],
  scored: ['Готово', '', ''],
  demo: ['Пример хода', '', ''],
};
const processingStages = ['transcribing', 'preparing', 'generating', 'judging', 'scored'];

let state = structuredClone(initialState);
let db;
let engines = { codex: false, speech: false, model: null };
let phase = 'ready';
let timeLeft = state.duration;
let timer;
let phaseStartedAt = 0;
let progressTimer;
let stopRecording;
let applicationRecording;
let imageGeneration;
let retry;
let roundError = '';
let processing = false;
let cardDraft;

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('new-year-game', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('game');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function load() {
  db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction('game').objectStore('game').get('current');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function save() {
  if (!db) return;
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('game', 'readwrite');
      transaction.objectStore('game').put(state, 'current');
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
  } catch {
    roundError = 'Не удалось сохранить игру в браузере. Результат доступен до закрытия страницы.';
    renderError();
  }
}

async function api(path, body, signal) {
  const options = body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': body instanceof Blob ? body.type : 'application/json' },
    body: body instanceof Blob ? body : JSON.stringify(body),
  };
  const response = await fetch('/api/' + path, { ...options, signal });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || 'Ошибка запроса.');
    error.status = response.status;
    throw error;
  }
  return result;
}

function busy() {
  return ['arming', 'arming-app', 'dealing', 'resetting', 'recording', 'typing', 'transcribing', 'preparing', 'generating', 'judging'].includes(phase);
}

function transition(next, error = '') {
  if (phase !== next) {
    clearInterval(progressTimer);
    phaseStartedAt = performance.now();
    if (processingStages.includes(next) && next !== 'scored') {
      progressTimer = setInterval(renderProcessingTime, 1000);
    }
  }
  phase = next;
  roundError = error;
  render();
  $('announcement').textContent = error || stages[next][1] || stages[next][0];
}

function formatDuration(seconds) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function renderProcessingTime() {
  const elapsed = Math.floor((performance.now() - phaseStartedAt) / 1000);
  const limit = phase === 'generating' && engines.imageGenerationTimeoutMs;
  $('processing-time').textContent = 'Прошло ' + formatDuration(elapsed) +
    (limit ? ' · лимит ' + formatDuration(Math.ceil(limit / 1000)) : '');
}

function renderProcessingProgress() {
  const steps = processingStages.indexOf(phase);
  const total = processingStages.length - 1;
  $('clock').hidden = steps >= 0;
  $('processing-progress').hidden = steps < 0;
  if (steps < 0) return;
  $('processing-name').textContent = phase === 'scored' ? 'Ход обработан' : stages[phase][1];
  $('processing-percent').textContent = Math.round(100 * steps / total) + '%';
  $('processing-bar').value = steps;
  $('processing-count').textContent = 'Завершено ' + steps + ' из ' + total + ' этапов';
  $('processing-time').hidden = phase === 'scored';
  if (phase !== 'scored') renderProcessingTime();
}

function renderClock(remaining = timeLeft) {
  $('seconds').textContent = phase === 'demo' ? '—' : Math.ceil(Math.max(0, remaining));
  $('timer-label').textContent = stages[phase][0];
  $('clock').classList.toggle('recording', phase === 'recording');
  $('clock').style.setProperty('--sweep', 360 * Math.max(0, remaining) / state.duration + 'deg');
}

function build(text, tag = 'span', className = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function unplayedCards() {
  const dealt = new Set(state.dealtCardIds);
  return state.cards.filter(card => !dealt.has(card.id));
}

// У старых карточек поля active нет: такие карточки участвуют в игре.
function isCardActive(card) {
  return card.active !== false;
}

function playableCards() {
  return unplayedCards().filter(isCardActive);
}

function restoreSavedGame(saved) {
  const restored = { ...state, ...saved };
  if (!Array.isArray(saved.cards)) {
    if (saved.target && saved.target !== original) {
      restored.cards = [...restored.cards, {
        id: 'imported-original',
        name: 'Моя карточка',
        target: saved.target,
        words: saved.words || [],
      }];
    } else if (Array.isArray(saved.words)) {
      restored.cards = restored.cards.map(card => card.id === 'cat' ? { ...card, words: saved.words } : card);
    }
    const seenTarget = restored.round?.target || (restored.attempts.length ? saved.target || original : null);
    const seenCard = restored.cards.find(entry => entry.target === seenTarget);
    if (seenCard) {
      restored.dealtCardIds = [seenCard.id];
      if (restored.round) {
        restored.round.cardId = seenCard.id;
        restored.round.cardName = seenCard.name;
      }
    }
    delete restored.target;
    delete restored.words;
  }
  const last = restored.round;
  if (last?.evaluation) {
    restored.attempts = restored.attempts.map(attempt => attempt.id === last.id && !attempt.evaluation
      ? { ...attempt, cardName: last.cardName, evaluation: last.evaluation, violations: last.violations }
      : attempt);
  }
  return restored;
}

function plural(count, one, few, many) {
  const tens = Math.abs(count) % 100;
  const units = tens % 10;
  if (tens > 10 && tens < 20) return many;
  if (units === 1) return one;
  if (units > 1 && units < 5) return few;
  return many;
}

function pointsWord(count) {
  return plural(count, 'очко', 'очка', 'очков');
}

function node(tag, className = '', ...children) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.append(...children.filter(child => child !== null && child !== undefined));
  return element;
}

// Турнирная таблица: очки берутся из сохранённых попыток, правило начисления не пересчитывается.
function tournamentStandings() {
  const totals = new Map(state.players.map(player => [player.id, { ...player, points: 0, words: 0, turns: [] }]));
  for (const attempt of state.attempts) {
    const player = totals.get(attempt.playerId);
    if (!player) continue;
    const words = distinctForbiddenWords(attempt.violations || []).size;
    player.points += attempt.points;
    player.words += words;
    player.turns.push({
      number: player.turns.length + 1,
      points: attempt.points,
      score: attempt.score,
      words,
      allWordsSpoken: attempt.allWordsSpoken === true,
      cardName: attempt.cardName,
    });
  }
  const ranking = [...totals.values()].map(player => {
    const scores = player.turns.map(turn => turn.score).filter(Number.isFinite);
    const average = scores.length ? Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length) : null;
    return { ...player, average };
  }).sort((a, b) => b.points - a.points ||
    Number(b.turns.length > 0) - Number(a.turns.length > 0) ||
    a.name.localeCompare(b.name, 'ru'));
  let place = 1;
  ranking.forEach((player, index) => {
    if (index && player.points !== ranking[index - 1].points) place = index + 1;
    player.place = player.turns.length ? place : null;
  });
  return ranking;
}

function turnSummary(turn) {
  return (Number.isFinite(turn.score) ? turn.score + '%' : '—') + (turn.words ? ' · −' + turn.words + ' сл.' : '');
}

function turnDescription(turn) {
  return 'Ход ' + turn.number + ' — ' + turn.points + ' ' + pointsWord(turn.points) +
    (Number.isFinite(turn.score) ? ', сходство ' + turn.score + '%' : '') +
    ', запретных слов: ' + turn.words +
    (turn.allWordsSpoken ? ', прозвучал весь список' : '') +
    (turn.cardName ? ' · ' + turn.cardName : '');
}

function placeBadge(player) {
  const badge = build(player.place ?? '—', 'span', 'rank-place');
  if (player.place && player.place <= 3) badge.classList.add('medal-' + player.place);
  badge.setAttribute('aria-label', player.place ? player.place + ' место' : 'ещё без места');
  return badge;
}

function similarityMeter(value) {
  const meter = node('span', 'similarity-meter');
  meter.style.setProperty('--value', (value ?? 0) + '%');
  meter.setAttribute('aria-hidden', 'true');
  return meter;
}

function playerName(player, currentId) {
  return node('span', 'rank-name', build(player.name, 'strong'),
    player.id === currentId ? build('ходит', 'span', 'current-tag') : null);
}

function renderRankCard(player, currentId) {
  const card = node('li', 'rank-card');
  const played = player.turns.length > 0;
  card.classList.toggle('leader', player.place === 1);
  card.classList.toggle('current', player.id === currentId);
  card.classList.toggle('waiting', !played);
  const total = node('span', 'rank-total', build(player.points, 'strong'), build(pointsWord(player.points), 'small'));
  card.append(node('div', 'rank-head', placeBadge(player), playerName(player, currentId), total));
  if (!played) {
    card.append(build('Ещё не ходил', 'p', 'rank-waiting'));
    return card;
  }
  const words = build(player.words ? 'Запретных: ' + player.words : 'Без запретных', 'span', 'rank-words');
  words.classList.toggle('has-words', player.words > 0);
  card.append(node('div', 'rank-stats',
    similarityMeter(player.average),
    build('Сходство ' + player.average + '%', 'span', 'rank-average'),
    words,
  ));
  card.append(node('ol', 'turn-chips', ...player.turns.map(turn => {
    const chip = node('li', 'turn-chip', build('Ход ' + turn.number, 'span'), build(turn.points, 'strong'), build(turnSummary(turn), 'small'));
    chip.classList.toggle('penalized', turn.words > 0);
    chip.title = turnDescription(turn);
    chip.setAttribute('aria-label', turnDescription(turn));
    return chip;
  })));
  return card;
}

function renderScoreboard(ranking, currentId) {
  const columns = Math.max(0, ...ranking.map(player => player.turns.length));
  const head = node('tr', '',
    build('Место', 'th', 'place-column'),
    build('Участник', 'th', 'player-column'),
    ...Array.from({ length: columns }, (_, index) => build('Ход ' + (index + 1), 'th', 'turn-cell')),
    build('Сходство', 'th', 'average-column'),
    build('Запретные', 'th', 'words-column'),
    build('Итого', 'th', 'total-column'),
  );
  head.querySelectorAll('th').forEach(cell => cell.setAttribute('scope', 'col'));
  const rows = ranking.map(player => {
    const row = node('tr');
    row.classList.toggle('leader', player.place === 1);
    row.classList.toggle('current', player.id === currentId);
    row.classList.toggle('waiting', !player.turns.length);
    const name = node('th', 'player-column', playerName(player, currentId));
    name.scope = 'row';
    const turns = Array.from({ length: columns }, (_, index) => {
      const turn = player.turns[index];
      if (!turn) return build('—', 'td', 'turn-cell empty');
      const cell = node('td', 'turn-cell', build(turn.points, 'strong'), build(turnSummary(turn), 'small'));
      cell.classList.toggle('penalized', turn.words > 0);
      cell.title = turnDescription(turn);
      return cell;
    });
    const average = player.average === null ? build('—', 'td', 'average-column')
      : node('td', 'average-column', build(player.average + '%', 'strong'), similarityMeter(player.average));
    const words = build(player.turns.length ? player.words : '—', 'td', 'words-column');
    words.classList.toggle('has-words', player.words > 0);
    const total = node('td', 'total-column', build(player.points, 'strong'), build(pointsWord(player.points), 'small'));
    row.append(node('td', 'place-column', placeBadge(player)), name, ...turns, average, words, total);
    return row;
  });
  $('scoreboard-table').replaceChildren(node('thead', '', head), node('tbody', '', ...rows));
  const played = ranking.reduce((sum, player) => sum + player.turns.length, 0);
  $('scoreboard-summary').textContent = ranking.length + ' ' + plural(ranking.length, 'участник', 'участника', 'участников') +
    ' · ' + played + ' ' + plural(played, 'ход', 'хода', 'ходов');
  $('scoreboard-empty').textContent = ranking.length
    ? 'Ходов пока нет. Таблица заполнится после первого хода.'
    : 'Добавьте участников, чтобы начать турнир.';
  $('scoreboard-empty').hidden = played > 0;
  $('scoreboard-table').hidden = !ranking.length;
}

function renderRanking() {
  const ranking = tournamentStandings();
  const currentId = state.playerId;
  $('ranking').replaceChildren(...ranking.map(player => renderRankCard(player, currentId)));
  renderScoreboard(ranking, currentId);
  $('player-count').textContent = state.players.length;
  $('empty-ranking').hidden = ranking.length > 0;
  $('ranking').hidden = !ranking.length;
  $('open-history').hidden = !state.attempts.length;
}

function renderError() {
  $('round-error').hidden = !roundError;
  $('round-error').textContent = roundError;
}

function generator() {
  return engines.imageGenerator || { provider: 'codex', label: 'ImageGen', hasKey: false };
}

function preparation() {
  return engines.preparation || { provider: 'codex', label: 'GPT-6 Luna', shortLabel: 'Luna' };
}

// Этапы хода, которым нужен токен OpenRouter.
function openRouterSteps(prepareProvider = preparation().provider, imageProvider = generator().provider) {
  return [prepareProvider === 'openrouter' && 'подготовки', imageProvider === 'openrouter' && 'генерации'].filter(Boolean);
}

function needsOpenRouterKey() {
  return openRouterSteps().length > 0 && !generator().hasKey;
}

function keyNeeded(steps) {
  return 'Для ' + steps.join(' и ') + ' через OpenRouter вставьте токен или выберите Codex.';
}

function describeKey({ hasKey, keyHint, keySource }) {
  if (!hasKey) return 'Токен OpenRouter не указан.';
  const hint = keyHint ? ' …' + keyHint : '';
  return keySource === 'env' ? 'Токен' + hint + ' взят из .env.' : 'Токен' + hint + ' сохранён на этом Mac.';
}

function renderEngines() {
  const { codex, speech, model } = engines;
  const image = generator();
  const prepare = preparation();
  $('connection-label').textContent = !codex ? 'Проверить вход в Codex'
    : needsOpenRouterKey() ? 'Нужен токен OpenRouter'
      : [prepare.shortLabel, image.label, speech ? 'Whisper ' + model : 'ввод текстом'].join(' · ');
  $('connection').classList.toggle('connected', codex && speech && !needsOpenRouterKey());
  $('engine-status').textContent = [
    codex ? 'Вход через ChatGPT активен.' : 'Войдите в Codex через ChatGPT на этом Mac.',
    speech ? 'Whisper ' + model + ' распознаёт речь на Mac.' : 'Для записи нужны whisper.cpp, модель Whisper и FFmpeg.',
    'Промпт и запрещённые слова готовит ' + prepare.label + (prepare.provider === 'openrouter' ? ' через OpenRouter.' : ' через Codex.'),
    image.provider === 'openrouter' ? 'Картинку рисует ' + image.label + ' через OpenRouter.' : 'Картинку рисует встроенный ImageGen через Codex.',
    openRouterSteps().length ? describeKey(image) : '',
  ].filter(Boolean).join(' ');
}

function stageCaption(name) {
  if (name === 'preparing') return 'Проверяем запрещённые слова через ' + preparation().label;
  if (name !== 'generating') return stages[name][2];
  const image = generator();
  return 'Ждём ответ ' + (image.provider === 'openrouter' ? image.label + ' через OpenRouter' : 'ImageGen');
}

function distinctForbiddenWords(words) {
  const keys = new Set();
  for (const word of words) {
    const key = word.normalize('NFC').toLocaleLowerCase('ru').replaceAll('ё', 'е')
      .match(/[\p{L}\p{N}]+/gu)?.join(' ');
    if (!key) continue;
    if (/^(?:ел(?:к|очк)(?:а|и|е|у|ой|ою|ам|ами|ах)|елок|елочек)$/.test(key)) keys.add('елка');
    else if (/^(?:снег(?:а|у|ом|е|и|ов|ам|ами|ах)?|снежок|снежк(?:а|у|ом|е|и|ов|ам|ами|ах))$/.test(key)) keys.add('снег');
    else keys.add(key);
  }
  return keys;
}

function render() {
  const demo = phase === 'demo';
  const round = demo ? demoRound : state.round;
  const words = round?.words || [];
  const locked = busy() || demo || phase === 'failed';
  const completed = phase === 'scored';
  const needsDescription = phase === 'failed' && round?.needsDescription;
  const score = round?.evaluation?.score;
  const attempt = !demo && round ? state.attempts.find(entry => entry.id === round.id) : null;
  const points = round?.evaluation ? attempt?.points ?? score : undefined;
  const rate = attempt ? attempt.penaltyPerWord ?? null : penaltyPerWord;
  const zeroWhenAllWords = attempt ? attempt.zeroWhenAllWords === true : round?.zeroWhenAllWords ?? state.zeroWhenAllWords;
  const number = state.attempts.length + (completed ? 0 : 1);
  $('round-name').replaceChildren(build('✦'), document.createTextNode(demo ? ' Демо-раунд' : ' Раунд ' + String(number).padStart(2, '0')));
  renderEngines();
  $('connection').disabled = $('settings').disabled = $('library').disabled = busy();
  $('demo').disabled = busy() || phase === 'failed';
  $('edit-players').disabled = $('edit-duration').disabled = busy() || demo;
  $('edit-duration').textContent = state.duration + ' сек';
  $('covered-picture').hidden = Boolean(round?.target);
  $('target').hidden = !round?.target;
  if (round?.target) $('target').src = round.target;
  else $('target').removeAttribute('src');
  $('result-tag').hidden = !demo;
  $('result-placeholder').hidden = Boolean(round?.generated);
  $('generated').hidden = !round?.generated;
  if (round?.generated) $('generated').src = round.generated;
  else $('generated').removeAttribute('src');
  $('placeholder-title').textContent = needsDescription ? 'Нужно описание' : stages[phase][1];
  $('placeholder-caption').textContent = needsDescription ? 'Картинка появится после описания' : stageCaption(phase);
  const violations = round?.violations || [];
  const wordTags = words.length ? words.map(word => build(word, 'span', violations.includes(word) ? 'word hit' : 'word'))
    : [build('Запрещённых слов нет', 'span', 'no-words')];
  if (round) $('taboo-words').replaceChildren(...wordTags);
  else {
    const cover = build('Откроются на старте', 'span', 'no-words');
    const silhouettes = build('', 'span', 'covered-words');
    silhouettes.setAttribute('aria-hidden', 'true');
    silhouettes.append(...Array.from({ length: 5 }, () => build('█████', 'span', 'word')));
    $('taboo-words').replaceChildren(silhouettes, cover);
  }
  $('penalty-rate').textContent = rate === null ? '0 очков' : '−' + rate + ' очков';
  $('penalty-explanation').textContent = rate === null ? 'за любое запрещённое слово' : 'за каждое разное слово · повторы считаются один раз';
  $('full-list-rule').hidden = !zeroWhenAllWords || Boolean(round && !distinctForbiddenWords(words).size);
  $('violation').hidden = violations.length === 0;
  $('violation').textContent = 'Прозвучали: ' + violations.join(', ') + '.' +
    (points === undefined ? '' : ' Списано очков: ' + (score - points) + '.') +
    (points !== undefined && attempt?.allWordsSpoken ? ' Прозвучал весь список.' : '');
  $('player').replaceChildren(...(state.players.length
    ? state.players.map(player => new Option(player.name, player.id))
    : [new Option('Добавьте участников', '')]));
  $('player').value = state.playerId;
  $('player').disabled = locked || completed || !state.players.length;
  $('start').disabled = busy() && !['recording', 'typing'].includes(phase);
  $('start').hidden = phase === 'generating';
  const stoppingGeneration = Boolean(imageGeneration?.cancellation);
  $('stop-generation').hidden = phase !== 'generating';
  $('stop-generation').disabled = stoppingGeneration;
  $('stop-generation-label').textContent = stoppingGeneration ? 'Останавливаем…' : 'Остановить генерацию';
  $('manual').hidden = !['ready', 'transcribing'].includes(phase) && !(phase === 'failed' && !round?.generated && !needsDescription);
  $('manual').textContent = phase === 'ready' ? 'Старт с текстом' : round?.transcript ? 'Проверить расшифровку' : 'Ввести текстом';
  $('timed-text').hidden = phase !== 'typing';
  $('transcript-panel').hidden = !round?.transcript;
  $('transcript').textContent = round?.transcript || '';
  $('edit-transcript').hidden = demo;
  $('fallback-image').hidden = phase !== 'failed' || !round?.prompt || Boolean(round.generated);
  $('new-turn').hidden = phase !== 'failed';
  $('start-label').textContent = ({
    recording: 'Закончить запись',
    typing: 'Закончить ответ',
    scored: 'Следующий ход',
    demo: 'Завершить демо',
    failed: needsDescription ? 'Проверить расшифровку' : retry ? 'Повторить шаг' : 'Ввести текстом',
  })[phase] || (busy() ? stages[phase][1] : 'Запустить раунд');
  $('round-audio-source').textContent = 'Источник звука: ' + (state.audioApp?.name || 'микрофон');
  $('deck-status').textContent = 'Карточек осталось: ' + playableCards().length + ' из ' + state.cards.filter(isCardActive).length;
  renderError();
  renderClock();
  renderProcessingProgress();
  renderRanking();
  $('evaluation').hidden = !round?.evaluation;
  if (round?.evaluation) {
    const { scene, layout, appearance, verdict } = round.evaluation;
    $('score').textContent = score + '% · ' + points + ' очк.';
    $('metrics').replaceChildren(...[['Сюжет', scene], ['Композиция', layout], ['Внешний вид', appearance]].map(([label, value]) => {
      const metric = build(label, 'div', 'metric');
      metric.append(build(value + '%', 'strong'));
      return metric;
    }));
    $('verdict').textContent = verdict;
    $('prompt').textContent = round.prompt;
    const meta = describeJudge(round.evaluation, round);
    $('judge-meta').hidden = !meta;
    $('judge-meta').textContent = meta;
  }
}

function nextCard() {
  if (!state.playerId) {
    showSettings('names');
    return false;
  }
  if (!engines.codex) {
    showSettings('check-local');
    return false;
  }
  if (needsOpenRouterKey()) {
    showSettings('openrouter-key');
    notice(keyNeeded(openRouterSteps()));
    return false;
  }
  const available = playableCards();
  if (!available.length) {
    transition('ready', unplayedCards().length
      ? 'Все невыданные карточки выключены. Включите карточки в библиотеке.'
      : 'Свободные карточки закончились. Добавьте карточку в библиотеку или начните новый турнир.');
    return null;
  }
  return available[Math.floor(Math.random() * available.length)];
}

function startTurn(card) {
  state.round = {
    id: crypto.randomUUID(),
    playerId: state.playerId,
    cardId: card.id,
    cardName: card.name,
    target: card.target,
    words: card.words.slice(),
    zeroWhenAllWords: state.zeroWhenAllWords,
  };
  state.dealtCardIds.push(card.id);
  return save();
}

async function preloadCard(card) {
  const image = new Image();
  image.src = card.target;
  try {
    await image.decode();
  } catch {
    throw new Error('Не удалось загрузить карточку. Проверьте картинку в библиотеке.');
  }
}

async function imageData(source) {
  if (source.startsWith('data:')) return source;
  const response = await fetch(source);
  if (!response.ok) throw new Error('Не удалось загрузить оригинал.');
  return toDataUrl(await response.blob());
}

function archivePictures(roundId, target, generated) {
  return api('history-images', { roundId, target, generated });
}

async function archiveLastRound() {
  const round = state.round;
  if (!round?.evaluation || !round.target || !round.generated) return;
  const attempt = state.attempts.find(entry => entry.id === round.id);
  if (!attempt || attempt.pictures) return;
  try {
    const [target, generated] = await Promise.all([imageData(round.target), imageData(round.generated)]);
    attempt.pictures = await archivePictures(round.id, target, generated);
    await save();
  } catch (error) {
    roundError = error.message;
    renderError();
  }
}

function toDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function generateRoundImage(prompt) {
  const generation = { id: crypto.randomUUID(), controller: new AbortController(), cancellation: null };
  imageGeneration = generation;
  transition('generating');
  try {
    const result = await api('generate', { id: generation.id, prompt }, generation.controller.signal);
    if (!generation.cancellation) return result;
  } catch (error) {
    if (!generation.cancellation) throw error;
  } finally {
    if (generation.cancellation) await generation.cancellation;
    imageGeneration = null;
  }
  throw new Error('Генерация остановлена. Описание сохранено.');
}

function cancelImageGeneration() {
  const generation = imageGeneration;
  if (!generation || generation.cancellation) return false;
  generation.cancellation = api('generate/cancel', { id: generation.id }).catch(() => {}).finally(() => {
    // Close the original request too, including a stop pressed before it reached the server.
    generation.controller.abort();
  });
  return true;
}

async function processRound(audio, recordingId) {
  const round = state.round;
  const revision = round.revision;
  const current = () => state.round === round && round.revision === revision;
  processing = true;
  retry = () => processRound(audio, recordingId);
  try {
    if (!round.transcript) {
      if (!audio?.size && !recordingId) throw new Error('Запись пуста. Начните новый ход.');
      transition('transcribing');
      const { transcript } = recordingId
        ? await api('application-audio/finish', { id: recordingId })
        : await api('transcribe', audio);
      if (!current()) return;
      if (!transcript) throw new Error('Речь не распознана. Начните новый ход или введите описание вручную.');
      round.transcript = transcript;
      await save();
      if (!current()) return;
    }
    if (!round.prompt) {
      transition('preparing');
      const { prompt, violations, needsWordReview, wordModel, wordReasoningEffort } = await api('prepare', { transcript: round.transcript, words: round.words });
      if (!current()) return;
      round.prompt = prompt;
      round.violations = violations;
      round.needsWordReview = needsWordReview;
      round.wordModel = wordModel;
      round.wordReasoningEffort = wordReasoningEffort;
      await save();
      if (!current()) return;
    }
    if (!round.generated) {
      const { image, provider, model } = await generateRoundImage(round.prompt);
      if (!current()) return;
      round.generated = image;
      round.imageProvider = provider;
      round.imageModel = model;
      await save();
      if (!current()) return;
    }
    transition('judging');
    const [target, generated] = await Promise.all([imageData(round.target), imageData(round.generated)]);
    if (!current()) return;
    const { violations, ...evaluation } = await api('judge', {
      target,
      generated,
      wordReview: round.needsWordReview ? { transcript: round.transcript, words: round.words } : undefined,
    });
    if (!current()) return;
    let pictures;
    let archiveError = '';
    try {
      pictures = await archivePictures(round.id, target, generated);
    } catch (error) {
      archiveError = error.message;
    }
    if (!current()) return;
    if (violations) round.violations = violations;
    round.evaluation = evaluation;
    const previous = state.attempts.findIndex(item => item.id === round.id);
    const rate = previous < 0 ? penaltyPerWord : state.attempts[previous].penaltyPerWord ?? null;
    const zeroWhenAllWords = previous < 0
      ? round.zeroWhenAllWords ?? state.zeroWhenAllWords
      : state.attempts[previous].zeroWhenAllWords === true;
    const requiredWords = distinctForbiddenWords(round.words);
    const spokenWords = distinctForbiddenWords(round.violations);
    const count = spokenWords.size;
    const allWordsSpoken = zeroWhenAllWords && requiredWords.size > 0 &&
      [...requiredWords].every(word => spokenWords.has(word));
    const penalty = rate === null ? (count ? evaluation.score : 0) : rate * count;
    const attempt = {
      id: round.id,
      playerId: round.playerId,
      cardName: round.cardName,
      score: evaluation.score,
      points: allWordsSpoken ? 0 : Math.max(0, evaluation.score - penalty),
      penaltyPerWord: rate,
      zeroWhenAllWords,
      allWordsSpoken,
      evaluation,
      pictures,
      violations: round.violations,
      wordModel: round.wordModel,
      wordReasoningEffort: round.wordReasoningEffort,
      imageProvider: round.imageProvider,
      imageModel: round.imageModel,
    };
    if (previous < 0) state.attempts.push(attempt);
    else state.attempts[previous] = attempt;
    await save();
    if (!current()) return;
    retry = null;
    transition('scored', archiveError);
  } catch (error) {
    if (!current()) return;
    if (error.status === 422) {
      round.needsDescription = true;
      save();
    }
    transition('failed', error.message);
  } finally {
    processing = false;
    if (state.round === round && !current()) void processRound();
  }
}

function startClock(next, finish) {
  const deadline = performance.now() + state.duration * 1000;
  timeLeft = state.duration;
  transition(next);
  timer = setInterval(() => {
    timeLeft = Math.max(0, (deadline - performance.now()) / 1000);
    renderClock();
    if (!timeLeft) finish();
  }, 75);
}

async function recordRound() {
  const card = nextCard();
  if (!card) return;
  if (!engines.speech) {
    state.round = null;
    transition('ready', 'Whisper пока недоступен. Проверьте настройку или введите описание текстом.');
    return;
  }
  if (state.audioApp) {
    await recordApplicationRound(card, state.audioApp.id);
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    state.round = null;
    transition('ready', 'Запись недоступна в этом браузере. Введите описание текстом.');
    return;
  }
  let stream;
  transition('arming');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    await preloadCard(card);
    const formats = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];
    const mimeType = formats.find(type => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks = [];
    let failed = false;
    const release = () => {
      clearInterval(timer);
      for (const track of stream.getTracks()) track.stop();
      stopRecording = null;
    };
    recorder.addEventListener('dataavailable', event => {
      if (event.data.size) chunks.push(event.data);
    });
    recorder.addEventListener('error', () => {
      failed = true;
      release();
      retry = null;
      timeLeft = 0;
      transition('failed', 'Запись прервалась. Введите текст для этой же карточки.');
    }, { once: true });
    recorder.addEventListener('stop', () => {
      release();
      if (!failed) void processRound(new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type }));
    }, { once: true });
    recorder.start();
    await startTurn(card);
    if (failed) return;
    stopRecording = () => {
      if (recorder.state === 'recording') {
        clearInterval(timer);
        timeLeft = 0;
        recorder.stop();
        transition('transcribing');
      }
    };
    startClock('recording', stopRecording);
  } catch (error) {
    stream?.getTracks().forEach(track => track.stop());
    state.round = null;
    const message = error.name === 'NotAllowedError'
      ? 'Разрешите доступ к микрофону в браузере или введите описание текстом.'
      : error.message === 'Не удалось загрузить карточку. Проверьте картинку в библиотеке.'
        ? error.message : 'Микрофон недоступен. Проверьте устройство или введите описание текстом.';
    transition('ready', message);
  }
}

async function recordApplicationRound(card, appID) {
  transition('arming-app');
  try {
    await preloadCard(card);
    const { id } = await api('application-audio/start', { appID, duration: state.duration });
    applicationRecording = id;
    await startTurn(card);
    stopRecording = () => {
      clearInterval(timer);
      timeLeft = 0;
      stopRecording = null;
      applicationRecording = null;
      void processRound(undefined, id);
    };
    startClock('recording', stopRecording);
  } catch (error) {
    if (applicationRecording) {
      void api('application-audio/cancel', { id: applicationRecording }).catch(() => {});
      applicationRecording = null;
    }
    transition('ready', error.message);
  }
}

window.addEventListener('pagehide', () => {
  if (!applicationRecording) return;
  void fetch('/api/application-audio/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: applicationRecording }),
    keepalive: true,
  }).catch(() => {});
});

async function startTextRound() {
  const card = nextCard();
  if (!card) return;
  transition('dealing');
  try {
    await preloadCard(card);
    await startTurn(card);
    $('timed-description').value = '';
    startClock('typing', finishTextRound);
    $('timed-description').focus();
  } catch (error) {
    transition('ready', error.message);
  }
}

function finishTextRound() {
  clearInterval(timer);
  timeLeft = 0;
  const transcript = $('timed-description').value.trim();
  if (!transcript) return transition('failed', 'Текст не введён. Можно продолжить ход с этой же карточкой.');
  state.round.transcript = transcript;
  save();
  void processRound();
}

async function resetTurn(advance = false) {
  if (advance && state.players.length) {
    const previous = state.players.findIndex(player => player.id === state.round?.playerId);
    state.playerId = state.players[(previous + 1) % state.players.length].id;
  }
  state.round = null;
  retry = null;
  timeLeft = state.duration;
  $('transcript-details').open = false;
  transition('resetting');
  await save();
  transition('ready');
}

function restoreTurn() {
  const round = state.round;
  timeLeft = round ? 0 : state.duration;
  if (round?.evaluation) return transition('scored');
  if (round?.transcript) {
    retry = () => processRound();
    const message = round.needsDescription ? 'В записи нет описания картинки. Уточните расшифровку или начните новый ход.'
      : 'Ход сохранился. Продолжите с последнего выполненного шага.';
    return transition('failed', message);
  }
  if (round) return transition('failed', 'Карточка сохранена. Можно ввести описание вручную.');
  transition('ready');
}

function showSettings(focus = 'names') {
  $('names').value = state.players.map(player => player.name).join('\n');
  $('duration').value = state.duration;
  $('zero-when-all-words').checked = state.zeroWhenAllWords;
  $('settings-message').hidden = true;
  $('reset-score').disabled = !state.attempts.length && !state.dealtCardIds.length;
  const { audioApp } = state;
  $('audio-source').replaceChildren(new Option('Микрофон', ''));
  if (audioApp) $('audio-source').append(new Option(audioApp.name, audioApp.id, true, true));
  showGeneratorFields();
  $('settings-dialog').showModal();
  $(focus).focus();
  void refreshAudioApps();
}

function showGeneratorFields() {
  const image = generator();
  const models = engines.openRouterModels || [];
  $('prepare-provider').value = preparation().provider;
  $('prepare-provider').querySelector('option[value="openrouter"]').disabled = !engines.preparation;
  $('image-provider').value = image.provider;
  $('image-provider').querySelector('option[value="openrouter"]').disabled = !models.length;
  $('openrouter-model').replaceChildren(...models.map(entry => new Option(entry.label + ' · ' + entry.id, entry.id)));
  $('openrouter-model').value = image.openRouterModel || models[0]?.id || '';
  $('openrouter-key').value = '';
  renderKeyStatus();
  toggleOpenRouterFields();
}

function renderKeyStatus() {
  const image = generator();
  $('openrouter-key').placeholder = image.hasKey ? 'Оставьте пустым, чтобы не менять токен' : 'sk-or-…';
  $('openrouter-key-status').textContent = describeKey(image) + ' Токен хранится на сервере игры и не передаётся в браузер.';
  $('remove-openrouter-key').hidden = image.keySource !== 'settings';
}

function toggleOpenRouterFields() {
  $('openrouter-model-field').hidden = $('image-provider').value !== 'openrouter';
  $('openrouter-key-field').hidden = !formOpenRouterSteps().length;
}

function formOpenRouterSteps() {
  return openRouterSteps($('prepare-provider').value, $('image-provider').value);
}

async function refreshStatus(fallback) {
  try {
    engines = await api('status');
  } catch {
    if (fallback) engines = { ...engines, ...fallback };
  }
  render();
}

function modelChanges() {
  const image = generator();
  const provider = $('image-provider').value;
  const prepareProvider = $('prepare-provider').value;
  const model = $('openrouter-model').value;
  const apiKey = $('openrouter-key').value.trim();
  const changes = {};
  if (provider !== image.provider) changes.provider = provider;
  if (provider === 'openrouter' && model && model !== image.openRouterModel) changes.model = model;
  if (prepareProvider !== preparation().provider) changes.prepareProvider = prepareProvider;
  if (formOpenRouterSteps().length && apiKey) changes.apiKey = apiKey;
  return Object.keys(changes).length ? changes : null;
}

async function refreshAudioApps() {
  const select = $('audio-source');
  const status = $('audio-source-status');
  $('refresh-audio-apps').disabled = true;
  status.textContent = 'Проверяем запущенные приложения…';
  try {
    const { applications } = await api('application-audio/apps');
    const selected = select.selectedOptions[0];
    select.replaceChildren(new Option('Микрофон', ''));
    for (const app of applications) select.append(new Option(app.name, app.id));
    if (selected?.value && !applications.some(app => app.id === selected.value)) select.append(selected);
    select.value = selected?.value || '';
    status.textContent = applications.length
      ? 'Выбранная программа будет записываться во время хода. macOS может запросить разрешение.'
      : 'Откройте программу для звонка и обновите список.';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    $('refresh-audio-apps').disabled = false;
  }
}

function notice(message) {
  $('settings-message').textContent = message;
  $('settings-message').hidden = false;
}

function unique(values) {
  return [...new Map(values.map(value => value.trim()).filter(Boolean).map(value => [value.toLocaleLowerCase('ru'), value])).values()];
}

$('settings-form').addEventListener('submit', async event => {
  event.preventDefault();
  const names = unique($('names').value.split('\n'));
  const duration = Number($('duration').value);
  if (names.length > 30 || names.some(name => name.length > 50)) {
    return notice('До 30 участников, не более 50 символов на имя.');
  }
  const changes = modelChanges();
  const steps = formOpenRouterSteps();
  if (steps.length && !changes?.apiKey && !generator().hasKey) {
    $('openrouter-key').focus();
    return notice(keyNeeded(steps));
  }
  const submit = event.submitter || $('settings-form').querySelector('button[type="submit"]');
  if (changes) {
    if (busy()) return notice('Модели можно сменить после окончания хода.');
    submit.disabled = true;
    try {
      const saved = await api('image-generator', changes);
      $('openrouter-key').value = '';
      await refreshStatus(saved);
    } catch (error) {
      return notice(error.message);
    } finally {
      submit.disabled = false;
    }
  }
  state.players = names.map(name => ({ name, id: name.toLocaleLowerCase('ru') }));
  if (!state.players.some(player => player.id === state.playerId)) state.playerId = state.players[0]?.id || '';
  state.duration = duration;
  const audioSource = $('audio-source');
  state.audioApp = audioSource.value ? { id: audioSource.value, name: audioSource.selectedOptions[0].text } : null;
  state.zeroWhenAllWords = $('zero-when-all-words').checked;
  if (phase === 'ready') timeLeft = duration;
  submit.disabled = true;
  await save();
  submit.disabled = false;
  $('settings-dialog').close();
  render();
});

$('refresh-audio-apps').addEventListener('click', refreshAudioApps);
$('check-local').addEventListener('click', async () => {
  $('check-local').disabled = true;
  $('settings-message').hidden = true;
  try {
    engines = await api('status');
    renderEngines();
    if ($('openrouter-model').options.length) renderKeyStatus();
    else showGeneratorFields();
  } catch (error) {
    notice(error.message);
  } finally {
    $('check-local').disabled = false;
  }
});
$('image-provider').addEventListener('change', toggleOpenRouterFields);
$('prepare-provider').addEventListener('change', toggleOpenRouterFields);
$('remove-openrouter-key').addEventListener('click', async () => {
  if (!confirm('Удалить сохранённый токен OpenRouter с этого Mac?')) return;
  $('remove-openrouter-key').disabled = true;
  $('settings-message').hidden = true;
  try {
    const saved = await api('image-generator', { removeKey: true });
    await refreshStatus(saved);
    renderKeyStatus();
    notice(generator().hasKey ? 'Токен удалён из настроек. Игра продолжит брать токен из .env.' : 'Токен OpenRouter удалён.');
  } catch (error) {
    notice(error.message);
  } finally {
    $('remove-openrouter-key').disabled = false;
  }
});

$('reset-score').addEventListener('click', () => {
  if (!confirm('Начать турнир заново? Очки обнулятся, а все карточки снова станут доступны.')) return;
  state.attempts = [];
  state.dealtCardIds = [];
  $('settings-dialog').close();
  resetTurn();
});

$('player').addEventListener('change', () => {
  state.playerId = $('player').value;
  save();
});
$('settings').addEventListener('click', () => showSettings());
$('connection').addEventListener('click', () => showSettings('check-local'));
$('edit-players').addEventListener('click', () => showSettings('names'));
$('edit-duration').addEventListener('click', () => showSettings('duration'));
$('close-settings').addEventListener('click', () => $('settings-dialog').close());
$('settings-dialog').addEventListener('close', () => { $('openrouter-key').value = ''; });
$('demo').addEventListener('click', () => phase === 'demo' ? restoreTurn() : transition('demo'));

async function jpegFromFile(file) {
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type) || file.size > 18_000_000) {
    throw new Error('Выберите JPEG, PNG, WebP или GIF размером до 18 МБ.');
  }
  const image = new Image();
  image.src = await toDataUrl(file);
  try {
    await image.decode();
  } catch {
    throw new Error('Не удалось открыть выбранное изображение.');
  }
  const scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', .88);
}

function cardNotice(message = '') {
  $('card-message').textContent = message;
  $('card-message').hidden = !message;
}

// Библиотека карточек: порядок state.cards сохраняется в IndexedDB.
// Выдача на ход остаётся случайной среди включённых невыданных карточек.
let draggedCardId = null;
let viewerIndex = -1;

function updateLibrary(focusSelector) {
  save();
  renderLibrary();
  render();
  if (viewerIndex >= 0) renderCardViewer();
  if (focusSelector) $('library-cards').querySelector(focusSelector)?.focus();
}

function setCardActive(card, active) {
  if (active) delete card.active;
  else card.active = false;
}

function moveCard(from, to) {
  if (from === to || from < 0 || to < 0 || from >= state.cards.length || to >= state.cards.length) return false;
  const [card] = state.cards.splice(from, 1);
  state.cards.splice(to, 0, card);
  return true;
}

function libraryButton(label, className, ariaLabel, onClick) {
  const button = build(label, 'button', className);
  button.type = 'button';
  if (ariaLabel) button.setAttribute('aria-label', ariaLabel);
  button.addEventListener('click', onClick);
  return button;
}

function renderLibrary() {
  const dealt = new Set(state.dealtCardIds);
  const total = state.cards.length;
  const active = state.cards.filter(isCardActive).length;
  $('library-summary').textContent = 'Активно ' + active + ' из ' + total + ' · к выдаче ' + playableCards().length;
  $('enable-all-cards').disabled = active === total;
  $('disable-all-cards').disabled = active === 0;
  $('library-cards').replaceChildren(...state.cards.map((card, index) => {
    const enabled = isCardActive(card);
    const item = build('', 'li', 'library-card' + (enabled ? '' : ' is-off'));
    item.draggable = true;
    item.dataset.cardId = card.id;
    item.addEventListener('dragstart', event => {
      draggedCardId = card.id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', card.id);
      item.classList.add('is-dragging');
    });
    item.addEventListener('dragend', () => {
      draggedCardId = null;
      $('library-cards').querySelectorAll('.drop-before, .drop-after, .is-dragging')
        .forEach(element => element.classList.remove('drop-before', 'drop-after', 'is-dragging'));
    });
    item.addEventListener('dragover', event => {
      if (!draggedCardId || draggedCardId === card.id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const box = item.getBoundingClientRect();
      const after = event.clientY > box.top + box.height / 2;
      item.classList.toggle('drop-after', after);
      item.classList.toggle('drop-before', !after);
    });
    item.addEventListener('dragleave', () => item.classList.remove('drop-before', 'drop-after'));
    item.addEventListener('drop', event => {
      event.preventDefault();
      const after = item.classList.contains('drop-after');
      item.classList.remove('drop-before', 'drop-after');
      const from = state.cards.findIndex(entry => entry.id === draggedCardId);
      draggedCardId = null;
      if (from < 0) return;
      let to = state.cards.findIndex(entry => entry.id === card.id) + (after ? 1 : 0);
      if (from < to) to -= 1;
      if (moveCard(from, to)) updateLibrary();
    });

    const handle = build('⋮⋮', 'span', 'library-card-handle');
    handle.setAttribute('aria-hidden', 'true');
    handle.title = 'Перетащите, чтобы изменить порядок';

    const preview = libraryButton('', 'library-card-preview', 'Открыть карточку «' + card.name + '» крупно', () => openCardViewer(index));
    const image = document.createElement('img');
    image.src = card.target;
    image.alt = '';
    image.draggable = false;
    preview.append(image);

    const info = build('', 'div', 'library-card-info');
    info.append(build((index + 1) + '. ' + card.name, 'strong'), build(card.words.join(' · ') || 'Без запрещённых слов', 'p'));
    if (dealt.has(card.id)) info.append(build('Уже сыграна', 'small'));
    else if (!enabled) info.append(build('Выключена, не выдаётся', 'small', 'library-card-off'));

    const toggle = build('', 'label', 'library-card-toggle');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = enabled;
    checkbox.dataset.toggle = card.id;
    checkbox.setAttribute('aria-label', 'Карточка «' + card.name + '» участвует в игре');
    checkbox.addEventListener('change', () => {
      setCardActive(card, checkbox.checked);
      updateLibrary('[data-toggle="' + CSS.escape(card.id) + '"]');
    });
    toggle.append(checkbox, build('В игре'));

    const order = build('', 'div', 'library-card-order');
    const up = libraryButton('↑', 'button tiny', 'Поднять карточку «' + card.name + '»', () => {
      if (moveCard(index, index - 1)) updateLibrary('[data-move="up"][data-card="' + CSS.escape(card.id) + '"]');
    });
    const down = libraryButton('↓', 'button tiny', 'Опустить карточку «' + card.name + '»', () => {
      if (moveCard(index, index + 1)) updateLibrary('[data-move="down"][data-card="' + CSS.escape(card.id) + '"]');
    });
    up.dataset.move = 'up';
    down.dataset.move = 'down';
    up.dataset.card = down.dataset.card = card.id;
    up.disabled = index === 0;
    down.disabled = index === total - 1;
    order.append(up, down);

    const edit = libraryButton('Изменить', 'button tiny', 'Изменить карточку «' + card.name + '»', () => showCardEditor(card));
    item.append(handle, preview, info, toggle, order, edit);
    return item;
  }));
}

function setAllCardsActive(active) {
  state.cards.forEach(card => setCardActive(card, active));
  updateLibrary();
}

function renderCardViewer() {
  const card = state.cards[viewerIndex];
  if (!card) {
    $('card-viewer').close();
    return;
  }
  const enabled = isCardActive(card);
  $('card-viewer-title').textContent = card.name;
  $('card-viewer-position').textContent = (viewerIndex + 1) + ' / ' + state.cards.length;
  $('card-viewer-image').src = card.target;
  $('card-viewer-image').alt = card.name;
  $('card-viewer-image').classList.toggle('is-off', !enabled);
  $('card-viewer-words').replaceChildren(...(card.words.length
    ? card.words.map(word => build(word, 'li'))
    : [build('Без запрещённых слов', 'li', 'is-empty')]));
  $('card-viewer-active').checked = enabled;
  $('card-viewer-status').textContent = state.dealtCardIds.includes(card.id) ? 'Уже сыграна' : enabled ? '' : 'Выключена, не выдаётся';
  $('card-viewer-prev').disabled = $('card-viewer-next').disabled = state.cards.length < 2;
}

function openCardViewer(index) {
  viewerIndex = index;
  renderCardViewer();
  if (!$('card-viewer').open) $('card-viewer').showModal();
}

function stepCardViewer(step) {
  const count = state.cards.length;
  if (count < 2) return;
  viewerIndex = (viewerIndex + step + count) % count;
  renderCardViewer();
}

$('enable-all-cards').addEventListener('click', () => setAllCardsActive(true));
$('disable-all-cards').addEventListener('click', () => setAllCardsActive(false));
$('card-viewer-prev').addEventListener('click', () => stepCardViewer(-1));
$('card-viewer-next').addEventListener('click', () => stepCardViewer(1));
$('card-viewer-close').addEventListener('click', () => $('card-viewer').close());
$('card-viewer-active').addEventListener('change', () => {
  const card = state.cards[viewerIndex];
  if (!card) return;
  setCardActive(card, $('card-viewer-active').checked);
  updateLibrary();
});
$('card-viewer-edit').addEventListener('click', () => {
  const card = state.cards[viewerIndex];
  $('card-viewer').close();
  if (card) showCardEditor(card);
});
$('card-viewer').addEventListener('click', event => {
  if (event.target === $('card-viewer')) $('card-viewer').close();
});
$('card-viewer').addEventListener('keydown', event => {
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    stepCardViewer(-1);
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    stepCardViewer(1);
  } else if (event.key === 'Escape') {
    // Esc закрывает только просмотр, библиотека под ним остаётся открытой.
    event.preventDefault();
    $('card-viewer').close();
  }
});
$('library-dialog').addEventListener('cancel', event => {
  if ($('card-viewer').open) event.preventDefault();
});
$('card-viewer').addEventListener('close', () => {
  viewerIndex = -1;
  $('card-viewer-image').removeAttribute('src');
});

function showCardEditor(card) {
  cardDraft = { id: card?.id, target: card?.target };
  $('card-form-title').textContent = card ? 'Изменить карточку' : 'Новая карточка';
  $('card-name').value = card?.name || '';
  $('card-words').value = card?.words.join(', ') || '';
  $('card-image').value = '';
  $('card-preview').hidden = !card;
  if (card) $('card-preview').src = card.target;
  else $('card-preview').removeAttribute('src');
  $('delete-card').hidden = !card;
  $('save-card').disabled = false;
  cardNotice();
  $('card-form').hidden = false;
  $(card ? 'card-name' : 'card-image').focus();
}

function hideCardEditor() {
  cardDraft = null;
  $('card-form').hidden = true;
}

function storeLibrary() {
  save();
  hideCardEditor();
  renderLibrary();
  render();
}

$('library').addEventListener('click', () => {
  hideCardEditor();
  renderLibrary();
  $('library-dialog').showModal();
});
$('close-library').addEventListener('click', () => $('library-dialog').close());
$('library-dialog').addEventListener('close', hideCardEditor);
$('add-card').addEventListener('click', () => showCardEditor());
$('cancel-card').addEventListener('click', hideCardEditor);
$('card-image').addEventListener('change', async () => {
  const file = $('card-image').files?.[0];
  const draft = cardDraft;
  if (!file || !draft) return;
  $('save-card').disabled = true;
  cardNotice();
  try {
    const target = await jpegFromFile(file);
    if (cardDraft !== draft) return;
    draft.target = target;
    $('card-preview').src = target;
    $('card-preview').hidden = false;
    if (!$('card-name').value.trim()) $('card-name').value = file.name.replace(/\.[^.]+$/, '').slice(0, 70);
  } catch (error) {
    if (cardDraft === draft) cardNotice(error.message);
  } finally {
    if (cardDraft === draft) $('save-card').disabled = false;
  }
});
$('card-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!cardDraft) return;
  const name = $('card-name').value.trim();
  const words = unique($('card-words').value.split(/[,;\n]+/));
  if (!cardDraft.target || !name) return cardNotice('Укажите название и загрузите картинку.');
  if (words.length > 20 || words.some(word => word.length > 60)) {
    return cardNotice('До 20 запрещённых слов или фраз, не более 60 символов на каждое.');
  }
  if (state.cards.some(card => card.id !== cardDraft.id && card.target === cardDraft.target)) {
    return cardNotice('Эта картинка уже есть в библиотеке.');
  }
  const previous = state.cards.findIndex(item => item.id === cardDraft.id);
  // Сохраняем поля карточки, которых нет в форме, например флаг active.
  const card = { ...state.cards[previous], ...cardDraft, id: cardDraft.id || crypto.randomUUID(), name, words };
  if (previous < 0) state.cards.push(card);
  else state.cards[previous] = card;
  storeLibrary();
});
$('delete-card').addEventListener('click', () => {
  const card = state.cards.find(item => item.id === cardDraft?.id);
  if (!card || !confirm('Удалить карточку «' + card.name + '» из библиотеки?')) return;
  state.cards = state.cards.filter(item => item.id !== card.id);
  storeLibrary();
});

function formatModel(model, effort) {
  return effort ? model + ' (' + effort + ')' : model;
}

function describeImageSource({ imageProvider, imageModel }) {
  if (imageProvider === 'openrouter') return 'OpenRouter · ' + (imageModel || 'модель не записана');
  if (imageProvider === 'codex') return 'Codex · ImageGen';
  if (imageProvider === 'file') return 'загружена ведущим';
  return '';
}

function describeJudge(evaluation, attempt) {
  const details = [];
  if (evaluation.model) details.push('Судья: ' + formatModel(evaluation.model, evaluation.reasoningEffort));
  if (attempt.wordModel) details.push('Слова: ' + formatModel(attempt.wordModel, attempt.wordReasoningEffort));
  const imageSource = describeImageSource(attempt);
  if (imageSource) details.push('Картинка: ' + imageSource);
  const images = evaluation.imageFingerprints;
  if (images?.original && images.generated) {
    details.push('Оригинал ' + images.original.slice(0, 10) + ' · результат ' + images.generated.slice(0, 10));
  }
  return details.join(' · ');
}

function historyPictures(pictures) {
  const pair = build('', 'div', 'history-pictures');
  for (const [label, source] of [['Оригинал', pictures.original], ['Картинка ИИ', pictures.generated]]) {
    const figure = document.createElement('figure');
    const image = document.createElement('img');
    image.src = source;
    image.alt = label;
    image.loading = 'lazy';
    const caption = build(label, 'figcaption');
    image.addEventListener('error', () => { caption.textContent = label + ' · файл отсутствует'; }, { once: true });
    figure.append(image, caption);
    pair.append(figure);
  }
  return pair;
}

$('open-history').addEventListener('click', () => {
  const players = new Map(state.players.map(player => [player.id, player.name]));
  const entries = state.attempts.slice().reverse().map(attempt => {
    const history = build('', 'article', 'history-item');
    const line = build('', 'header', 'history-line');
    const label = [players.get(attempt.playerId) || attempt.playerId, attempt.cardName].filter(Boolean).join(' · ');
    line.append(build(label, 'strong'), build(attempt.score + '% · ' + attempt.points + ' очк.', 'strong'));
    history.append(line);
    if (attempt.pictures) history.append(historyPictures(attempt.pictures));
    const result = attempt.evaluation;
    if (!result) {
      history.append(build('Для этого хода сохранён итоговый процент.', 'p'));
      return history;
    }
    history.append(
      build('Сюжет ' + result.scene + '% · композиция ' + result.layout + '% · внешний вид ' + result.appearance + '%', 'p'),
      build(result.verdict, 'p'),
    );
    if (attempt.violations?.length) {
      history.append(build('Запрещённые слова: ' + attempt.violations.join(', ') +
        '. Списано очков: ' + (attempt.score - attempt.points) + '.' +
        (attempt.allWordsSpoken ? ' Прозвучал весь список.' : ''), 'p'));
    }
    const meta = describeJudge(result, attempt);
    if (meta) history.append(build(meta, 'small'));
    return history;
  });
  $('history-list').replaceChildren(...entries);
  $('history-dialog').showModal();
});
$('close-history').addEventListener('click', () => $('history-dialog').close());
$('open-scoreboard').addEventListener('click', () => {
  renderRanking();
  $('scoreboard-dialog').showModal();
});
$('close-scoreboard').addEventListener('click', () => $('scoreboard-dialog').close());

$('fallback-image').addEventListener('click', () => $('result-file').click());
$('result-file').addEventListener('change', async () => {
  const file = $('result-file').files?.[0];
  $('result-file').value = '';
  const round = state.round;
  if (!file || phase !== 'failed' || !round?.prompt || round.generated) return;
  try {
    const image = await jpegFromFile(file);
    if (phase !== 'failed' || state.round !== round || round.generated) return;
    round.generated = image;
    round.imageProvider = 'file';
    delete round.imageModel;
    save();
    void processRound();
  } catch (error) {
    if (phase === 'failed' && state.round === round) transition('failed', error.message);
  }
});

$('start').addEventListener('click', () => {
  if (phase === 'recording') stopRecording?.();
  else if (phase === 'typing') finishTextRound();
  else if (phase === 'ready') void recordRound();
  else if (phase === 'scored') resetTurn(true);
  else if (phase === 'demo') restoreTurn();
  else if (phase === 'failed') {
    if (state.round?.needsDescription || !retry) openDescription();
    else retry?.();
  }
});
$('stop-generation').addEventListener('click', () => {
  if (!cancelImageGeneration()) return;
  render();
  $('announcement').textContent = 'Останавливаем генерацию';
});
function openDescription() {
  if (!state.round || phase === 'demo') return;
  const transcript = state.round.transcript;
  $('text-title').textContent = transcript ? 'Расшифровка хода' : 'Описание картинки';
  $('description-hint').hidden = !state.round?.needsDescription;
  $('description').value = transcript || '';
  $('text-dialog').showModal();
  $('description').focus();
}
$('manual').addEventListener('click', () => phase === 'ready' ? void startTextRound() : openDescription());
$('edit-transcript').addEventListener('click', openDescription);
$('new-turn').addEventListener('click', () => resetTurn());
$('close-text').addEventListener('click', () => $('text-dialog').close());
$('text-form').addEventListener('submit', event => {
  event.preventDefault();
  const transcript = $('description').value.trim();
  const round = state.round;
  if (!transcript || !round) return;
  if (state.round?.needsDescription && state.round.transcript === transcript) {
    $('description').focus();
    return;
  }
  $('text-dialog').close();
  if (round.transcript === transcript) {
    if (phase === 'failed' && !processing) void processRound();
    return;
  }
  round.revision = (round.revision || 0) + 1;
  round.transcript = transcript;
  delete round.prompt;
  delete round.violations;
  delete round.needsWordReview;
  delete round.needsDescription;
  delete round.generated;
  delete round.imageProvider;
  delete round.imageModel;
  delete round.evaluation;
  timeLeft = 0;
  save();
  if (processing) {
    cancelImageGeneration();
    transition('preparing');
  }
  else void processRound();
});

if (window.location.protocol !== 'file:') {
  const [saved, status] = await Promise.allSettled([load(), api('status')]);
  if (saved.status === 'fulfilled' && saved.value) state = restoreSavedGame(saved.value);
  if (status.status === 'fulfilled') engines = status.value;
  restoreTurn();
  await archiveLastRound();
  if (saved.status === 'rejected') {
    roundError = 'Браузер заблокировал локальное сохранение. Игра доступна до закрытия страницы.';
    renderError();
  }
  $('launch-page').hidden = true;
  $('game').hidden = false;
}
