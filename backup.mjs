// Validate saved values before asking to replace a tournament. Older v1 backups
// may omit newer fields such as provider metadata, rules, library IDs or audio.
const object = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string';
const strings = value => Array.isArray(value) && value.every(text);
const image = value => text(value) && /^(data:image\/(jpeg|png|webp|gif);base64,|\/(assets|history)\/)/.test(value);
const optional = (value, check) => value == null || check(value);
const percent = value => Number.isInteger(value) && value >= 0 && value <= 100;

function evaluation(value) {
  return object(value) && percent(value.score) &&
    ['scene', 'layout', 'appearance'].every(field => optional(value[field], percent)) &&
    optional(value.verdict, text);
}

function attempt(value) {
  return object(value) && text(value.playerId) && Number.isFinite(value.points) &&
    optional(value.score, percent) && optional(value.cardName, text) &&
    optional(value.evaluation, evaluation) && optional(value.violations, strings) &&
    optional(value.pictures, pair => object(pair) && image(pair.original) && image(pair.generated));
}

function round(value) {
  return object(value) && text(value.id) && text(value.playerId) &&
    image(value.target) && strings(value.words) && optional(value.violations, strings) &&
    optional(value.transcript, text) && optional(value.prompt, text) && optional(value.generated, image) &&
    optional(value.evaluation, evaluation) && (!value.evaluation || Boolean(value.generated)) &&
    optional(value.language, language => ['ru', 'en'].includes(language));
}

export function validBackupState(data) {
  return object(data) && Array.isArray(data.cards) && data.cards.every(card =>
    object(card) && text(card.id) && text(card.name) && image(card.target) && strings(card.words)) &&
    Array.isArray(data.players) && data.players.every(player => object(player) && text(player.id) && text(player.name)) &&
    Array.isArray(data.attempts) && data.attempts.every(attempt) &&
    optional(data.audioApp, app => object(app) && text(app.id) && text(app.name)) &&
    optional(data.speechLanguage, language => ['auto', 'ru', 'en'].includes(language)) &&
    optional(data.duration, n => Number.isInteger(n) && n >= 5 && n <= 120) &&
    optional(data.seededLibraryIds, strings) &&
    (data.dealtCardIds === undefined || strings(data.dealtCardIds)) &&
    optional(data.round, round);
}
