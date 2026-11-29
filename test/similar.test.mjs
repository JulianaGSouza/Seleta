// Teste do agrupamento: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { groupSimilar, cosine, choose, newTournament, undo, pair, pairKey, MAX_GROUP } from '../js/similar.js';

// vetor unitário num ângulo (graus) num plano + ruído zero: cos(A,B) = cos(ângulo entre eles)
const D = 32;
function vec(deg, plane = 0) {
  const v = new Float32Array(D); const r = (deg * Math.PI) / 180;
  v[plane * 2] = Math.cos(r); v[plane * 2 + 1] = Math.sin(r);
  return Int8Array.from(v, (x) => Math.round(x * 127));
}
const T0 = Date.parse('2026-05-03T10:00:00Z');
const item = (id, sec, emb) => ({ id, createTime: new Date(T0 + sec * 1000).toISOString(), emb });
const sorted = (gs) => gs.map((g) => [...g].sort()).sort((a, b) => a.join().localeCompare(b.join()));

test('cosseno', () => {
  assert.ok(Math.abs(cosine(vec(0), vec(0)) - 1) < 1e-3);
  assert.ok(Math.abs(cosine(vec(0), vec(60)) - 0.5) < 0.01);
});

test('cadeia A~B~C não junta A e C quando A-C está abaixo do limite', () => {
  // normal: cos >= 0.80 (~36,9°). A-B 30° (0.87), B-C 30°, A-C 60° (0.5)
  const items = [item('A', 0, vec(0)), item('B', 10, vec(30)), item('C', 20, vec(60))];
  const gs = groupSimilar(items, 'normal');
  assert.deepEqual(sorted(gs), [['A', 'B'], ['B', 'C']]); // B pode estar nos dois grupos
  assert.ok(!gs.some((g) => g.includes('A') && g.includes('C')));
});

test('rajada idêntica vira um grupo só; cena diferente fica de fora', () => {
  const items = [item('a1', 0, vec(0)), item('a2', 2, vec(5)), item('a3', 4, vec(8)), item('x', 6, vec(0, 3)), item('a4', 8, vec(3))];
  assert.deepEqual(sorted(groupSimilar(items, 'strict')), [['a1', 'a2', 'a3', 'a4']]);
});

test('janela de tempo: fotos iguais muito distantes no tempo não se juntam', () => {
  const items = [item('a', 0, vec(0)), item('b', 3600, vec(0))]; // 1 h
  assert.equal(groupSimilar(items, 'normal').length, 0); // normal = 20 min
  assert.equal(groupSimilar(items, 'loose').length, 1); // amplo = 90 min
});

test('sensibilidades: limite de cosseno', () => {
  const items = [item('a', 0, vec(0)), item('b', 5, vec(40))]; // cos ≈ 0.766
  assert.equal(groupSimilar(items, 'strict').length, 0);
  assert.equal(groupSimilar(items, 'normal').length, 0);
  assert.equal(groupSimilar(items, 'loose').length, 1);
});

test('série longa é dividida em partes de no máximo MAX_GROUP', () => {
  const items = Array.from({ length: 30 }, (_, i) => item('p' + String(i).padStart(2, '0'), i, vec(0)));
  const gs = groupSimilar(items, 'normal');
  assert.ok(gs.every((g) => g.length <= MAX_GROUP));
  assert.equal(new Set(gs.flat()).size, 30);
  assert.equal(gs.flat().length, 30); // partes sem sobreposição
});

test('sem duplicar nem incluir grupo contido em outro', () => {
  const items = [item('a', 0, vec(0)), item('b', 1, vec(10)), item('c', 2, vec(20)), item('d', 3, vec(30))];
  const gs = groupSimilar(items, 'normal'); // todos a ≤30° entre si → um grupo
  assert.deepEqual(sorted(gs), [['a', 'b', 'c', 'd']]);
});

test('modo simples (dHash) também usa ligação completa', () => {
  const H = (bits) => BigInt.asUintN(64, bits).toString(16).padStart(16, '0') + ':808080';
  const A = H(0n), B = H((1n << 10n) - 1n), C = H(((1n << 14n) - 1n) << 4n); // A-B 10, B-C 12, A-C 14
  const items = [{ id: 'A', createTime: null, hash: A }, { id: 'B', createTime: null, hash: B }, { id: 'C', createTime: null, hash: C }];
  const gs = groupSimilar(items, 'normal'); // dist <= 12
  assert.deepEqual(sorted(gs), [['A', 'B'], ['B', 'C']]);
  assert.ok(!gs.some((g) => g.includes('A') && g.includes('C')));
});

test('torneio guarda pares "as duas" e o desfazer volta', () => {
  let s = newTournament(['a', 'b', 'c']);
  s = choose(s, 'both');
  assert.deepEqual(s.both, [pairKey('a', 'b')]);
  assert.deepEqual(pair(s), ['b', 'c']);
  s = undo(s);
  assert.deepEqual(s.both, []);
  assert.deepEqual(pair(s), ['a', 'b']);
});
