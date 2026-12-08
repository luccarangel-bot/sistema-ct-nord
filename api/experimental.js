import crypto from 'node:crypto';
import { rota, corpo, ip, limitar, banco, chaveCol, parHash, bumpRev, semear, exigirLogin, ErroApi, unidadeDe, UNIDADES, podeUnidade } from './_lib.js';

// Aulas experimentais.
// Público (link que a atendente manda para o interessado):
//   GET  ?u=              → nome do CT, unidades e grade de turmas da unidade (para escolher o horário)
//   POST ?u=              → agenda a aula: vira um interessado (leads) na etapa "Aula experimental"
// Com login:
//   GET  ?acao=lista&u=   → aulas experimentais dos últimos 14 dias e dos próximos 30 (todos os papéis)
//   POST ?acao=presenca&u= {id, presenca: 'sim'|'nao'|''} → marca se compareceu (professor, equipe, admin)
//   GET  ?acao=alunos&u=  → alunos com situação ativo/inativo (recepção, equipe, admin)
//   GET  ?acao=meus-alunos&u= → alunos do professor logado
// O professor só vê as experimentais dos horários dele e os alunos dele: o login fica ligado ao cadastro
// do professor (campo "login" em professores). Horários dele = os marcados no cadastro (ou com o nome dele
// na turma). Alunos dele = os atribuídos a ele na aba Professores (não os horários que o aluno escolheu na ficha).
const DIAS_FRENTE = 21;
const ORIGENS = ['Instagram', 'Indicação', 'Google', 'WhatsApp', 'Passou na frente', 'Wellhub / TotalPass', 'Outro'];
export const PAPEIS = ['admin', 'equipe', 'recepcao', 'professor', 'atendente'];
const PODE_PRESENCA = ['admin', 'equipe', 'professor'];
const PODE_ALUNOS = ['admin', 'equipe', 'recepcao'];

const lista = (b) => Object.values(parHash(b)).map((v) => JSON.parse(v));
const agoraSP = () => new Date(Date.now() - 3 * 3600000);
const hojeSP = () => agoraSP().toISOString().slice(0, 10);
const horaSP = () => agoraSP().toISOString().slice(11, 16);
const addDias = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const diaSemana = (d) => new Date(d + 'T12:00:00Z').getUTCDay();
const soDig = (s) => String(s || '').replace(/\D/g, '');
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
// Turma é do professor se o campo "Professor" dela tem o nome dele (ou só o primeiro nome; aceita "Yury e Lucas").
const turmaDoProf = (t, p) => { const nomes = String(t.professor || '').split(/\s*(?:,|\/|&|\be\b)\s*/).map(norm).filter(Boolean); const n = norm(p.nome); return nomes.some((x) => x === n || x === n.split(' ')[0]); };
async function escopoProf(eu, u) {
  const [pB, tB] = await banco([['HGETALL', chaveCol('professores', u)], ['HGETALL', chaveCol('turmas', u)]]);
  const profs = lista(pB).filter((p) => norm(p.login) === norm(eu.email));
  const turmas = lista(tB);
  // Horários do professor: os marcados no cadastro dele ("Horários que dá aula") e, como antes, as turmas com o nome dele.
  const minhas = turmas.filter((t) => profs.some((p) => (p.turmas || []).includes(t.id) || turmaDoProf(t, p)));
  return { profIds: new Set(profs.map((p) => p.id)), turmaIds: new Set(minhas.map((t) => t.id)), turmas, ligado: profs.length > 0, nomesTurmas: minhas.map((t) => t.inicio + ' ' + t.nome) };
}

