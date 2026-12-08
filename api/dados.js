import { rota, exigirLogin, banco, um, chaveCol, parHash, corpo, bumpRev, COLECOES, publico, semear, ErroApi, unidadeDe, chaveRev, podeUnidade } from './_lib.js';

const ID_OK = /^[A-Za-z0-9_.:-]{1,80}$/;
const MAX_DOC = 200 * 1024;

// GET            → todos os dados + revisão + usuário logado
// GET ?rev=1     → só a revisão (para saber se algo mudou)
// POST {col,id,doc} → grava um registro
// DELETE ?col=&id=  → apaga um registro
export default rota(['GET', 'POST', 'DELETE'], async (req, res) => {
  const u = unidadeDe(req); // ?u=icarai (padrão) ou ?u=centro
  const col_ = (c) => chaveCol(c, u);
  if (req.method === 'GET' && req.query.rev) {
    await exigirLogin(req, { leve: true });
    const rev = await um('GET', chaveRev(u));
    return res.status(200).json({ rev: Number(rev || 0) });
  }
  const usuario = await exigirLogin(req);
  // Login sem acesso a esta unidade: avisa quais pode abrir (a página troca sozinha).
  if (!podeUnidade(usuario, u)) {
    if (req.method === 'GET' && !req.query.foto) return res.status(200).json({ semUnidade: true, usuario: publico(usuario) });
    throw new ErroApi(403, 'Seu acesso não inclui esta unidade.');
  }
  // Recepção, professor e atendente só veem as telas próprias (api/experimental): nada de financeiro etc.
  if (['recepcao', 'professor', 'atendente'].includes(usuario.papel)) {
    if (req.method === 'GET' && !req.query.foto) return res.status(200).json({ restrito: true, usuario: publico(usuario) });
    throw new ErroApi(403, 'Seu acesso não permite esta ação.');
  }

  if (req.method === 'GET' && req.query.foto) {
    // Foto de rosto de um aluno (as fotos ficam fora da carga geral, que ficaria pesada).
    const bruto = await um('HGET', col_('fotos'), String(req.query.foto));
    return res.status(200).json({ foto: bruto ? JSON.parse(bruto) : null });
  }
  if (req.method === 'GET') {
    await semear(u);
    const cols = COLECOES.filter((c) => c !== 'fotos');
    const out = await banco([...cols.map((c) => ['HGETALL', col_(c)]), ['GET', chaveRev(u)]]);
    const dados = {};
    cols.forEach((c, i) => { dados[c] = Object.values(parHash(out[i])).map((v) => JSON.parse(v)); });
    return res.status(200).json({ dados, rev: Number(out[cols.length] || 0), usuario: publico(usuario) });
  }

  const col = String((req.method === 'POST' ? corpo(req).col : req.query.col) || '');
  if (!COLECOES.includes(col)) throw new ErroApi(400, 'Tipo de registro desconhecido.');

  if (req.method === 'POST') {
    const { id, doc } = corpo(req);
    if (!ID_OK.test(String(id || ''))) throw new ErroApi(400, 'Identificador inválido.');
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new ErroApi(400, 'Registro inválido.');
    const txt = JSON.stringify({ ...doc, id });
    if (txt.length > MAX_DOC) throw new ErroApi(413, 'Este registro ficou grande demais para salvar.');
    await banco([['HSET', col_(col), id, txt]]);
  } else {
    const id = String(req.query.id || '');
    if (!ID_OK.test(id)) throw new ErroApi(400, 'Identificador inválido.');
    await banco([['HDEL', col_(col), id]]);
  }
  const rev = await bumpRev(u);
  res.status(200).json({ ok: true, rev: Number(rev) });
});
