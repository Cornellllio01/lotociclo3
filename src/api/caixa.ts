import { Concurso } from '../models';
import { SQLiteDatabase } from 'expo-sqlite';
import {
  ultimoConcurso,
  salvarConcurso,
  getCicloAtivo,
  resetarCiclo,
  atualizarCiclo,
  conferenciaAutomatica,
  reprocessarCiclos,
} from '../database/db';

const BASE = 'https://servicebus2.caixa.gov.br/portaldeloterias/api/lotofacil';
const GITHUB_RESULTADOS_URL =
  'https://raw.githubusercontent.com/Cornellllio01/lotociclo3/master/data/resultados.json';

interface CaixaResponse {
  numero: number;
  dataApuracao: string;
  listaDezenas: string[];
  listaRateioPremio?: Array<{
    faixa: number;
    numeroDeGanhadores: number;
    valorPremio: number;
  }>;
}

interface ResultadoHistorico {
  numero: number;
  data: string;
  dezenas: number[];
}

function carregarBaseLocal(): ResultadoHistorico[] {
  // Base offline versionada e atualizada diariamente pelo GitHub Actions
  return require('../../data/resultados.json') as ResultadoHistorico[];
}

function mapCaixaToConcurso(data: CaixaResponse): Concurso {
  const premiacao: NonNullable<Concurso['premiacao']> = {};
  (data.listaRateioPremio ?? []).forEach(rateio => {
    if (rateio.faixa === 1) premiacao.quinze = rateio.valorPremio;
    else if (rateio.faixa === 2) premiacao.catorze = rateio.valorPremio;
    else if (rateio.faixa === 3) premiacao.treze = rateio.valorPremio;
    else if (rateio.faixa === 4) premiacao.doze = rateio.valorPremio;
    else if (rateio.faixa === 5) premiacao.onze = rateio.valorPremio;
  });

  return {
    numero: data.numero,
    data: data.dataApuracao,
    dezenas: data.listaDezenas.map(d => parseInt(d, 10)).sort((a, b) => a - b),
    premiacao: Object.keys(premiacao).length > 0 ? premiacao : undefined,
    criado_em: new Date().toISOString(),
  };
}

async function buscarHistoricoJson(): Promise<ResultadoHistorico[]> {
  try {
    const response = await fetch(GITHUB_RESULTADOS_URL);
    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data) && data.length > 0) {
        return data as ResultadoHistorico[];
      }
    }
  } catch (err) {
    console.warn('Falha ao baixar data/resultados.json do GitHub, usando base local:', err);
  }
  return carregarBaseLocal();
}

export async function buscarUltimo(): Promise<Concurso> {
  const response = await fetch(BASE);
  if (!response.ok) throw new Error('Falha ao buscar último concurso da Caixa');
  const data: CaixaResponse = await response.json();
  return mapCaixaToConcurso(data);
}

export async function buscarConcurso(numero: number): Promise<Concurso> {
  const response = await fetch(`${BASE}/${numero}`);
  if (!response.ok) throw new Error(`Falha ao buscar concurso ${numero} da Caixa`);
  const data: CaixaResponse = await response.json();
  return mapCaixaToConcurso(data);
}

/**
 * Baixa e importa até `quantidade` concursos mais recentes (ou todos se `quantidade <= 0`),
 * usando data/resultados.json (GitHub ou bundle local) e completando concursos novos via Caixa.
 * Retorna a quantidade de novos concursos adicionados.
 */
export async function baixarHistorico(db: SQLiteDatabase, quantidade: number = 50): Promise<number> {
  const existentesRows = await db.getAllAsync<{ numero: number }>(`SELECT numero FROM concursos;`);
  const existentes = new Set(existentesRows.map(r => r.numero));

  const historico = await buscarHistoricoJson();
  let numeroAlvo = historico.length > 0 ? historico[historico.length - 1].numero : 0;

  let ultimoCaixa: Concurso | null = null;
  try {
    ultimoCaixa = await buscarUltimo();
    if (ultimoCaixa.numero > numeroAlvo) {
      numeroAlvo = ultimoCaixa.numero;
    }
  } catch (err) {
    console.warn('Não foi possível consultar o último concurso da Caixa:', err);
  }

  if (numeroAlvo === 0) return 0;

  const inicio = quantidade > 0 ? Math.max(1, numeroAlvo - quantidade + 1) : 1;
  const doJson = historico.filter(c => c.numero >= inicio && c.numero <= numeroAlvo && !existentes.has(c.numero));
  const inseridos: Concurso[] = [];

  if (doJson.length > 0) {
    const agora = new Date().toISOString();
    await db.withTransactionAsync(async () => {
      for (const c of doJson) {
        await db.runAsync(
          `INSERT OR IGNORE INTO concursos (numero, data, dezenas, premiacao, criado_em) VALUES (?, ?, ?, ?, ?);`,
          [c.numero, c.data, JSON.stringify([...c.dezenas].sort((a, b) => a - b)), null, agora]
        );
        existentes.add(c.numero);
        inseridos.push({
          numero: c.numero,
          data: c.data,
          dezenas: [...c.dezenas].sort((a, b) => a - b),
          criado_em: agora,
        });
      }
    });
  }

  // Completa concursos recentes que ainda não estejam em data/resultados.json
  for (let n = inicio; n <= numeroAlvo; n++) {
    if (existentes.has(n)) continue;
    try {
      const conc = ultimoCaixa && n === ultimoCaixa.numero ? ultimoCaixa : await buscarConcurso(n);
      await salvarConcurso(db, conc);
      existentes.add(conc.numero);
      inseridos.push(conc);
    } catch (err) {
      console.warn(`Erro ao baixar concurso ${n}:`, err);
    }
  }

  if (inseridos.length > 0) {
    await reprocessarCiclos(db);
    for (const conc of inseridos) {
      await conferenciaAutomatica(db, conc.numero, conc.dezenas);
    }
  }

  return inseridos.length;
}

/**
 * Sincroniza todos os concursos faltantes até o último disponível na Caixa.
 * Retorna a quantidade de novos concursos importados.
 */
export async function sincronizarResultados(db: SQLiteDatabase): Promise<number> {
  try {
    const ultimoLocal = await ultimoConcurso(db);
    const ultimoCaixa = await buscarUltimo();

    if (!ultimoLocal) {
      // Primeira execução: popula os últimos concursos rapidamente usando data/resultados.json + Caixa
      return await baixarHistorico(db, 100);
    }

    if (ultimoCaixa.numero <= ultimoLocal.numero) {
      return 0;
    }

    const faltantes = ultimoCaixa.numero - ultimoLocal.numero;
    if (faltantes > 5) {
      return await baixarHistorico(db, faltantes);
    }

    let novos = 0;
    let atual = ultimoLocal.numero + 1;
    while (atual <= ultimoCaixa.numero) {
      try {
        const conc = atual === ultimoCaixa.numero ? ultimoCaixa : await buscarConcurso(atual);
        await salvarConcurso(db, conc);

        const ciclo = await getCicloAtivo(db);
        if (!ciclo) await resetarCiclo(db, conc.numero);
        await atualizarCiclo(db, conc.dezenas, conc.numero);
        await conferenciaAutomatica(db, conc.numero, conc.dezenas);

        novos++;
        atual++;
      } catch (err) {
        console.warn(`Erro ao sincronizar concurso ${atual}:`, err);
        break;
      }
    }

    return novos;
  } catch (error) {
    console.error('Erro na sincronização de resultados:', error);
    throw error;
  }
}