export default rota(['GET', 'POST'], async (req, res) => {
  const u = unidadeDe(req);
  const acao = String(req.query.acao || '');

  if (!acao && req.method === 'GET') {
    await semear(u);
    const [cfgB, turmasB] = await banco([['HGET', chaveCol('config', u), 'geral'], ['HGETALL', chaveCol('turmas', u)]]);
    const ct = (cfgB && JSON.parse(cfgB).ct) || {};
    const t = lista(turmasB).filter((x) => x.ativa !== false && (x.dias || []).length && x.inicio)
      .sort((a, b) => String(a.inicio).localeCompare(String(b.inicio)))
      .map((x) => ({ i: x.id, n: x.nome, m: x.modalidade, d: x.dias, h: x.inicio, f: x.fim || '' }));
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    return res.status(200).json({ n: ct.nome || 'CT NORD', w: ct.whatsapp || '', u, un: UNIDADES, t, hoje: hojeSP(), ate: addDias(hojeSP(), DIAS_FRENTE), o: ORIGENS });
  }

  if (!acao && req.method === 'POST') {
    await limitar('exp:' + ip(req), 8, 3600);
    const b = corpo(req);
    const nome = String(b.nome || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const tel = String(b.tel || '').trim().slice(0, 20);
    const data = String(b.data || '');
    if (nome.split(' ').length < 2) throw new ErroApi(400, 'Informe o nome completo.');
    if (soDig(tel).length < 10) throw new ErroApi(400, 'Informe um WhatsApp com DDD.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) throw new ErroApi(400, 'Escolha o dia da aula.');
    const hoje = hojeSP();
    if (data < hoje || data > addDias(hoje, DIAS_FRENTE)) throw new ErroApi(400, 'Escolha um dia entre hoje e as próximas 3 semanas.');
    const [turmasB, leadsB] = await banco([['HGETALL', chaveCol('turmas', u)], ['HGETALL', chaveCol('leads', u)]]);
    const t = lista(turmasB).find((x) => x.id === String(b.turma || '') && x.ativa !== false);
    if (!t) throw new ErroApi(400, 'Escolha o horário da aula.');
    if (!(t.dias || []).includes(diaSemana(data))) throw new ErroApi(400, 'Essa turma não tem aula nesse dia. Escolha outro horário.');
    if (data === hoje && String(t.inicio) <= horaSP()) throw new ErroApi(400, 'Essa aula de hoje já começou. Escolha outro horário.');
    const idade = Number(b.idade) || 0;
    const origem = ORIGENS.includes(b.origem) ? b.origem : 'Outro';
    const obs = String(b.obs || '').trim().slice(0, 400);
    // Mesmo WhatsApp com aula marcada (de hoje em diante): remarca em vez de criar outro interessado.
    const ex = lista(leadsB).find((l) => soDig(l.telefone).slice(-9) === soDig(tel).slice(-9) && !['matriculado', 'perdido'].includes(l.etapa));
    const lead = {
      ...(ex || { id: 'ld_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), alunoId: '', criadoEm: new Date().toISOString(), origem }),
      nome, telefone: tel, interesse: t.modalidade, etapa: 'experimental', dataExperimental: data, turmaExp: t.id, horaExp: t.inicio,
      presenca: '', agendadoPeloLink: new Date().toISOString(),
      ...(idade > 0 && idade < 100 ? { idade } : {}),
      obs: [ex && ex.obs, obs].filter(Boolean).join('\n').slice(0, 1000),
    };
    await banco([['HSET', chaveCol('leads', u), lead.id, JSON.stringify(lead)]]);
    await bumpRev(u);
    return res.status(200).json({ ok: true, remarcou: !!ex });
  }

  // A partir daqui, só com login.
  const eu = await exigirLogin(req);
  const papel = PAPEIS.includes(eu.papel) ? eu.papel : 'equipe';
  if (!podeUnidade(eu, u)) throw new ErroApi(403, 'Seu acesso não inclui a unidade ' + UNIDADES[u] + '.');
  const esc = papel === 'professor' ? await escopoProf(eu, u) : null;

  if (acao === 'lista' && req.method === 'GET') {
    const [leadsB, turmasB] = await banco([['HGETALL', chaveCol('leads', u)], ['HGETALL', chaveCol('turmas', u)]]);
    const turmas = lista(turmasB);
    const de = addDias(hojeSP(), -14), ate = addDias(hojeSP(), 30);
    const itens = lista(leadsB).filter((l) => l.dataExperimental && l.dataExperimental >= de && l.dataExperimental <= ate && l.etapa !== 'perdido' && (!esc || esc.turmaIds.has(l.turmaExp)))
      .map((l) => {
        const t = turmas.find((x) => x.id === l.turmaExp);
        return {
          id: l.id, nome: l.nome, interesse: l.interesse, data: l.dataExperimental, hora: l.horaExp || (t && t.inicio) || '', turma: t ? t.nome : '',
          presenca: l.presenca || '', idade: l.idade || 0, matriculado: l.etapa === 'matriculado',
          ...(papel === 'professor' ? {} : { telefone: l.telefone || '', obs: l.obs || '' }),
        };
      });
    return res.status(200).json({ itens, papel, ...(esc ? { ligado: esc.ligado, turmas: esc.nomesTurmas } : {}) });
  }

  if (acao === 'presenca' && req.method === 'POST') {
    if (!PODE_PRESENCA.includes(papel)) throw new ErroApi(403, 'Seu acesso não marca presença.');
    const b = corpo(req);
    const id = String(b.id || '');
    const presenca = ['sim', 'nao'].includes(b.presenca) ? b.presenca : '';
    const [bruto] = await banco([['HGET', chaveCol('leads', u), id]]);
    if (!bruto) throw new ErroApi(404, 'Aula experimental não encontrada.');
    const l = JSON.parse(bruto);
    if (esc && !esc.turmaIds.has(l.turmaExp)) throw new ErroApi(403, 'Esta aula experimental não é de um horário seu.');
    if (presenca && l.dataExperimental > hojeSP()) throw new ErroApi(400, 'Só dá para marcar presença no dia da aula ou depois.');
    const n = { ...l, presenca, presencaPor: presenca ? eu.nome : '', presencaEm: presenca ? new Date().toISOString() : '' };
    await banco([['HSET', chaveCol('leads', u), id, JSON.stringify(n)]]);
    const rev = await bumpRev(u);
    return res.status(200).json({ ok: true, rev: Number(rev), lead: n });
  }

  if (acao === 'alunos' && req.method === 'GET') {
    if (!PODE_ALUNOS.includes(papel)) throw new ErroApi(403, 'Seu acesso não vê a lista de alunos.');
    const [alB, ctB, lcB] = await banco([['HGETALL', chaveCol('alunos', u)], ['HGETALL', chaveCol('contratos', u)], ['HGETALL', chaveCol('lancamentos', u)]]);
    const hoje = hojeSP();
    const contratos = lista(ctB);
    // Mesmas regras do sistema: contrato em vigor = não encerrado, contínuo ou ainda dentro do prazo.
    const vigente = (c) => !c.cancelado && (c.continuo || (c.fim && c.fim >= hoje));
    const atrasados = new Set(lista(lcB).filter((l) => !l.cancelado && l.vencimento < hoje
      && (l.pagamentos || []).reduce((s, p) => s + (Number(p.valor) || 0), 0) < Math.max(0, (Number(l.valor) || 0) - (Number(l.desconto) || 0)) - 0.004).map((l) => l.alunoId));
    const alunos = lista(alB).map((a) => {
      const cs = contratos.filter((c) => c.alunoId === a.id).sort((x, y) => String(y.inicio).localeCompare(String(x.inicio)));
      const vig = cs.find(vigente);
      return {
        id: a.id, nome: a.nome, telefone: a.telefone || '', mods: (a.modalidades || []).map((m) => m.mod + (m.faixa ? ' · ' + m.faixa : '')),
        ativo: !!vig, plano: vig ? vig.planoNome || '' : (cs[0] && cs[0].planoNome) || '', ate: vig && !vig.continuo ? vig.fim : '', atraso: atrasados.has(a.id),
      };
    }).sort((x, y) => x.nome.localeCompare(y.nome, 'pt-BR'));
    return res.status(200).json({ alunos });
  }
  if (acao === 'meus-alunos' && req.method === 'GET') {
    if (!esc) throw new ErroApi(403, 'Só para professores.');
    const [alB, ctB] = await banco([['HGETALL', chaveCol('alunos', u)], ['HGETALL', chaveCol('contratos', u)]]);
    const hoje = hojeSP(); const contratos = lista(ctB);
    const vigente = (c) => !c.cancelado && (c.continuo || (c.fim && c.fim >= hoje));
    const alunos = lista(alB).filter((a) => (a.modalidades || []).some((m) => esc.profIds.has(m.prof)))
      .map((a) => ({
        id: a.id, nome: a.nome,
        mods: (a.modalidades || []).filter((m) => esc.profIds.has(m.prof)).map((m) => m.mod + (m.faixa ? ' · ' + m.faixa : '') + (m.grau ? ' ' + m.grau + 'º grau' : '')),
        horarios: [],
        ativo: contratos.some((c) => c.alunoId === a.id && vigente(c)),
      })).sort((x, y) => (y.ativo - x.ativo) || x.nome.localeCompare(y.nome, 'pt-BR'));
    return res.status(200).json({ alunos, ligado: esc.ligado, turmas: esc.nomesTurmas });
  }
  throw new ErroApi(400, 'Ação desconhecida.');
});
