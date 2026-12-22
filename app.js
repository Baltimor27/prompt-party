import { baseCards, getLanguage, localizeCard, preserveCardDefaults, rememberLanguage, t, tr, translateError, translatePage } from './i18n.mjs';
import { isRetiredLibraryCard, libraryCards, mergeLibraryCards } from './library-cards.mjs';

import { validBackupState } from './backup.mjs';

const $ = id => document.getElementById(id);
const original = baseCards[0].target;
const penaltyPerWord = 15;
const starterCards = [...baseCards, ...libraryCards];

translatePage(document);
const demoText = t('Реалистичный горизонтальный снимок. На бордовом фоне сидит полосатый усатый зверёк с золотым конусом на голове. Слева от него хвойное деревце с огоньками, справа серебристая сфера из зеркалец. Под ними узорчатый ковёр.');
const demoRound = {
  target: original,
  words: localizeCard(baseCards[0]).words,
  generated: '/assets/demo.jpg',
  transcript: demoText,
  prompt: demoText,
  violations: [],
  evaluation: {
    score: 91,
    scene: 94,
    layout: 91,
    appearance: 78,
    verdict: t('Совпали сюжет и расположение объектов. В результате кот серо-коричневый, шар крупнее, а у ёлки меньше украшений.'),
  },
};

const initialState = {
  cards: starterCards,
  seededLibraryIds: libraryCards.map(card => card.id),
  dealtCardIds: [],
  duration: 35,
  audioApp: null,
  speechLanguage: 'auto',
  zeroWhenAllWords: true,
  // Порядок выдачи: 'random' или 'library'. У старых сохранений поля нет, остаётся случайная выдача.
  dealOrder: 'random',
  // Раундов в турнире: целое 1–20 или null — без ограничения, пока есть карточки. У старых сохранений поля нет.
  roundLimit: null,
  // ISO-время досрочного завершения ведущим или null. Блокирует новые ходы до «Продолжить турнир».
  finishedAt: null,
  players: [],
  playerId: '',
  attempts: [],
  round: null,
};
const stages = {
  ready: [t('До старта'), t('Ждём описание'), t('После хода здесь появится картинка ИИ')],
  arming: [t('Микрофон'), t('Включаем микрофон'), t('Разрешите запись в браузере')],
  'arming-app': [t('Источник звука'), t('Подключаем приложение'), t('При первом запуске система может попросить разрешение')],
  dealing: [t('Подготовка'), t('Готовим карточку'), t('Картинка откроется вместе с таймером')],
  resetting: [t('Подготовка'), t('Завершаем ход'), t('Следующая карточка откроется на старте')],
  recording: [t('Идёт запись'), t('Записываем описание'), t('Можно закончить ход досрочно')],
  typing: [t('Ответ текстом'), t('Ждём описание'), t('Время на ответ идёт')],
  transcribing: [t('Обработка'), t('Распознаём речь'), t('Готовим расшифровку записи')],
  preparing: [t('Обработка'), t('Готовим промпт'), ''],
  generating: [t('Обработка'), t('Рисуем картинку'), ''],
  judging: [t('Сравнение'), t('Сравниваем картинки'), t('Оцениваем сюжет, композицию и внешний вид')],
  failed: [t('Пауза'), t('Шаг прерван'), t('Можно повторить или начать новый ход')],
  scored: [t('Готово'), '', ''],
  demo: [t('Пример хода'), '', ''],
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
let storageError = '';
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

async function save(snapshot = state) {
  if (!db) return false;
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('game', 'readwrite');
      transaction.objectStore('game').put(snapshot, 'current');
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
    if (storageError) {
      storageError = '';
      renderError();
    }
    return true;
  } catch {
    storageError = t('Не удалось сохранить игру в браузере. Результат доступен до закрытия страницы.');
    renderError();
    return false;
  }
}

async function api(path, body, signal) {
  const options = body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': body instanceof Blob ? body.type : 'application/json' },
    body: body instanceof Blob ? body : JSON.stringify(body),
  };
  if (body instanceof Blob) options.headers['X-Game-Language'] = state.round?.language || 'ru';
  const response = await fetch('/api/' + path, { ...options, signal });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(translateError(result.error) || t('Ошибка запроса.'));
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
    // Время хода закончилось: по таймеру или досрочно.
    if (['recording', 'typing'].includes(phase)) playSound('gong');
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
  $('processing-time').textContent = t('Прошло ') + formatDuration(elapsed) +
    (limit ? t(' · лимит ') + formatDuration(Math.ceil(limit / 1000)) : '');
}

