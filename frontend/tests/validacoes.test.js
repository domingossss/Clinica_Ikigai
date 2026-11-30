import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { avaliarRequisitosEmail, validarEmailFrontend } from '../src/utils/validacaoEmail.ts';
import { avaliarSenhaForte } from '../src/utils/validacaoSenha.ts';
import { parsePrecoBrl } from '../src/utils/parsePrecoBrl.ts';
import {
  chaveRascunhoProntuario,
  lerRascunhoProntuario,
  limparTodosRascunhosProntuario,
  salvarRascunhoProntuario,
} from '../src/utils/rascunhoProntuario.ts';

function usarSessionStorage(contexto) {
  const registros = new Map();
  const descritorAnterior = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const storage = {
    get length() { return registros.size; },
    key: idx => [...registros.keys()][idx] ?? null,
    getItem: k => registros.get(k) ?? null,
    setItem: (k, v) => registros.set(k, String(v)),
    removeItem: k => registros.delete(k),
    clear: () => registros.clear(),
  };
  Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true });
  contexto.after(() => {
    if (descritorAnterior) Object.defineProperty(globalThis, 'sessionStorage', descritorAnterior);
    else delete globalThis.sessionStorage;
  });
  return storage;
}

test('CT-AUS-10: paridade exata de domínios descartáveis entre frontend e backend', () => {
  const dirAtual = path.dirname(fileURLToPath(import.meta.url));
  const fonteBack = fs.readFileSync(path.resolve(dirAtual, '../../backend/src/services/validacaoEmail.ts'), 'utf8');
  const fonteFront = fs.readFileSync(path.resolve(dirAtual, '../src/utils/validacaoEmail.ts'), 'utf8');
  const extrairLista = fonte => {
    const bloco = fonte.match(/const DOMINIOS_DESCARTAVEIS = new Set\(\[([\s\S]*?)\]\);/);
    assert.ok(bloco, 'Bloco DOMINIOS_DESCARTAVEIS deve existir');
    return [...bloco[1].matchAll(/'([^']+)'/g)].map(m => m[1]).sort();
  };
  const backLista = extrairLista(fonteBack);
  const frontLista = extrairLista(fonteFront);
  assert.ok(backLista.length >= 40, 'Lista de descartáveis deve ter ao menos 40 domínios');
  assert.deepEqual(frontLista, backLista, 'Frontend e backend devem bloquear exatamente os mesmos domínios descartáveis');
  for (const dominio of backLista) {
    assert.equal(validarEmailFrontend(`teste@${dominio}`).valido, false);
  }
});

test('CT-AUS-10: detecção de typo de domínio e validação de senha forte no frontend', () => {
  const typo = avaliarRequisitosEmail('paciente@gmial.com');
  assert.equal(typo.sugestao, 'paciente@gmail.com');

  const fraca = avaliarSenhaForte('abc123', 'abc123');
  assert.equal(fraca.valido, false);
  assert.ok(fraca.requisitos.some(r => !r.atendido));

  const forte = avaliarSenhaForte('Ikigai@2026', 'Ikigai@2026');
  assert.equal(forte.valido, true);
  assert.ok(forte.requisitos.every(r => r.atendido));
});

test('AUD-31: parsePrecoBrl interpreta formato brasileiro sem zerar silenciosamente entradas inválidas', () => {
  assert.equal(parsePrecoBrl('1.200,50'), 1200.5);
  assert.equal(parsePrecoBrl('250,00'), 250);
  assert.equal(parsePrecoBrl('250.75'), 250.75);
  assert.equal(parsePrecoBrl('R$ 180,90'), 180.9);
  assert.equal(parsePrecoBrl('0'), 0);
  assert.equal(parsePrecoBrl(''), null);
  assert.equal(parsePrecoBrl('   '), null);
  assert.equal(parsePrecoBrl('-50,00'), null);
  assert.equal(parsePrecoBrl('abc'), null);
  assert.equal(parsePrecoBrl('1.2.3'), null);
});

test('AUD-03: rascunho de prontuário isola por usuário e limpa integralmente no logout', contexto => {
  usarSessionStorage(contexto);
  const kProf1 = chaveRascunhoProntuario(10, 'pac-1', 5);
  const kProf2 = chaveRascunhoProntuario(20, 'pac-1', 5);
  assert.notEqual(kProf1, kProf2);

  salvarRascunhoProntuario(kProf1, { anamnese: 'Sigilo Prof 1' });
  assert.equal(lerRascunhoProntuario(kProf2), null);
  assert.deepEqual(lerRascunhoProntuario(kProf1), { anamnese: 'Sigilo Prof 1' });

  limparTodosRascunhosProntuario();
  assert.equal(lerRascunhoProntuario(kProf1), null);
});

test('AUD-03b: rascunho expirado (>4h) ou sem timestamp válido é descartado automaticamente', contexto => {
  const storage = usarSessionStorage(contexto);
  const chaveExpirada = chaveRascunhoProntuario(10, 'pac-ttl', 1);
  const cincoHorasAtras = Date.now() - 5 * 60 * 60 * 1000;
  storage.setItem(chaveExpirada, JSON.stringify({ salvoEm: cincoHorasAtras, dados: { anamnese: 'Antigo' } }));
  assert.equal(lerRascunhoProntuario(chaveExpirada), null);
  assert.equal(storage.getItem(chaveExpirada), null);

  const chaveSemTimestamp = chaveRascunhoProntuario(10, 'pac-sem-ts', 2);
  storage.setItem(chaveSemTimestamp, JSON.stringify({ dados: { anamnese: 'Sem data' } }));
  assert.equal(lerRascunhoProntuario(chaveSemTimestamp), null);
  assert.equal(storage.getItem(chaveSemTimestamp), null);
});
