import test from 'node:test';
import assert from 'node:assert/strict';
import { validBackupState } from '../backup.mjs';

const target = '/assets/original.jpg';
const words = ['кот'];
const players = [{ id: 'a', name: 'A' }];
const saved = { players, cards: [{ id: 'cat', name: 'Кот', target, words }], attempts: [] };
const round = { id: '1', playerId: 'a', target, words };
test('старое состояние, незаконченный и оценённый ход проходят импорт', () => {
  assert.ok(validBackupState(saved));
  assert.ok(validBackupState({ ...saved, round }));
  const evaluation = { score: 75, appearance: 40, layout: 60, scene: 90, verdict: 'ok' };
  const completed = { ...round, evaluation, generated: 'data:image/jpeg;base64,/9j/', language: 'en' };
  assert.ok(validBackupState({ ...saved, round: completed, attempts: [{ ...completed, points: 60 }] }));
});

test('повреждённые поля отклоняются до записи в IndexedDB', () => {
  for (const changes of [{ words: 'кот' }, { words: [1] }, { evaluation: {} }, { language: 'xx' },
    { generated: 'invalid' }, { transcript: {} }, { violations: 'кот' }, { target: '//example.org' }]) {
    assert.equal(validBackupState({ ...saved, round: { ...round, ...changes } }), false, JSON.stringify(changes));
  }
  for (const changes of [{ players: [null] }, { attempts: [{ points: 5 }] }, { dealtCardIds: '1' },
    { audioApp: [] }, { cards: [{}] }, { duration: -1 }, { speechLanguage: 'xxx' }]) {
    assert.equal(validBackupState({ ...saved, ...changes }), false);
  }
});