function renderProcessingProgress() {
  const steps = processingStages.indexOf(phase);
  const total = processingStages.length - 1;
  $('clock').hidden = steps >= 0;
  $('processing-progress').hidden = steps < 0;
  if (steps < 0) return;
  $('processing-name').textContent = phase === 'scored' ? t('Ход обработан') : stages[phase][1];
  $('processing-percent').textContent = Math.round(100 * steps / total) + '%';
  $('processing-bar').value = steps;
  $('processing-count').textContent = t('Завершено ') + steps + t(' из ') + total + t(' этапов');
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

// Раунд — круг, в котором каждый текущий участник делает один зачётный ход (попытка в state.attempts).
// Демо и прерванный ход без оценки в счёт не идут. Раунд сыгран, когда у всех текущих участников не меньше N ходов.
function roundLimit() {
  const limit = Number(state.roundLimit);
  return Number.isInteger(limit) && limit >= 1 ? limit : null;
}

function turnCounts(excludeId = null) {
  const counts = new Map(state.players.map(player => [player.id, 0]));
  for (const attempt of state.attempts) {
    if (attempt.id !== excludeId && counts.has(attempt.playerId)) counts.set(attempt.playerId, counts.get(attempt.playerId) + 1);
  }
  return counts;
}

// excludeId убирает из подсчёта ход на экране, чтобы показать раунд, в котором он сыгран.
function tournamentProgress(excludeId = null) {
  const counts = turnCounts(excludeId);
  const values = [...counts.values()];
  const limit = roundLimit();
  const completed = values.length ? Math.min(...values) : 0;
  const allRoundsPlayed = limit !== null && values.length > 0 && completed >= limit;
  const behind = values.some(count => count > completed)
    ? state.players.filter(player => counts.get(player.id) === completed).map(player => player.name) : [];
  return {
    counts,
    limit,
    completed,
    round: completed + 1,
    turn: values.filter(count => count > completed).length + 1,
    players: values.length,
    allRoundsPlayed,
    finishedEarly: Boolean(state.finishedAt),
    finished: allRoundsPlayed || Boolean(state.finishedAt),
    behind,
  };
}

function roundsWord(count) {
  return plural(count, t('раунд'), t('раунда'), t('раундов'));
}

function roundsAfterOf(count) {
  return getLanguage() === 'en' ? roundsWord(count) : plural(count, 'раунда', 'раундов', 'раундов');
}

function progressLabel(progress) {
  if (progress.finished) {
    return t('Турнир завершён · ') + (progress.limit
      ? progress.completed + t(' из ') + progress.limit + ' ' + roundsAfterOf(progress.limit)
      : progress.completed + ' ' + roundsWord(progress.completed));
  }
  const round = t('Раунд ') + progress.round + (progress.limit ? t(' из ') + progress.limit : '');
  return progress.players ? round + t(' · ход ') + progress.turn + t(' из ') + progress.players : round;
}

function finishedMessage(progress) {
  if (!progress.finished) return '';
  if (progress.allRoundsPlayed) {
    return t('Турнир завершён: ') + (progress.limit === 1 ? t('сыгран 1 раунд') : t('сыграны все ') + progress.limit + ' ' + roundsWord(progress.limit)) +
      t('. Подведите итоги или увеличьте число раундов в настройках.');
  }
  return t('Турнир завершён досрочно') + (progress.limit ? t(': сыграно ') + progress.completed + t(' из ') + progress.limit + ' ' + roundsAfterOf(progress.limit) : '') +
    t('. Новые ходы не начинаются — нажмите «Продолжить турнир», чтобы вернуться к игре.');
}

function restoreSavedGame(saved) {
  const restored = { ...structuredClone(initialState), ...saved };
  if (!Array.isArray(saved.cards)) {
    if (saved.target && saved.target !== original) {
      restored.cards = [...restored.cards, {
        id: 'imported-original',
        name: t('Моя карточка'),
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
  Object.assign(restored, mergeLibraryCards(restored.cards, saved.seededLibraryIds));
  // Старые сохранения и копии без полей раундов: без ограничения и не завершён.
  const limit = Number(restored.roundLimit);
  restored.roundLimit = Number.isInteger(limit) && limit >= 1 && limit <= 20 ? limit : null;
  restored.finishedAt = typeof restored.finishedAt === 'string' && restored.finishedAt ? restored.finishedAt : null;
  const last = restored.round;
  if (last?.evaluation) {
    restored.attempts = restored.attempts.map(attempt => attempt.id === last.id && !attempt.evaluation
      ? { ...attempt, cardName: last.cardName, evaluation: last.evaluation, violations: last.violations }
      : attempt);
  }
  if (last && isRetiredLibraryCard(last.cardId, last.target)) {
    if (!last.evaluation) {
      // Незачтённый ход с удалённой карточкой нельзя продолжить.
      restored.round = null;
    } else if (isRetiredLibraryCard(null, last.target)) {
      const archivedOriginal = restored.attempts.find(attempt => attempt.id === last.id)?.pictures?.original;
      restored.round = archivedOriginal ? { ...last, target: archivedOriginal } : null;
    }
  }
  return restored;
}

function plural(count, one, few, many) {
  if (getLanguage() === 'en') return Math.abs(count) === 1 ? one : many;
  const tens = Math.abs(count) % 100;
  const units = tens % 10;
  if (tens > 10 && tens < 20) return many;
  if (units === 1) return one;
  if (units > 1 && units < 5) return few;
  return many;
}

function pointsWord(count) {
  return plural(count, t('очко'), t('очка'), t('очков'));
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
  return (Number.isFinite(turn.score) ? turn.score + '%' : '—') + (turn.words ? ' · −' + turn.words + (getLanguage() === 'en' && turn.words === 1 ? ' word' : t(' сл.')) : '');
}

function turnDescription(turn) {
  return t('Ход ') + turn.number + ' — ' + turn.points + ' ' + pointsWord(turn.points) +
    (Number.isFinite(turn.score) ? t(', сходство ') + turn.score + '%' : '') +
    t(', запретных слов: ') + turn.words +
    (turn.allWordsSpoken ? t(', прозвучал весь список') : '') +
    (turn.cardName ? ' · ' + turn.cardName : '');
}

function placeBadge(player) {
  const badge = build(player.place ?? '—', 'span', 'rank-place');
  if (player.place && player.place <= 3) badge.classList.add('medal-' + player.place);
  badge.setAttribute('aria-label', player.place ? tr('{0} место', player.place) : t('ещё без места'));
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
    player.id === currentId ? build(t('ходит'), 'span', 'current-tag') : null);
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
    card.append(build(t('Ещё не ходил'), 'p', 'rank-waiting'));
    return card;
  }
  const words = build(player.words ? t('Запретных: ') + player.words : t('Без запретных'), 'span', 'rank-words');
  words.classList.toggle('has-words', player.words > 0);
  card.append(node('div', 'rank-stats',
    similarityMeter(player.average),
    build(t('Сходство ') + player.average + '%', 'span', 'rank-average'),
    words,
  ));
  card.append(node('ol', 'turn-chips', ...player.turns.map(turn => {
    const chip = node('li', 'turn-chip', build(t('Ход ') + turn.number, 'span'), build(turn.points, 'strong'), build(turnSummary(turn), 'small'));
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
    build(t('Место'), 'th', 'place-column'),
    build(t('Участник'), 'th', 'player-column'),
    ...Array.from({ length: columns }, (_, index) => build(t('Ход ') + (index + 1), 'th', 'turn-cell')),
    build(t('Сходство'), 'th', 'average-column'),
    build(t('Запретные'), 'th', 'words-column'),
    build(t('Итого'), 'th', 'total-column'),
  );
  head.querySelectorAll('th').forEach(cell => cell.setAttribute('scope', 'col'));
  const rows = ranking.map(player => {
    const row = node('tr');
    row.dataset.playerId = player.id;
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
  const progress = tournamentProgress();
  $('scoreboard-summary').textContent = ranking.length + ' ' + plural(ranking.length, t('участник'), t('участника'), t('участников')) +
    ' · ' + played + ' ' + plural(played, t('ход'), t('хода'), t('ходов')) +
    (!ranking.length ? '' : progress.finished ? t(' · турнир завершён')
      : progress.limit ? t(' · раунд ') + progress.round + t(' из ') + progress.limit : '');
  $('scoreboard-empty').textContent = ranking.length
    ? t('Ходов пока нет. Таблица заполнится после первого хода.')
    : t('Добавьте участников, чтобы начать турнир.');
  $('scoreboard-empty').hidden = played > 0;
  $('scoreboard-table').hidden = !ranking.length;
}

function renderRanking() {
  const ranking = tournamentStandings();
  const currentId = tournamentProgress().finished ? null : state.playerId;
  $('ranking').replaceChildren(...ranking.map(player => renderRankCard(player, currentId)));
  // Во время анимации перестановки таблицей управляет showScoreboardMove().
  if (!scoreboardHold) renderScoreboard(ranking, currentId);
  $('player-count').textContent = state.players.length;
  $('empty-ranking').hidden = ranking.length > 0;
  $('ranking').hidden = !ranking.length;
  $('open-history').hidden = !state.attempts.length;
  renderFinishButton();
  document.querySelectorAll('[data-export]').forEach(button => { button.disabled = !ranking.length; });
}

// Досрочное завершение доступно без активного хода: до старта или после оценки.
function renderFinishButton() {
  const progress = tournamentProgress();
  const button = $('finish-tournament');
  const resume = progress.finishedEarly;
  button.hidden = !resume && progress.allRoundsPlayed;
  button.textContent = resume ? t('Продолжить турнир') : t('Завершить турнир');
  button.classList.toggle('resume', resume);
  button.disabled = !state.players.length || !['ready', 'scored'].includes(phase);
  button.title = button.disabled && state.players.length ? t('Доступно, когда нет активного хода') : '';
}

function renderError() {
  $('round-error').hidden = !roundError && !storageError;
  $('round-error').textContent = [roundError, storageError].filter(Boolean).join(' ');
}

function generator() {
  return engines.imageGenerator || { provider: 'codex', label: 'ImageGen', hasKey: false };
}

function preparation() {
  return engines.preparation || { provider: 'codex', label: 'GPT-6 Luna', shortLabel: 'Luna' };
}

// provider — выбор ведущего, mode — фактический режим на сервере: auto без токена OpenRouter работает как codex.
// Старый сервер без поля judge судит только через Codex.
function judging() {
  return engines.judge || { provider: 'codex', mode: 'codex', label: 'GPT-6.1 Terra', shortLabel: 'Terra' };
}

// Этапы хода, которым обязательно нужен токен OpenRouter. Режиму auto токен нужен только для запасного судьи.
function openRouterSteps(prepareProvider = preparation().provider, imageProvider = generator().provider, judgeProvider = judging().provider) {
  return [prepareProvider === 'openrouter' && t('подготовки'), imageProvider === 'openrouter' && t('генерации'),
    judgeProvider === 'openrouter' && t('оценки')].filter(Boolean);
}

function listWords(words) {
  return words.length > 1 ? words.slice(0, -1).join(', ') + t(' и ') + words.at(-1) : words[0] || '';
}

function describeJudging(judge = judging(), hasKey = generator().hasKey) {
  const openRouter = judge.label + t(' через OpenRouter');
  if (judge.provider === 'openrouter') return t('Картинки оценивает ') + openRouter + '.';
  if (judge.provider === 'codex') return t('Картинки оценивает Codex, запасного судьи нет.');
  return hasKey ? t('Картинки оценивает Codex, при лимите ChatGPT или сбое — ') + openRouter + '.'
    : t('Картинки оценивает Codex. Запасной судья OpenRouter включится, когда появится токен.');
}

function needsCodex() {
  return preparation().provider === 'codex' || generator().provider === 'codex' ||
    judging().provider === 'codex' || (judging().provider === 'auto' && !generator().hasKey);
}

function needsOpenRouterKey() {
  return openRouterSteps().length > 0 && !generator().hasKey;
}

function keyNeeded(steps) {
  return t('Для ') + listWords(steps) + t(' через OpenRouter вставьте токен или выберите Codex.');
}

function describeKey({ hasKey, keyHint, keySource }) {
  if (!hasKey) return t('Токен OpenRouter не указан.');
  const hint = keyHint ? ' …' + keyHint : '';
  return keySource === 'env' ? t('Токен') + hint + t(' взят из .env.') : t('Токен') + hint + t(' сохранён на этом компьютере.');
}

function renderEngines() {
  const { codex, speech, model } = engines;
  const image = generator();
  const prepare = preparation();
  $('connection-label').textContent = !codex && needsCodex() ? t('Проверить вход в Codex')
    : needsOpenRouterKey() ? t('Нужен токен OpenRouter')
      : [prepare.shortLabel, image.label, speech ? 'Whisper ' + t(model) : t('ввод текстом')].join(' · ');
  $('connection').classList.toggle('connected', (codex || !needsCodex()) && !needsOpenRouterKey());
}

// The header reflects saved settings. Diagnostics must follow the open form,
// including a provider change that the host has not saved yet.
function renderDiagnostics(checked = false, reachable = false) {
  const { codex, speech, model, whisperReady, ffmpegReady, modelReady } = engines;
  const image = generator();
  const judge = $('judge-provider').value;
  const draftKey = $('openrouter-key').value.trim();
  const hasKey = Boolean(draftKey || image.hasKey);
  const steps = formOpenRouterSteps();
  const lines = [];
  if (reachable && usesRouterInForm()) lines.push(t('Соединение с OpenRouter установлено.'));
  if (steps.length) {
    lines.push(!hasKey ? keyNeeded(steps) : draftKey
      ? t('OpenRouter · токен введён, но не сохранён.')
      : t('OpenRouter · токен найден.'));
  }
  if ($('prepare-provider').value === 'codex' || $('image-provider').value === 'codex' || judge === 'codex' || judge === 'auto') {
    lines.push(codex ? t('Вход через ChatGPT активен.')
      : judge === 'auto' && hasKey && steps.length === 2
        ? t('Нет входа в ChatGPT. Оценку подхватит OpenRouter.')
        : t('Войдите в Codex через ChatGPT на этом компьютере.'));
  }
  const missing = [!whisperReady && 'whisper-cli', !ffmpegReady && 'FFmpeg', !modelReady && t('модель Whisper')].filter(Boolean);
  lines.push(speech ? tr('Whisper {0} · локальная расшифровка.', t(model))
    : whisperReady !== undefined && missing.length ? tr('Не найдено: {0}.', missing.join(', '))
      : t('Для записи нужны whisper.cpp, модель Whisper и FFmpeg.'));
  if (modelChanges()) lines.push(t('Изменения вступят в силу после сохранения.'));
  if (steps.length || (judge === 'auto' && hasKey)) lines.push(t('Действительность токена и баланс не проверяются.'));
  $('engine-status').textContent = lines.join('\n');
  $('check-local').textContent = checked ? t('Проверено') : t('Проверить');
}

function stageCaption(name) {
  if (name === 'preparing') return t('Проверяем запрещённые слова через ') + preparation().label;
  if (name === 'judging') {
    const judge = judging();
    return stages.judging[2] + (judge.mode === 'openrouter' ? t(' через ') + judge.label
      : judge.mode === 'auto' ? t(' · Codex, запасной — ') + judge.label : t(' через Codex'));
  }
  if (name !== 'generating') return stages[name][2];
  const image = generator();
  return t('Ждём ответ ') + (image.provider === 'openrouter' ? image.label + t(' через OpenRouter') : 'ImageGen');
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
  $('language').disabled = busy() || phase === 'failed';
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
  const progress = tournamentProgress();
  // Ход на экране (идущий или оценённый) показываем в том раунде, где он сыгран.
  const shownProgress = !demo && round ? tournamentProgress(round.id) : progress;
  const finished = !demo && progress.finished && ['ready', 'scored'].includes(phase);
  $('round-name').replaceChildren(build('✦'), document.createTextNode(' ' + (demo ? t('Демо-раунд')
    : round ? progressLabel({ ...shownProgress, finished: false }) : progressLabel(progress))));
  renderEngines();
  $('connection').disabled = $('settings').disabled = $('library').disabled = busy();
  $('demo').disabled = busy() || phase === 'failed';
  $('edit-players').disabled = $('edit-duration').disabled = busy() || demo;
  $('edit-duration').textContent = state.duration + t(' сек');
  $('covered-picture').hidden = Boolean(round?.target);
  $('target').hidden = !round?.target;
  if (round?.target) $('target').src = round.target;
  else $('target').removeAttribute('src');
  $('result-tag').hidden = !demo;
  $('result-placeholder').hidden = Boolean(round?.generated);
  $('generated').hidden = !round?.generated;
  if (round?.generated) $('generated').src = round.generated;
  else $('generated').removeAttribute('src');
  $('placeholder-title').textContent = needsDescription ? t('Нужно описание') : stages[phase][1];
  $('placeholder-caption').textContent = needsDescription ? t('Картинка появится после описания') : stageCaption(phase);
  const violations = round?.violations || [];
  const wordTags = words.length ? words.map(word => build(word, 'span', violations.includes(word) ? 'word hit' : 'word'))
    : [build(t('Запрещённых слов нет'), 'span', 'no-words')];
  if (round) $('taboo-words').replaceChildren(...wordTags);
  else {
    const cover = build(t('Откроются на старте'), 'span', 'no-words');
    const silhouettes = build('', 'span', 'covered-words');
    silhouettes.setAttribute('aria-hidden', 'true');
    silhouettes.append(...Array.from({ length: 5 }, () => build('█████', 'span', 'word')));
    $('taboo-words').replaceChildren(silhouettes, cover);
  }
  $('penalty-rate').textContent = rate === null ? t('0 очков') : '−' + rate + t(' очков');
  $('penalty-explanation').textContent = rate === null ? t('за любое запрещённое слово') : t('за каждое разное слово · повторы считаются один раз');
  $('full-list-rule').hidden = !zeroWhenAllWords || Boolean(round && !distinctForbiddenWords(words).size);
  $('violation').hidden = violations.length === 0;
  $('violation').textContent = t('Прозвучали: ') + violations.join(', ') + '.' +
    (points === undefined ? '' : t(' Списано очков: ') + (score - points) + '.') +
    (points !== undefined && attempt?.allWordsSpoken ? t(' Прозвучал весь список.') : '');
  $('player').replaceChildren(...(state.players.length
    ? state.players.map(player => new Option(player.name, player.id))
    : [new Option(t('Добавьте участников'), '')]));
  $('player').value = state.playerId;
  $('player').disabled = locked || completed || !state.players.length;
  $('start').disabled = busy() && !['recording', 'typing'].includes(phase);
  $('start').hidden = phase === 'generating';
  const stoppingGeneration = Boolean(imageGeneration?.cancellation);
  $('stop-generation').hidden = phase !== 'generating';
  $('stop-generation').disabled = stoppingGeneration;
  $('stop-generation-label').textContent = stoppingGeneration ? t('Останавливаем…') : t('Остановить генерацию');
  $('manual').hidden = (phase === 'ready' && finished) ||
    (!['ready', 'transcribing'].includes(phase) && !(phase === 'failed' && !round?.generated && !needsDescription));
  $('manual').textContent = phase === 'ready' ? t('Старт с текстом') : round?.transcript ? t('Проверить расшифровку') : t('Ввести текстом');
  $('timed-text').hidden = phase !== 'typing';
  $('transcript-panel').hidden = !round?.transcript;
  $('transcript').textContent = round?.transcript || '';
  $('edit-transcript').hidden = demo;
  $('fallback-image').hidden = phase !== 'failed' || !round?.prompt || Boolean(round.generated);
  $('new-turn').hidden = phase !== 'failed';
  $('start').classList.toggle('finale-start', finished);
  $('start').querySelector('.button-icon').textContent = finished ? '♛' : '▶';
  $('start-label').textContent = finished ? t('Подвести итоги') : ({
    recording: t('Закончить запись'),
    typing: t('Закончить ответ'),
    scored: t('Следующий ход'),
    demo: t('Завершить демо'),
    failed: needsDescription ? t('Проверить расшифровку') : retry ? t('Повторить шаг') : t('Ввести текстом'),
  })[phase] || (busy() ? stages[phase][1] : t('Запустить раунд'));
  $('round-audio-source').textContent = t('Источник звука: ') + (state.audioApp?.name || t('микрофон'));
  $('deck-status').textContent = t('Карточек осталось: ') + playableCards().length + t(' из ') + state.cards.filter(isCardActive).length;
  $('tournament-status').hidden = !finished;
  $('tournament-status').textContent = finished ? finishedMessage(progress) : '';
  renderError();
  renderClock();
  renderProcessingProgress();
  renderRanking();
  $('evaluation').hidden = !round?.evaluation;
  if (round?.evaluation) {
    const { scene, layout, appearance, verdict } = round.evaluation;
    $('score').textContent = score + '% · ' + points + t(' очк.');
    $('metrics').replaceChildren(...[[t('Сюжет'), scene], [t('Композиция'), layout], [t('Внешний вид'), appearance]].map(([label, value]) => {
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
  const progress = tournamentProgress();
  if (progress.finished) {
    transition('ready');
    return null;
  }
  if (progress.limit && progress.counts.get(state.playerId) >= progress.limit) {
    const waiting = state.players.filter(player => progress.counts.get(player.id) < progress.limit).map(player => player.name);
    const name = state.players.find(player => player.id === state.playerId)?.name;
    transition('ready', t('У участника «') + name + t('» уже ') + progress.limit + ' ' + plural(progress.limit, t('ход'), t('хода'), t('ходов')) +
      t(' из ') + progress.limit + t('. Выберите того, кто ещё не доиграл: ') + waiting.join(', ') + '.');
    return null;
  }
  if (!engines.codex && needsCodex()) {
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
      ? t('Все невыданные карточки выключены. Включите карточки в библиотеке.')
      : t('Свободные карточки закончились. Добавьте карточку в библиотеку или начните новый турнир.'));
    return null;
  }
  if (state.dealOrder === 'library') return available[0];
  return available[Math.floor(Math.random() * available.length)];
}

function playLanguage() {
  return ['en', 'ru'].includes(state.speechLanguage) ? state.speechLanguage : getLanguage();
}

function startTurn(card) {
  const language = playLanguage();
  card = localizeCard(card, language);
  state.round = {
    language,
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
    throw new Error(t('Не удалось загрузить карточку. Проверьте картинку в библиотеке.'));
  }
}

async function imageData(source) {
  if (source.startsWith('data:')) return source;
  const response = await fetch(source);
  if (!response.ok) throw new Error(t('Не удалось загрузить оригинал.'));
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

async function generateRoundImage(prompt, language) {
  const generation = { id: crypto.randomUUID(), controller: new AbortController(), cancellation: null };
  imageGeneration = generation;
  transition('generating');
  try {
    const result = await api('generate', { id: generation.id, prompt, language }, generation.controller.signal);
    if (!generation.cancellation) return result;
  } catch (error) {
    if (!generation.cancellation) throw error;
  } finally {
    if (generation.cancellation) await generation.cancellation;
    imageGeneration = null;
  }
  throw new Error(t('Генерация остановлена. Описание сохранено.'));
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
  const language = round.language || 'ru';
  const revision = round.revision;
  const current = () => state.round === round && round.revision === revision;
  processing = true;
  retry = () => processRound(audio, recordingId);
  try {
    if (!round.transcript) {
      if (!audio?.size && !recordingId) throw new Error(t('Запись пуста. Начните новый ход.'));
      transition('transcribing');
      const { transcript } = recordingId
        ? await api('application-audio/finish', { id: recordingId, language })
        : await api('transcribe', audio);
      if (!current()) return;
      if (!transcript) throw new Error(t('Речь не распознана. Начните новый ход или введите описание вручную.'));
      round.transcript = transcript;
      await save();
      if (!current()) return;
    }
    if (!round.prompt) {
      transition('preparing');
      const { prompt, violations, needsWordReview, wordModel, wordReasoningEffort } = await api('prepare', { language, transcript: round.transcript, words: round.words });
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
      const { image, provider, model } = await generateRoundImage(round.prompt, language);
      if (!current()) return;
      const jpeg = await normalizeGeneratedImage(image);
      if (!current()) return;
      round.generated = jpeg;
      round.imageProvider = provider;
      round.imageModel = model;
      await save();
      if (!current()) return;
    }
    transition('judging');
    const [target, generated] = await Promise.all([imageData(round.target), imageData(round.generated)]);
    if (!current()) return;
    const { violations, ...evaluation } = await api('judge', {
      language,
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
      language,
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
    // Места до этого хода нужны для анимации перестановки в таблице.
    const standingsBefore = tournamentStandings();
    if (previous < 0) state.attempts.push(attempt);
    else state.attempts[previous] = attempt;
    await save();
    if (!current()) return;
    retry = null;
    transition('scored', archiveError);
    // Только свежая оценка: восстановление после перезагрузки идёт через restoreTurn() без оверлея.
    showResultReveal({ round, attempt, before: standingsBefore });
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
  let tickedSecond = Math.ceil(timeLeft);
  timer = setInterval(() => {
    timeLeft = Math.max(0, (deadline - performance.now()) / 1000);
    const second = Math.ceil(timeLeft);
    if (second !== tickedSecond && second > 0 && second <= 10) playSound(second <= 3 ? 'tick-high' : 'tick');
    tickedSecond = second;
    renderClock();
    if (!timeLeft) finish();
  }, 75);
}

async function recordRound() {
  const card = nextCard();
  if (!card) return;
  if (!engines.speech) {
    state.round = null;
    transition('ready', t('Whisper пока недоступен. Проверьте настройку или введите описание текстом.'));
    return;
  }
  if (state.audioApp && engines.applicationAudio?.supported === false) {
    transition('ready', t('Захват звука приложений недоступен. Выберите микрофон или ввод текстом.'));
    return;
  }
  if (state.audioApp) {
    await recordApplicationRound(card, state.audioApp.id);
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    state.round = null;
    transition('ready', t('Запись недоступна в этом браузере. Введите описание текстом.'));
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
      transition('failed', t('Запись прервалась. Введите текст для этой же карточки.'));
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
      ? t('Разрешите доступ к микрофону в браузере или введите описание текстом.')
      : error.message === t('Не удалось загрузить карточку. Проверьте картинку в библиотеке.')
        ? error.message : t('Микрофон недоступен. Проверьте устройство или введите описание текстом.');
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
  if (!transcript) return transition('failed', t('Текст не введён. Можно продолжить ход с этой же карточкой.'));
  state.round.transcript = transcript;
  save();
  void processRound();
}

async function resetTurn(advance = false) {
  if (advance && state.players.length) {
    // Следующий по порядку; при ограничении раундов пропускаем тех, кто уже сыграл все свои ходы.
    const previous = state.players.findIndex(player => player.id === state.round?.playerId);
    const order = state.players.map((_, index) => state.players[(previous + 1 + index) % state.players.length]);
    const { limit, counts } = tournamentProgress();
    state.playerId = (order.find(player => !limit || counts.get(player.id) < limit) || order[0]).id;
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
    const message = round.needsDescription ? t('В записи нет описания картинки. Уточните расшифровку или начните новый ход.')
      : t('Ход сохранился. Продолжите с последнего выполненного шага.');
    return transition('failed', message);
  }
  if (round) return transition('failed', t('Карточка сохранена. Можно ввести описание вручную.'));
  transition('ready');
}

function showSettings(focus = 'names') {
  $('speech-language').value = state.speechLanguage || 'auto';
  $('names').value = state.players.map(player => player.name).join('\n');
  $('duration').value = state.duration;
  $('zero-when-all-words').checked = state.zeroWhenAllWords;
  $('sound-enabled').checked = soundsEnabled();
  $('sound-volume').value = soundVolume();
  $('deal-order').value = state.dealOrder === 'library' ? 'library' : 'random';
  $('settings-message').hidden = true;
  $('reset-score').disabled = !state.attempts.length && !state.dealtCardIds.length && !state.finishedAt;
  $('round-limit').value = roundLimit() ?? '';
  renderRoundLimitHint();
  const { audioApp } = state;
  $('audio-source').replaceChildren(new Option(t('Микрофон'), ''));
  if (audioApp) $('audio-source').append(new Option(audioApp.name, audioApp.id, true, true));
  showGeneratorFields();
  $('settings-dialog').showModal();
  $(focus).focus();
  void refreshAudioApps();
}

// Подсказка под «Раундов в турнире»: сколько ходов даст ограничение и хватит ли включённых невыданных карточек.
function renderRoundLimitHint() {
  const hint = $('round-limit-hint');
  const names = unique($('names').value.split('\n'));
  const ids = names.map(name => name.toLocaleLowerCase('ru'));
  const limit = $('round-limit').value ? Number($('round-limit').value) : null;
  const cards = playableCards().length;
  const deck = t('в колоде ') + cards + ' ' + plural(cards, t('карточка'), t('карточки'), t('карточек'));
  hint.classList.remove('round-limit-warning');
  if (!limit) {
    hint.textContent = t('Турнир идёт, пока не кончатся карточки: ') + deck + '.';
    return;
  }
  if (!ids.length) {
    hint.textContent = t('Добавьте участников: каждый раунд — по одному ходу на участника.');
    return;
  }
  const counts = new Map(ids.map(id => [id, 0]));
  for (const attempt of state.attempts) if (counts.has(attempt.playerId)) counts.set(attempt.playerId, counts.get(attempt.playerId) + 1);
  // Карточка прерванного хода уже выдана и пойдёт в его повтор.
  const pending = state.round && !state.attempts.some(attempt => attempt.id === state.round.id) && counts.has(state.round.playerId) ? 1 : 0;
  const needed = Math.max(0, [...counts.values()].reduce((sum, count) => sum + Math.max(0, limit - count), 0) - pending);
  const total = limit * ids.length;
  const base = limit + ' ' + roundsWord(limit) + ' × ' + ids.length + ' ' + plural(ids.length, t('участник'), t('участника'), t('участников')) +
    ' = ' + total + ' ' + plural(total, t('ход'), t('хода'), t('ходов')) + '. ';
  if (needed > cards) {
    hint.classList.add('round-limit-warning');
    hint.textContent = base + t('Не хватает карточек: осталось сыграть ') + needed + t(', а ') + deck +
      t('. Включите или добавьте карточки в библиотеке либо уменьшите число раундов.');
    return;
  }
  hint.textContent = base + (needed < total ? t('Осталось сыграть ') + needed + ', ' : t('Карточек хватает: ')) + deck + '.';
}

$('round-limit').addEventListener('change', renderRoundLimitHint);
$('names').addEventListener('input', renderRoundLimitHint);

function showGeneratorFields() {
  const image = generator();
  const models = engines.openRouterModels || [];
  $('prepare-provider').value = preparation().provider;
  $('prepare-provider').querySelector('option[value="openrouter"]').disabled = !engines.preparation;
  $('judge-provider').value = judging().provider;
  $('judge-provider').disabled = !engines.judge;
  $('image-provider').value = image.provider;
  $('image-provider').querySelector('option[value="openrouter"]').disabled = !models.length;
  $('openrouter-model').replaceChildren(...models.map(entry => {
    const label = entry.recommended ? '★ ' + entry.label + ' · ' + t('оптимально для турнира') : entry.label + ' · ' + entry.id;
    return new Option(label, entry.id);
  }));
  $('openrouter-model').value = image.openRouterModel || models[0]?.id || '';
  $('openrouter-key').value = '';
  toggleOpenRouterFields();
}

function renderKeyStatus() {
  const image = generator();
  $('openrouter-key').placeholder = image.hasKey ? t('Оставьте пустым, чтобы не менять токен') : 'sk-or-…';
  $('openrouter-key-status').textContent = $('openrouter-key').value.trim()
    ? t('Новый токен ещё не сохранён.') : describeKey(image);
  $('remove-openrouter-key').hidden = image.keySource !== 'settings';
}

function toggleOpenRouterFields() {
  renderKeyStatus();
  renderDiagnostics();
  const judgeProvider = $('judge-provider').value;
  $('openrouter-model-field').hidden = $('image-provider').value !== 'openrouter';
  $('openrouter-key-field').hidden = !formOpenRouterSteps().length && judgeProvider !== 'auto';
  $('judge-provider-hint').textContent = !engines.judge ? t('Сервер игры запущен до появления выбора судьи. Перезапустите его, чтобы включить запасного судью.')
    : judgeProvider === 'auto' && !generator().hasKey && !$('openrouter-key').value.trim() ? t('Без токена OpenRouter запасного судьи нет: при лимите ChatGPT оценка остановится до сброса.')
      : describeJudging({ ...judging(), provider: judgeProvider }, true) + t(' Выбор действует со следующей оценки.');
}

function usesRouterInForm() {
  return formOpenRouterSteps().length > 0 ||
    ($('judge-provider').value === 'auto' && Boolean(generator().hasKey || $('openrouter-key').value.trim()));
}

function formOpenRouterSteps() {
  return openRouterSteps($('prepare-provider').value, $('image-provider').value, $('judge-provider').value);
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
  const judgeProvider = $('judge-provider').value;
  if (engines.judge && judgeProvider !== judging().provider) changes.judgeProvider = judgeProvider;
  if ((formOpenRouterSteps().length || judgeProvider === 'auto') && apiKey) changes.apiKey = apiKey;
  return Object.keys(changes).length ? changes : null;
}

function describeAudioSource() {
  $('audio-source-status').textContent = !$('audio-source').value ? t('Микрофон записывает голос через браузер.')
    : engines.applicationAudio?.platform === 'darwin'
      ? t('Выбранная программа будет записываться во время хода. macOS может запросить разрешение.')
      : t('Записывается только звук выбранного приложения во время хода.');
}

$('audio-source').addEventListener('change', describeAudioSource);

async function refreshAudioApps() {
  const select = $('audio-source');
  const status = $('audio-source-status');
  const unavailable = engines.applicationAudio?.supported === false;
  $('refresh-audio-apps').hidden = unavailable;
  if (unavailable) {
    status.textContent = t('Захват звука приложений недоступен. Выберите микрофон или ввод текстом.');
    return;
  }
  $('refresh-audio-apps').disabled = true;
  status.textContent = t('Проверяем запущенные приложения…');
  try {
    const { applications } = await api('application-audio/apps');
    const selected = select.selectedOptions[0];
    select.replaceChildren(new Option(t('Микрофон'), ''));
    for (const app of applications) select.append(new Option(app.name, app.id));
    if (selected?.value && !applications.some(app => app.id === selected.value)) select.append(selected);
    select.value = selected?.value || '';
    if (applications.length) describeAudioSource();
    else status.textContent = t('Откройте программу для звонка и обновите список.');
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
    return notice(t('До 30 участников, не более 50 символов на имя.'));
  }
  // Незавершённый ход (пауза после сбоя) запишет очки участнику хода: убрать или переименовать его нельзя.
  const roundPlayer = state.round && phase !== 'scored' ? state.players.find(player => player.id === state.round.playerId) : null;
  if (roundPlayer && !names.some(name => name.toLocaleLowerCase('ru') === roundPlayer.id)) {
    $('names').focus();
    return notice('«' + roundPlayer.name + t('» сейчас делает ход. Оставьте участника в списке, пока ход не оценён, или начните новый ход.'));
  }
  if (!confirmPlayerRemoval(names)) return;
  const changes = modelChanges();
  const steps = formOpenRouterSteps();
  if (steps.length && !changes?.apiKey && !generator().hasKey) {
    $('openrouter-key').focus();
    return notice(keyNeeded(steps));
  }
  const submit = event.submitter || $('settings-form').querySelector('button[type="submit"]');
  if (changes) {
    if (busy()) return notice(t('Модели можно сменить после окончания хода.'));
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
  state.speechLanguage = $('speech-language').value;
  const audioSource = $('audio-source');
  state.audioApp = audioSource.value ? { id: audioSource.value, name: audioSource.selectedOptions[0].text } : null;
  state.zeroWhenAllWords = $('zero-when-all-words').checked;
  state.sounds = $('sound-enabled').checked;
  state.soundVolume = Number($('sound-volume').value);
  state.dealOrder = $('deal-order').value === 'library' ? 'library' : 'random';
  state.roundLimit = $('round-limit').value ? Number($('round-limit').value) : null;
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
  $('check-local').textContent = t('Проверяем…');
  $('settings-message').hidden = true;
  try {
    engines = await api('status');
    renderEngines();
    if (!$('openrouter-model').options.length) showGeneratorFields();
    renderKeyStatus();
    const result = usesRouterInForm() ? await api('check-openrouter', {}) : null;
    renderDiagnostics(true, result?.reachable);
  } catch (error) {
    renderDiagnostics();
    $('engine-status').textContent = error.message + '\n' + $('engine-status').textContent;
  } finally {
    $('check-local').disabled = false;
  }
});
$('image-provider').addEventListener('change', toggleOpenRouterFields);
$('openrouter-model').addEventListener('change', toggleOpenRouterFields);
$('prepare-provider').addEventListener('change', toggleOpenRouterFields);
$('judge-provider').addEventListener('change', toggleOpenRouterFields);
$('openrouter-key').addEventListener('input', toggleOpenRouterFields);
$('remove-openrouter-key').addEventListener('click', async () => {
  if (!confirm(t('Удалить сохранённый токен OpenRouter с этого компьютера?'))) return;
  $('remove-openrouter-key').disabled = true;
  $('settings-message').hidden = true;
  try {
    const saved = await api('image-generator', { removeKey: true });
    await refreshStatus(saved);
    toggleOpenRouterFields();
    notice(generator().hasKey ? t('Токен удалён из настроек. Игра продолжит брать токен из .env.') : t('Токен OpenRouter удалён.'));
  } catch (error) {
    notice(error.message);
  } finally {
    $('remove-openrouter-key').disabled = false;
  }
});

$('finish-tournament').addEventListener('click', async () => {
  if (!['ready', 'scored'].includes(phase)) return;
  if (state.finishedAt) {
    state.finishedAt = null;
    await save();
    render();
    const progress = tournamentProgress();
    $('announcement').textContent = progress.finished ? finishedMessage(progress) : t('Турнир продолжается');
    return;
  }
  const progress = tournamentProgress();
  const rounds = progress.limit
    ? t('Сыграно ') + progress.completed + t(' из ') + progress.limit + ' ' + roundsAfterOf(progress.limit) + '.'
    : t('Сыграно ') + progress.completed + ' ' + plural(progress.completed, t('полный раунд'), t('полных раунда'), t('полных раундов')) + '.';
  const behind = progress.behind.length
    ? t('\nВ раунде ') + progress.round + t(' ещё не ходили: ') + progress.behind.join(', ') + '.' : '';
  if (!confirm(rounds + behind + t('\n\nЗавершить турнир и подвести итоги? Новые ходы не начнутся, пока вы не нажмёте «Продолжить турнир».'))) return;
  if (phase === 'scored') await resetTurn(true);
  state.finishedAt = new Date().toISOString();
  await save();
  render();
  openFinale();
});

$('reset-score').addEventListener('click', () => {
  const turns = state.attempts.length;
  if (!confirm(t('Начать турнир заново?\n\nБудут удалены без возможности отмены: ') + turns + ' ' + plural(turns, t('ход'), t('хода'), t('ходов')) +
    t(' с очками и оценками, текущий ход и отметки о выданных карточках. Участники, библиотека и настройки останутся. ') +
    t('Файлы в папке history/ на сервере не удаляются.\n\nЕсли результаты ещё нужны, сначала сохраните резервную копию.'))) return;
  state.attempts = [];
  state.dealtCardIds = [];
  state.finishedAt = null;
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
$('demo').addEventListener('click', () => {
  if (phase === 'demo') return restoreTurn();
  transition('demo');
  showResultReveal({ round: demoRound, demo: true });
});

async function jpegFromFile(file) {
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type) || file.size > 18_000_000) {
    throw new Error(t('Выберите JPEG, PNG, WebP или GIF размером до 18 МБ.'));
  }
  return rasterJpeg(await toDataUrl(file), 1200);
}

async function normalizeGeneratedImage(source) {
  if (typeof source !== 'string' || !/^data:image\/(?:jpeg|png|webp);base64,/.test(source)) {
    throw new Error(t('Неверный формат или размер картинки.'));
  }
  return rasterJpeg(source, 1536);
}

async function rasterJpeg(source, maxSide) {
  const image = new Image();
  image.src = source;
  try {
    await image.decode();
  } catch {
    throw new Error(t('Не удалось открыть выбранное изображение.'));
  }
  const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const jpeg = canvas.toDataURL('image/jpeg', .88);
  if (!jpeg.startsWith('data:image/jpeg;base64,')) throw new Error(t('Неверный формат или размер картинки.'));
  return jpeg;
}

function cardNotice(message = '') {
  $('card-message').textContent = message;
  $('card-message').hidden = !message;
}

// Библиотека карточек: порядок state.cards сохраняется в IndexedDB.
// Выдача на ход идёт среди включённых невыданных карточек: случайно или по этому порядку (state.dealOrder).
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
  $('library-summary').textContent = t('Активно ') + active + t(' из ') + total + t(' · к выдаче ') + playableCards().length;
  $('enable-all-cards').disabled = active === total;
  $('disable-all-cards').disabled = active === 0;
  $('library-cards').replaceChildren(...state.cards.map((savedCard, index) => {
    const card = localizeCard(savedCard, playLanguage());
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
    handle.title = t('Перетащите, чтобы изменить порядок');

    const preview = libraryButton('', 'library-card-preview', t('Открыть карточку «') + card.name + t('» крупно'), () => openCardViewer(index));
    const image = document.createElement('img');
    image.alt = '';
    image.draggable = false;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.src = card.target;
    preview.append(image);

    const info = build('', 'div', 'library-card-info');
    info.append(build((index + 1) + '. ' + card.name, 'strong'), build(card.words.join(' · ') || t('Без запрещённых слов'), 'p'));
    if (dealt.has(card.id)) info.append(build(t('Уже сыграна'), 'small'));
    else if (!enabled) info.append(build(t('Выключена, не выдаётся'), 'small', 'library-card-off'));

    const toggle = build('', 'label', 'library-card-toggle');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = enabled;
    checkbox.dataset.toggle = card.id;
    checkbox.setAttribute('aria-label', t('Карточка «') + card.name + t('» участвует в игре'));
    checkbox.addEventListener('change', () => {
      setCardActive(savedCard, checkbox.checked);
      updateLibrary('[data-toggle="' + CSS.escape(card.id) + '"]');
    });
    toggle.append(checkbox, build(t('В игре')));

    const order = build('', 'div', 'library-card-order');
    const up = libraryButton('↑', 'button tiny', t('Поднять карточку «') + card.name + '»', () => {
      if (moveCard(index, index - 1)) updateLibrary('[data-move="up"][data-card="' + CSS.escape(card.id) + '"]');
    });
    const down = libraryButton('↓', 'button tiny', t('Опустить карточку «') + card.name + '»', () => {
      if (moveCard(index, index + 1)) updateLibrary('[data-move="down"][data-card="' + CSS.escape(card.id) + '"]');
    });
    up.dataset.move = 'up';
    down.dataset.move = 'down';
    up.dataset.card = down.dataset.card = card.id;
    up.disabled = index === 0;
    down.disabled = index === total - 1;
    order.append(up, down);

    const edit = libraryButton(t('Изменить'), 'button tiny', t('Изменить карточку «') + card.name + '»', () => showCardEditor(card));
    item.append(handle, preview, info, toggle, order, edit);
    return item;
  }));
}

function setAllCardsActive(active) {
  state.cards.forEach(card => setCardActive(card, active));
  updateLibrary();
}

function renderCardViewer() {
  const card = localizeCard(state.cards[viewerIndex], playLanguage());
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
    : [build(t('Без запрещённых слов'), 'li', 'is-empty')]));
  $('card-viewer-active').checked = enabled;
  $('card-viewer-status').textContent = state.dealtCardIds.includes(card.id) ? t('Уже сыграна') : enabled ? '' : t('Выключена, не выдаётся');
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

function showCardEditor(entry) {
  const card = localizeCard(entry, playLanguage());
  cardDraft = { id: card?.id, target: card?.target };
  $('card-form-title').textContent = card ? t('Изменить карточку') : t('Новая карточка');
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
  if (!cardDraft.target || !name) return cardNotice(t('Укажите название и загрузите картинку.'));
  if (words.length > 20 || words.some(word => word.length > 60)) {
    return cardNotice(t('До 20 запрещённых слов или фраз, не более 60 символов на каждое.'));
  }
  if (state.cards.some(card => card.id !== cardDraft.id && card.target === cardDraft.target)) {
    return cardNotice(t('Эта картинка уже есть в библиотеке.'));
  }
  const previous = state.cards.findIndex(item => item.id === cardDraft.id);
  // Сохраняем поля карточки, которых нет в форме, например флаг active.
  const card = { ...state.cards[previous], ...cardDraft, id: cardDraft.id || crypto.randomUUID(), name, words };
  if (previous < 0) state.cards.push(card);
  else state.cards[previous] = preserveCardDefaults(state.cards[previous], card, playLanguage());
  storeLibrary();
});
$('delete-card').addEventListener('click', () => {
  const card = localizeCard(state.cards.find(item => item.id === cardDraft?.id), playLanguage());
  if (!card) return;
  const played = state.dealtCardIds.includes(card.id);
  if (!confirm(t('Удалить карточку «') + card.name + t('» из библиотеки?\n\nКартинка и запретные слова карточки будут удалены без возможности отмены. ') +
    (played ? t('Сыгранные с ней ходы и очки останутся в таблице. ') : '') +
    t('Вернуть карточку можно только из резервной копии.'))) return;
  state.cards = state.cards.filter(item => item.id !== card.id);
  storeLibrary();
});

function formatModel(model, effort) {
  return effort ? model + ' (' + effort + ')' : model;
}

function describeImageSource({ imageProvider, imageModel }) {
  if (imageProvider === 'openrouter') return 'OpenRouter · ' + (imageModel || t('модель не записана'));
  if (imageProvider === 'codex') return 'Codex · ImageGen';
  if (imageProvider === 'file') return t('загружена ведущим');
  return '';
}

// У старых оценок нет judgeProvider: показываем только модель, как раньше.
function describeJudgeModel({ model, reasoningEffort, judgeProvider, judgeFallback }) {
  const name = model ? formatModel(model, reasoningEffort) : t('модель не записана');
  if (judgeProvider === 'openrouter') return 'OpenRouter · ' + name + (judgeFallback ? t(' (запасной)') : '');
  if (judgeProvider === 'codex') return 'Codex · ' + name;
  return name;
}

function describeJudge(evaluation, attempt) {
  const details = [];
  if (evaluation.model || evaluation.judgeProvider) details.push(t('Судья: ') + describeJudgeModel(evaluation));
  if (attempt.wordModel) details.push(t('Слова: ') + formatModel(attempt.wordModel, attempt.wordReasoningEffort));
  const imageSource = describeImageSource(attempt);
  if (imageSource) details.push(t('Картинка: ') + imageSource);
  const images = evaluation.imageFingerprints;
  if (images?.original && images.generated) {
    details.push(t('Оригинал ') + images.original.slice(0, 10) + t(' · результат ') + images.generated.slice(0, 10));
  }
  return details.join(' · ');
}

function historyPictures(pictures) {
  const pair = build('', 'div', 'history-pictures');
  for (const [label, source] of [[t('Оригинал'), pictures.original], [t('Картинка ИИ'), pictures.generated]]) {
    const figure = document.createElement('figure');
    const image = document.createElement('img');
    image.src = source;
    image.alt = label;
    image.loading = 'lazy';
    const caption = build(label, 'figcaption');
    image.addEventListener('error', () => { caption.textContent = label + t(' · файл отсутствует'); }, { once: true });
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
    line.append(build(label, 'strong'), build(attempt.score + '% · ' + attempt.points + t(' очк.'), 'strong'));
    history.append(line);
    if (attempt.pictures) history.append(historyPictures(attempt.pictures));
    const result = attempt.evaluation;
    if (!result) {
      history.append(build(t('Для этого хода сохранён итоговый процент.'), 'p'));
      return history;
    }
    history.append(
      build(t('Сюжет ') + result.scene + t('% · композиция ') + result.layout + t('% · внешний вид ') + result.appearance + '%', 'p'),
      build(result.verdict, 'p'),
    );
    if (attempt.violations?.length) {
      history.append(build(t('Запрещённые слова: ') + attempt.violations.join(', ') +
        t('. Списано очков: ') + (attempt.score - attempt.points) + '.' +
        (attempt.allWordsSpoken ? t(' Прозвучал весь список.') : ''), 'p'));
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

$('start').addEventListener('click', async () => {
  if (['ready', 'scored'].includes(phase) && tournamentProgress().finished) {
    if (phase === 'scored') await resetTurn(true);
    openFinale();
    return;
  }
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
  $('announcement').textContent = t('Останавливаем генерацию');
});
function openDescription() {
  if (!state.round || phase === 'demo') return;
  const transcript = state.round.transcript;
  $('text-title').textContent = transcript ? t('Расшифровка хода') : t('Описание картинки');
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

// Экспорт итогов и резервные копии.
// Формат копии: { format: 'ng-game-backup', version, savedAt, state }. Версию поднимать только при несовместимом изменении state;
// новые необязательные поля читаются старым кодом через restoreSavedGame() без смены версии.
const backupFormat = 'ng-game-backup';
const backupVersion = 1;

function confirmPlayerRemoval(names) {
  const kept = new Set(names.map(name => name.toLocaleLowerCase('ru')));
  const removed = state.players.filter(player => !kept.has(player.id))
    .map(player => ({ name: player.name, turns: state.attempts.filter(attempt => attempt.playerId === player.id).length }))
    .filter(player => player.turns);
  if (!removed.length) return true;
  const list = removed.map(player => '• ' + player.name + ' — ' + player.turns + ' ' + plural(player.turns, t('ход'), t('хода'), t('ходов'))).join('\n');
  return confirm(t('Убрать из турнира участников с сыгранными ходами?\n\n') + list +
    t('\n\nИх очки пропадут из таблицы и итогов турнира. Если снова добавить участника с тем же именем, его ходы вернутся.'));
}

function fileStamp(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + '-' + pad(date.getHours()) + pad(date.getMinutes());
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function turnColumns(ranking) {
  return Math.max(0, ...ranking.map(player => player.turns.length));
}

function csvCell(value, separator) {
  let text = value === null || value === undefined ? '' : String(value);
  // Excel не должен принимать имя участника за формулу.
  if (/^[=+\-@]/.test(text) && !/^-?\d+$/.test(text)) text = "'" + text;
  return text.includes(separator) || /["\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function standingsCsv(ranking) {
  const columns = turnColumns(ranking);
  const turns = Array.from({ length: columns }, (_, index) => index);
  const rows = [
    [t('Место'), t('Участник'), ...turns.map(index => t('Ход ') + (index + 1)), t('Среднее сходство, %'), t('Запретные слова'), t('Итого очков')],
    ...ranking.map(player => [
      player.place ?? '',
      player.name,
      ...turns.map(index => player.turns[index]?.points ?? ''),
      player.average ?? '',
      player.turns.length ? player.words : '',
      player.points,
    ]),
  ];
  const separator = getLanguage() === 'en' ? ',' : ';';
  return '\ufeff' + rows.map(row => row.map(cell => csvCell(cell, separator)).join(separator)).join('\r\n') + '\r\n';
}

function fitText(context, text, width) {
  if (context.measureText(text).width <= width) return text;
  let end = text.length;
  while (end > 1 && context.measureText(text.slice(0, end) + '…').width > width) end -= 1;
  return text.slice(0, end) + '…';
}

function drawStandings(ranking) {
  const sans = '"Aptos", "Segoe UI", system-ui, sans-serif';
  const serif = 'Georgia, "Times New Roman", serif';
  const colors = { text: '#f8f2e7', muted: '#a7b3a8', gold: '#f0c77e', red: '#f2a5a1', line: '#34443a' };
  const columns = turnColumns(ranking);
  const layout = [
    { key: 'place', title: t('Место'), width: 88 },
    { key: 'name', title: t('Участник'), width: 300, align: 'left' },
    ...Array.from({ length: columns }, (_, index) => ({ key: 'turn', index, title: t('Ход ') + (index + 1), width: 124 })),
    { key: 'average', title: t('Сходство'), width: 150 },
    { key: 'words', title: t('Запретные'), width: 120 },
    { key: 'total', title: t('Итого'), width: 140 },
  ];
  const tableWidth = layout.reduce((sum, column) => sum + column.width, 0);
  const width = Math.max(1000, tableWidth + 112);
  const top = 196;
  const headHeight = 44;
  const rowHeight = 74;
  const height = top + headHeight + Math.max(1, ranking.length) * rowHeight + 86;
  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext('2d');
  context.scale(scale, scale);

  const background = context.createRadialGradient(width * .18, 0, 0, width * .18, 0, Math.max(width, height) * 1.1);
  background.addColorStop(0, '#2c3d2f');
  background.addColorStop(.55, '#19231d');
  background.addColorStop(1, '#111915');
  context.fillStyle = background;
  context.fillRect(0, 0, width, height);
  context.strokeStyle = '#f0c77e66';
  context.lineWidth = 1.5;
  context.beginPath();
  context.roundRect(18, 18, width - 36, height - 36, 22);
  context.stroke();

  const left = (width - tableWidth) / 2;
  context.fillStyle = colors.gold;
  context.beginPath();
  context.arc(left + 18, 74, 18, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = '#242014';
  context.font = '700 22px ' + sans;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText('✦', left + 18, 75);
  context.textAlign = 'left';
  context.fillStyle = colors.gold;
  context.font = '700 13px ' + sans;
  context.letterSpacing = '3px';
  context.fillText(t('PROMPT PARTY · ИТОГИ ТУРНИРА'), left + 48, 74);
  context.letterSpacing = '0px';
  context.textBaseline = 'alphabetic';
  context.font = '400 50px ' + serif;
  context.fillStyle = colors.text;
  context.fillText(t('Таблица турнира'), left, 150);
  const titleWidth = context.measureText(t('Таблица турнира')).width;
  context.fillStyle = colors.gold;
  context.fillText('.', left + titleWidth, 150);
  const played = ranking.reduce((sum, player) => sum + player.turns.length, 0);
  const date = new Intl.DateTimeFormat(getLanguage(), { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
  context.font = '500 17px ' + sans;
  context.fillStyle = colors.muted;
  context.textAlign = 'right';
  context.fillText(date, left + tableWidth, 120);
  context.fillText(ranking.length + ' ' + plural(ranking.length, t('участник'), t('участника'), t('участников')) +
    ' · ' + played + ' ' + plural(played, t('ход'), t('хода'), t('ходов')), left + tableWidth, 148);

  let x = left;
  context.font = '650 13px ' + sans;
  context.fillStyle = colors.muted;
  context.textBaseline = 'middle';
  for (const column of layout) {
    column.x = x;
    context.textAlign = column.align || 'center';
    context.fillText(column.title.toUpperCase(), column.align === 'left' ? x + 12 : x + column.width / 2, top + headHeight / 2);
    x += column.width;
  }
  context.fillStyle = colors.gold;
  context.fillRect(left, top + headHeight - 1, tableWidth, 1.5);

  const medals = [null, ['#fff1c8', '#f0c77e', '#b98a35', '#2a200b'], ['#ffffff', '#d6dde3', '#8d979f', '#1f2428'], ['#ffd9b8', '#e0a77a', '#9a5f36', '#2b1709']];
  const center = column => column.x + column.width / 2;
  ranking.forEach((player, index) => {
    const y = top + headHeight + index * rowHeight;
    const middle = y + rowHeight / 2;
    if (player.place === 1) {
      context.fillStyle = '#f0c77e1c';
      context.fillRect(left, y, tableWidth, rowHeight);
      context.fillStyle = colors.gold;
      context.fillRect(left, y, 3, rowHeight);
    } else if (index % 2) {
      context.fillStyle = '#ffffff07';
      context.fillRect(left, y, tableWidth, rowHeight);
    }
    context.fillStyle = colors.line;
    context.fillRect(left, y + rowHeight - 1, tableWidth, 1);
    for (const column of layout) {
      context.textAlign = 'center';
      if (column.key === 'place') {
        const medal = medals[player.place];
        context.beginPath();
        context.arc(center(column), middle, 19, 0, Math.PI * 2);
        if (medal) {
          const shine = context.createRadialGradient(center(column) - 6, middle - 7, 1, center(column), middle, 19);
          shine.addColorStop(0, medal[0]);
          shine.addColorStop(.5, medal[1]);
          shine.addColorStop(1, medal[2]);
          context.fillStyle = shine;
          context.fill();
        } else {
          context.fillStyle = '#ffffff0a';
          context.fill();
          context.strokeStyle = colors.line;
          context.lineWidth = 1;
          context.stroke();
        }
        context.fillStyle = medal ? medal[3] : colors.muted;
        context.font = '760 16px ' + sans;
        context.fillText(player.place ?? '—', center(column), middle + 1);
      } else if (column.key === 'name') {
        context.textAlign = 'left';
        context.fillStyle = colors.text;
        context.font = '700 20px ' + sans;
        context.fillText(fitText(context, player.name, column.width - 24), column.x + 12, middle);
      } else if (column.key === 'turn') {
        const turn = player.turns[column.index];
        if (!turn) {
          context.fillStyle = colors.muted;
          context.font = '500 18px ' + sans;
          context.fillText('—', center(column), middle);
          continue;
        }
        context.fillStyle = colors.text;
        context.font = '700 21px ' + sans;
        context.fillText(turn.points, center(column), middle - 9);
        context.fillStyle = turn.words ? colors.red : colors.muted;
        context.font = '500 12px ' + sans;
        context.fillText(turnSummary(turn), center(column), middle + 15);
      } else if (column.key === 'average') {
        context.fillStyle = player.average === null ? colors.muted : colors.text;
        context.font = '700 19px ' + sans;
        context.fillText(player.average === null ? '—' : player.average + '%', center(column), middle - (player.average === null ? 0 : 8));
        if (player.average !== null) {
          const barWidth = column.width - 50;
          const barX = column.x + 25;
          context.fillStyle = '#ffffff17';
          context.beginPath();
          context.roundRect(barX, middle + 12, barWidth, 5, 3);
          context.fill();
          context.fillStyle = colors.gold;
          context.beginPath();
          context.roundRect(barX, middle + 12, Math.max(3, barWidth * player.average / 100), 5, 3);
          context.fill();
        }
      } else if (column.key === 'words') {
        context.fillStyle = player.words > 0 ? colors.red : colors.muted;
        context.font = '700 19px ' + sans;
        context.fillText(player.turns.length ? player.words : '—', center(column), middle);
      } else if (column.key === 'total') {
        context.fillStyle = colors.gold;
        context.font = '800 26px ' + sans;
        context.fillText(player.points, center(column), middle - 7);
        context.fillStyle = colors.muted;
        context.font = '500 12px ' + sans;
        context.fillText(pointsWord(player.points), center(column), middle + 16);
      }
    }
  });
  if (!ranking.length) {
    context.textAlign = 'center';
    context.fillStyle = colors.muted;
    context.font = '500 18px ' + sans;
    context.fillText(t('Участников пока нет'), width / 2, top + headHeight + rowHeight / 2);
  }
  context.textAlign = 'left';
  context.textBaseline = 'alphabetic';
  context.fillStyle = colors.muted;
  context.font = '500 13px ' + sans;
  context.fillText(t('Очки за ход: сходство − ') + penaltyPerWord + t(' за каждое разное запретное слово, не ниже 0.'), left, height - 46);
  context.textAlign = 'right';
  context.fillText(t('Сформировано ') + new Date().toLocaleString(getLanguage(), { dateStyle: 'short', timeStyle: 'short' }), left + tableWidth, height - 46);
  return canvas;
}

async function exportStandings(kind) {
  const ranking = tournamentStandings();
  if (!ranking.length) return;
  const name = 'ng-igra-itogi-' + fileStamp();
  if (kind === 'csv') {
    downloadBlob(new Blob([standingsCsv(ranking)], { type: 'text/csv;charset=utf-8' }), name + '.csv');
    return;
  }
  await document.fonts?.ready;
  const blob = await new Promise(resolve => drawStandings(ranking).toBlob(resolve, 'image/png'));
  if (blob) downloadBlob(blob, name + '.png');
}

document.querySelectorAll('[data-export]').forEach(button => button.addEventListener('click', async () => {
  button.disabled = true;
  try {
    await exportStandings(button.dataset.export);
  } finally {
    button.disabled = !state.players.length;
  }
}));

function backupSummary(data) {
  const players = data.players?.length || 0;
  const turns = data.attempts?.length || 0;
  const cards = data.cards?.length || 0;
  return players + ' ' + plural(players, t('участник'), t('участника'), t('участников')) +
    ', ' + turns + ' ' + plural(turns, t('ход'), t('хода'), t('ходов')) +
    ', ' + cards + ' ' + plural(cards, t('карточка'), t('карточки'), t('карточек'));
}

function readBackup(text) {
  let backup;
  try {
    backup = JSON.parse(text);
  } catch {
    throw new Error(t('Файл не похож на резервную копию: это не JSON.'));
  }
  if (backup?.format !== backupFormat) throw new Error(t('Это не резервная копия Prompt Party.'));
  if (!Number.isInteger(backup.version) || backup.version < 1) throw new Error(t('Неизвестная версия резервной копии.'));
  if (backup.version > backupVersion) {
    throw new Error(t('Копия сделана более новой версией игры (формат ') + backup.version + t('). Обновите игру и повторите.'));
  }
  if (!validBackupState(backup.state)) throw new Error(t('Резервная копия повреждена: участники, ходы или карточки записаны не полностью.'));
  return backup;
}

$('save-backup').addEventListener('click', () => {
  const backup = { format: backupFormat, version: backupVersion, app: 'Prompt Party', savedAt: new Date().toISOString(), state };
  downloadBlob(new Blob([JSON.stringify(backup)], { type: 'application/json' }), 'ng-igra-backup-' + fileStamp() + '.json');
  notice(t('Копия сохранена: ') + backupSummary(state) + t('. Картинки из history/ в неё не входят.'));
});
$('restore-backup').addEventListener('click', () => {
  if (busy()) return notice(t('Восстановить копию можно после окончания хода.'));
  $('backup-file').click();
});
$('backup-file').addEventListener('change', async () => {
  const file = $('backup-file').files?.[0];
  $('backup-file').value = '';
  if (!file) return;
  let backup;
  try {
    if (file.size > 500_000_000) throw new Error(t('Файл слишком большой для резервной копии.'));
    backup = readBackup(await file.text());
  } catch (error) {
    return notice(error.message);
  }
  if (busy()) return notice(t('Восстановить копию можно после окончания хода.'));
  const savedAt = new Date(backup.savedAt);
  const when = Number.isNaN(savedAt.getTime()) ? '' : t(' от ') + savedAt.toLocaleString(getLanguage(), { dateStyle: 'long', timeStyle: 'short' });
  if (!confirm(t('Восстановить турнир из копии') + when + t('?\n\nВ копии: ') + backupSummary(backup.state) + t('.\nСейчас: ') + backupSummary(state) +
    t('.\n\nТекущие участники, очки, ходы, библиотека карточек и настройки будут заменены без возможности отмены. ') +
    t('Если они нужны, сначала сохраните резервную копию.'))) return;
  const next = restoreSavedGame(backup.state);
  if (!await save(next)) return notice(t('Не удалось сохранить копию. Текущий турнир не изменён.'));
  state = next;
  retry = null;
  $('settings-dialog').close();
  restoreTurn();
  $('announcement').textContent = t('Турнир восстановлен из резервной копии');
});

// ── Шоу: выход результата хода, финал турнира и звуки ──
// Звуки синтезируются Web Audio API без файлов. AudioContext создаётся по первому жесту ведущего.
// У старых сохранений нет state.sounds и state.soundVolume: звук включён, громкость 70.
let scoreboardHold = false;
let audio = null;
let showTimers = [];
let showFrame = 0;
let confettiFrame = 0;
let moveTimer = 0;
let reveal = null;

function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function soundsEnabled() {
  return state.sounds !== false;
}

function soundVolume() {
  const volume = Number(state.soundVolume);
  return Number.isFinite(volume) ? Math.min(100, Math.max(0, volume)) : 70;
}

function unlockAudio() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return;
  audio ??= new AudioContextClass();
  if (audio.state === 'suspended') void audio.resume().catch(() => {});
}
document.addEventListener('pointerdown', unlockAudio, { capture: true });
document.addEventListener('keydown', unlockAudio, { capture: true });

function tone(output, { start = 0, frequency, to, type = 'sine', duration, gain, attack = .006 }) {
  const at = audio.currentTime + .02 + start;
  const oscillator = audio.createOscillator();
  const envelope = audio.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, at);
  if (to) oscillator.frequency.exponentialRampToValueAtTime(to, at + duration);
  envelope.gain.setValueAtTime(.0001, at);
  envelope.gain.exponentialRampToValueAtTime(gain, at + attack);
  envelope.gain.exponentialRampToValueAtTime(.0001, at + duration);
  oscillator.connect(envelope).connect(output);
  oscillator.start(at);
  oscillator.stop(at + duration + .05);
}

const noteHz = { G4: 392, A4: 440, C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, A5: 880, C6: 1046.5 };

function brass(output, melody) {
  for (const [note, start, duration] of melody) {
    const frequency = noteHz[note];
    tone(output, { start, frequency, type: 'triangle', duration, gain: .16, attack: .02 });
    tone(output, { start, frequency, type: 'square', duration: duration * .8, gain: .025, attack: .02 });
  }
}

const soundBank = {
  // Тиканье короткое и тихое, чтобы почти не попадать в запись микрофона.
  tick: output => tone(output, { frequency: 1900, type: 'triangle', duration: .028, gain: .045 }),
  'tick-high': output => tone(output, { frequency: 2500, type: 'triangle', duration: .03, gain: .065 }),
  gong: output => {
    for (const [frequency, gain, duration] of [[110, .38, 3.4], [220, .2, 2.8], [277, .11, 2.2], [330, .09, 2], [415, .06, 1.6], [554, .04, 1.2]]) {
      tone(output, { frequency, gain, duration, attack: .008 });
    }
    tone(output, { frequency: 72, to: 50, duration: .5, gain: .22 });
  },
  buzz: output => tone(output, { frequency: 190, to: 85, type: 'sawtooth', duration: .32, gain: .08 }),
  pop: output => tone(output, { frequency: 520, to: 1040, duration: .16, gain: .15 }),
  fanfare: output => brass(output, [
    ['G4', 0, .12], ['C5', .13, .12], ['E5', .26, .12], ['G5', .39, .24], ['E5', .64, .1],
    ['G5', .75, 1], ['C5', .75, 1], ['E5', .75, 1],
  ]),
  finale: output => brass(output, [
    ['C5', 0, .1], ['C5', .12, .1], ['C5', .24, .1], ['G5', .36, .45], ['A5', .84, .12], ['G5', .98, .12],
    ['A5', 1.12, .12], ['C6', 1.26, 1.4], ['E5', 1.26, 1.4], ['G5', 1.26, 1.4], ['C5', 1.26, 1.4],
  ]),
};

function playSound(name, { volume = soundVolume(), force = false } = {}) {
  if ((!force && !soundsEnabled()) || !audio || audio.state === 'closed' || !volume) return;
  try {
    const output = audio.createGain();
    output.gain.value = volume / 100 * .8;
    output.connect(audio.destination);
    soundBank[name](output);
  } catch {
    // Звук не обязателен для хода.
  }
}

function clearShowTimers() {
  showTimers.forEach(clearTimeout);
  showTimers = [];
  cancelAnimationFrame(showFrame);
}

// Шаги показа идут по очереди. «Показать сразу» и prefers-reduced-motion выполняют оставшиеся шаги без пауз.
function runShow(steps) {
  clearShowTimers();
  const remaining = new Set(steps);
  const finishAll = () => {
    clearShowTimers();
    for (const step of steps) if (remaining.delete(step)) step.run(true);
  };
  if (reducedMotion()) {
    finishAll();
    return finishAll;
  }
  let at = 0;
  for (const step of steps) {
    at += step.delay;
    showTimers.push(setTimeout(() => {
      if (remaining.delete(step)) step.run(false);
    }, at));
  }
  return finishAll;
}

function countUp(element, target, duration) {
  const started = performance.now();
  const frame = now => {
    const progress = Math.min(1, (now - started) / duration);
    element.textContent = Math.round(target * (1 - (1 - progress) ** 3));
    if (progress < 1) showFrame = requestAnimationFrame(frame);
  };
  showFrame = requestAnimationFrame(frame);
}

// Одна форма на каждое разное запретное слово: штраф списывается за слово, а не за повтор.
function spokenWordGroups(violations = []) {
  const groups = new Map();
  for (const word of violations) {
    const [key] = distinctForbiddenWords([word]);
    if (key && !groups.has(key)) groups.set(key, word);
  }
  return [...groups.values()];
}

function showResultReveal({ round, attempt, before, demo = false }) {
  const evaluation = round?.evaluation;
  if (!evaluation) return;
  if ($('finale-dialog').open) $('finale-dialog').close();
  const score = evaluation.score;
  const points = demo ? score : attempt.points;
  const rate = demo ? penaltyPerWord : attempt.penaltyPerWord ?? null;
  const allWordsSpoken = !demo && attempt.allWordsSpoken === true;
  const player = state.players.find(entry => entry.id === round.playerId);
  reveal = { round, before, demo, playerId: round.playerId };

  $('reveal-eyebrow').textContent = demo ? t('✦ Демо-раунд · вне зачёта') : t('✦ Результат хода') + (round.cardName ? ' · ' + round.cardName : '');
  $('reveal-title').textContent = demo ? t('Пример хода') : player?.name || t('Ход завершён');
  $('reveal-target').src = round.target;
  $('reveal-generated').src = round.generated;
  $('reveal-percent').textContent = '0';
  $('reveal-status').textContent = '';
  const metrics = [[t('Сюжет'), evaluation.scene], [t('Композиция'), evaluation.layout], [t('Внешний вид'), evaluation.appearance]].map(([label, value]) => {
    const bar = node('span', 'reveal-bar');
    bar.style.setProperty('--value', (value ?? 0) + '%');
    return node('div', 'reveal-metric', build(label, 'span'), bar, build((value ?? '—') + '%', 'strong'));
  });
  $('reveal-metrics').replaceChildren(...metrics);
  const words = spokenWordGroups(round.violations);
  const chips = words.map(word => node('span', 'reveal-penalty', build(word, 's'), build(rate === null ? '→ 0' : '−' + rate, 'b')));
  $('reveal-penalties').replaceChildren(...chips);
  $('reveal-penalties').hidden = !chips.length;
  const formula = points < score && !allWordsSpoken ? score + ' − ' + (score - points) + ' = ' + points : '';
  $('reveal-total').replaceChildren(
    build(demo ? t('Демо вне зачёта') : allWordsSpoken ? t('Прозвучал весь список') : t('Итог хода'), 'span'),
    build(points, 'strong'),
    build(pointsWord(points) + (formula ? ' · ' + formula : ''), 'small'),
  );
  $('reveal-total').classList.remove('shown');
  $('reveal-scoreboard').textContent = demo ? t('Закрыть') : t('К таблице →');
  $('reveal-skip').hidden = false;
  $('reveal-dialog').classList.remove('settled');

  const steps = [
    { delay: 700, run: fast => fast ? null : countUp($('reveal-percent'), score, 1700) },
    { delay: 1750, run: () => {
      cancelAnimationFrame(showFrame);
      $('reveal-percent').textContent = score;
      $('reveal-dialog').classList.add('settled');
      playSound('fanfare');
    } },
    ...metrics.map((metric, index) => ({ delay: index ? 220 : 500, run: () => metric.classList.add('shown') })),
    ...chips.map((chip, index) => ({ delay: index ? 650 : 800, run: fast => {
      chip.classList.add('shown', 'struck');
      if (!fast) playSound('buzz');
    } })),
    { delay: chips.length ? 900 : 700, run: fast => {
      $('reveal-total').classList.add('shown');
      if (!fast) playSound('pop');
      $('reveal-skip').hidden = true;
      $('reveal-status').textContent = (demo ? t('Демо: ') : (player?.name || t('Игрок')) + ': ') + t('сходство ') + score + '%, ' +
        (words.length ? t('запретные слова: ') + words.join(', ') + ', ' : '') + points + ' ' + pointsWord(points) + '.';
    } },
  ];
  if (!$('reveal-dialog').open) $('reveal-dialog').showModal();
  $('reveal-scoreboard').focus();
  reveal.finish = runShow(steps);
}

$('reveal-skip').addEventListener('click', () => reveal?.finish?.());
$('close-reveal').addEventListener('click', () => $('reveal-dialog').close());
$('reveal-dialog').addEventListener('close', () => {
  clearShowTimers();
  reveal = null;
});
$('reveal-scoreboard').addEventListener('click', () => {
  const current = reveal;
  $('reveal-dialog').close();
  if (current && !current.demo) showScoreboardMove(current.before, current.playerId);
});

function scoreboardRowTops() {
  return new Map([...$('scoreboard-table').querySelectorAll('tbody tr')]
    .map(row => [row.dataset.playerId, row.getBoundingClientRect().top]));
}

function markScoredRow(playerId) {
  const row = [...$('scoreboard-table').querySelectorAll('tbody tr')].find(entry => entry.dataset.playerId === playerId);
  row?.classList.add('just-scored');
  return row;
}

// FLIP: сначала таблица до хода, затем после хода; строки плавно переезжают на новые места.
function showScoreboardMove(before, playerId) {
  clearTimeout(moveTimer);
  const after = tournamentStandings();
  const currentId = tournamentProgress().finished ? null : state.playerId;
  const motion = !reducedMotion() && Array.isArray(before);
  $('scoreboard-table').classList.add('is-moving');
  scoreboardHold = motion;
  renderScoreboard(motion ? before : after, currentId);
  markScoredRow(playerId);
  if (!$('scoreboard-dialog').open) $('scoreboard-dialog').showModal();
  if (!motion) return;
  moveTimer = setTimeout(() => {
    const first = scoreboardRowTops();
    scoreboardHold = false;
    renderScoreboard(after, currentId);
    const moved = markScoredRow(playerId);
    for (const row of $('scoreboard-table').querySelectorAll('tbody tr')) {
      const shift = (first.get(row.dataset.playerId) ?? row.getBoundingClientRect().top) - row.getBoundingClientRect().top;
      if (!shift) continue;
      row.animate([{ transform: 'translateY(' + shift + 'px)' }, { transform: 'none' }], {
        duration: row === moved ? 1100 : 800,
        easing: 'cubic-bezier(.2, .8, .2, 1)',
      });
    }
    moved?.classList.add('lifted');
    moved?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    playSound('pop');
  }, 1100);
}

$('scoreboard-dialog').addEventListener('close', () => {
  clearTimeout(moveTimer);
  scoreboardHold = false;
  $('scoreboard-table').classList.remove('is-moving');
});

function namesOf(playerIds) {
  const names = new Map(state.players.map(player => [player.id, player.name]));
  return [...new Set(playerIds)].map(id => names.get(id)).filter(Boolean).join(', ');
}

function leaders(items, value, direction = 1) {
  const best = direction * Math.max(...items.map(item => direction * value(item)));
  return { best, items: items.filter(item => value(item) === best) };
}

// Номинации считаются по сохранённым ходам текущих участников; при равенстве называются все.
function finaleNominations(played) {
  const ids = new Set(state.players.map(player => player.id));
  const attempts = state.attempts.filter(attempt => ids.has(attempt.playerId));
  if (!attempts.length) return [];
  const nominations = [];
  const scored = attempts.filter(attempt => Number.isFinite(attempt.score));
  if (scored.length) {
    const { best, items } = leaders(scored, attempt => attempt.score);
    nominations.push({ icon: '◎', title: t('Лучшее сходство за ход'), winner: namesOf(items.map(item => item.playerId)), value: best + '%' });
  }
  const clean = leaders(played, player => player.words, -1);
  nominations.push({
    icon: '✧', title: t('Самый чистый язык'), winner: namesOf(clean.items.map(item => item.id)),
    value: clean.best ? clean.best + ' ' + plural(clean.best, t('запретное слово'), t('запретных слова'), t('запретных слов')) : t('ни одного запретного слова'),
  });
  const turn = leaders(attempts, attempt => attempt.points);
  nominations.push({
    icon: '★', title: t('Лучший ход'), winner: namesOf(turn.items.map(item => item.playerId)),
    value: turn.best + ' ' + pointsWord(turn.best) + (turn.items.length === 1 && turn.items[0].cardName ? ' · ' + turn.items[0].cardName : ''),
  });
  const averaged = played.filter(player => player.average !== null);
  if (averaged.length >= 2) {
    const steady = leaders(averaged, player => player.average);
    nominations.push({ icon: '◉', title: t('Самый меткий глаз'), note: t('лучшее среднее сходство'), winner: namesOf(steady.items.map(item => item.id)), value: steady.best + '%' });
  }
  const bold = leaders(played, player => player.words);
  if (played.length >= 2 && bold.best > 0 && bold.items.length < played.length) {
    nominations.push({
      icon: '⊘', title: t('Смелость слова'), note: t('больше всех запретных слов'), winner: namesOf(bold.items.map(item => item.id)),
      value: bold.best + ' ' + plural(bold.best, t('запретное слово'), t('запретных слова'), t('запретных слов')),
    });
  }
  return nominations;
}

function startConfetti() {
  stopConfetti();
  const canvas = $('confetti');
  const context = canvas.getContext('2d');
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const colors = ['#f0c77e', '#f2a5a1', '#94dba2', '#f8f2e7', '#8fc3ff', '#e0a77a'];
  const pieces = Array.from({ length: 220 }, () => ({
    x: Math.random() * width,
    y: -20 - Math.random() * height * .7,
    vx: (Math.random() - .5) * 2.4,
    vy: 2 + Math.random() * 3.5,
    size: 6 + Math.random() * 8,
    angle: Math.random() * Math.PI * 2,
    spin: (Math.random() - .5) * .3,
    wobble: Math.random() * Math.PI * 2,
    color: colors[Math.floor(Math.random() * colors.length)],
  }));
  const started = performance.now();
  const frame = now => {
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    let alive = 0;
    for (const piece of pieces) {
      piece.wobble += .05;
      piece.x += piece.vx + Math.sin(piece.wobble) * .6;
      piece.y += piece.vy;
      piece.angle += piece.spin;
      if (piece.y > height + 20) {
        if (now - started > 4500) continue;
        piece.y = -20;
        piece.x = Math.random() * width;
      }
      alive += 1;
      const cos = Math.cos(piece.angle) * ratio;
      const sin = Math.sin(piece.angle) * ratio;
      context.setTransform(cos, sin, -sin, cos, piece.x * ratio, piece.y * ratio);
      context.fillStyle = piece.color;
      context.fillRect(-piece.size / 2, -piece.size / 4, piece.size, piece.size / 2);
    }
    confettiFrame = alive ? requestAnimationFrame(frame) : 0;
  };
  confettiFrame = requestAnimationFrame(frame);
}

function stopConfetti() {
  cancelAnimationFrame(confettiFrame);
  confettiFrame = 0;
  const canvas = $('confetti');
  canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
}

function openFinale() {
  if ($('reveal-dialog').open) $('reveal-dialog').close();
  stopConfetti();
  const ranking = tournamentStandings();
  const played = ranking.filter(player => player.turns.length);
  $('finale-empty').hidden = played.length > 0;
  $('finale-empty').textContent = ranking.length
    ? t('Ходов пока не было. Итоги появятся после первого хода.')
    : t('Добавьте участников и сыграйте хотя бы один ход.');
  $('podium').hidden = $('nominations').hidden = $('finale-replay').hidden = !played.length;
  $('finale-status').textContent = '';
  const podium = played.slice(0, 3).map((player, index) => {
    const step = node('li', 'podium-step slot-' + (index + 1),
      node('div', 'podium-person',
        build(player.name, 'strong', 'podium-name'),
        build(player.points + ' ' + pointsWord(player.points), 'span', 'podium-points'),
        build(t('сходство ') + player.average + '% · ' + player.turns.length + ' ' + plural(player.turns.length, t('ход'), t('хода'), t('ходов')), 'small'),
      ),
      node('div', 'podium-block', build(player.place, 'span', 'podium-place')),
    );
    if (player.place <= 3) step.classList.add('medal-' + player.place);
    return step;
  });
  $('podium').replaceChildren(...podium);
  $('podium').dataset.count = podium.length;
  const nominations = finaleNominations(played).map(entry => node('li', 'nomination',
    build(entry.icon, 'span', 'nomination-icon'),
    build(entry.title, 'strong', 'nomination-title'),
    entry.note ? build(entry.note, 'small') : null,
    build(entry.winner, 'span', 'nomination-winner'),
    build(entry.value, 'span', 'nomination-value'),
  ));
  $('nominations').replaceChildren(...nominations);
  if (!$('finale-dialog').open) $('finale-dialog').showModal();
  $('finale-done').focus();
  if (!played.length) return;
  const order = podium.map((step, index) => ({ step, index })).reverse();
  runShow([
    ...order.map(({ step, index }) => ({
      delay: index === order.length - 1 ? 400 : index === 0 ? 1600 : 1300,
      run: fast => {
        step.classList.add('shown');
        if (index === 0) {
          playSound('finale');
          if (!fast) startConfetti();
        } else if (!fast) playSound('pop');
      },
    })),
    ...nominations.map((item, index) => ({ delay: index ? 450 : 1200, run: () => item.classList.add('shown') })),
    { delay: 100, run: () => {
      $('finale-status').textContent = t('Победитель: ') + namesOf(played.filter(player => player.place === 1).map(player => player.id)) + '.';
    } },
  ]);
}

$('open-finale').addEventListener('click', openFinale);
$('scoreboard-finale').addEventListener('click', openFinale);
$('finale-replay').addEventListener('click', openFinale);
$('finale-done').addEventListener('click', () => $('finale-dialog').close());
$('close-finale').addEventListener('click', () => $('finale-dialog').close());
$('finale-dialog').addEventListener('close', () => {
  clearShowTimers();
  stopConfetti();
});
$('test-sound').addEventListener('click', () => playSound('fanfare', { volume: Number($('sound-volume').value), force: true }));

// The whole tournament is a single IndexedDB record. Only one tab may edit it.
async function claimTournament() {
  if (!navigator.locks) return true;
  return new Promise((resolve, reject) => {
    navigator.locks.request('new-year-game:current', { ifAvailable: true }, lock => {
      resolve(Boolean(lock));
      if (!lock) return;
      return new Promise(release => {
        window.addEventListener('pagehide', () => {
          db?.close();
          db = null;
          release();
        }, { once: true });
      });
    }).catch(reject);
  });
}

window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  // A page returning from BFCache released its lock. Reload saved games to pick up
  // newer turns, but preserve the only in-memory copy if IndexedDB failed.
  if (!storageError) return location.reload();
  db?.close();
  db = null;
  storageError = t('Изменения есть только в этой вкладке. Сохраните резервную копию перед обновлением страницы.');
  renderError();
});

if (window.location.protocol !== 'file:' && !await claimTournament().catch(() => false)) {
  const title = document.createElement('h1');
  title.id = 'session-conflict';
  title.textContent = t('Игра открыта в другой вкладке');
  const message = document.createElement('p');
  message.textContent = t('Закройте другую вкладку с игрой, затем обновите эту страницу.');
  const reload = document.createElement('button');
  reload.className = 'button primary';
  reload.textContent = t('Обновить');
  reload.onclick = () => location.reload();
  $('launch-page').replaceChildren(title, message, reload);
}

$('language').value = getLanguage();
$('language').addEventListener('change', async event => {
  const selector = event.currentTarget;
  const next = selector.value;
  selector.value = getLanguage();
  if (busy() || phase === 'failed' || next === getLanguage()) return;
  // Wait for pending storage writes before reloading the static UI. Never
  // discard a tournament when storage is disabled or the quota is exhausted.
  selector.disabled = true;
  $('game').inert = true;
  const hasProgress = !db && JSON.stringify(state) !== JSON.stringify(initialState);
  if ((db ? await save() : !hasProgress) && rememberLanguage(next)) {
    window.location.reload();
    return;
  }
  $('game').inert = false;
  selector.disabled = false;
  roundError = t('Не удалось сменить язык. Разрешите локальное сохранение в браузере.');
  renderError();
});

if (window.location.protocol !== 'file:' && !document.getElementById('session-conflict')) {
  const [saved, status] = await Promise.allSettled([load(), api('status')]);
  if (saved.status === 'fulfilled' && saved.value) {
    state = restoreSavedGame(saved.value);
    const libraryChanged = state.cards.length !== saved.value.cards?.length ||
      state.cards.some((card, index) => card.id !== saved.value.cards?.[index]?.id);
    const seedsChanged = state.seededLibraryIds.length !== saved.value.seededLibraryIds?.length ||
      state.seededLibraryIds.some((id, index) => id !== saved.value.seededLibraryIds?.[index]);
    if (libraryChanged || seedsChanged || state.round !== saved.value.round) await save();
  }
  if (status.status === 'fulfilled') engines = status.value;
  restoreTurn();
  await archiveLastRound();
  if (saved.status === 'rejected') {
    db = null;
    storageError = t('Браузер заблокировал локальное сохранение. Игра доступна до закрытия страницы.');
    renderError();
  }
  $('launch-page').hidden = true;
  $('game').hidden = false;
}
