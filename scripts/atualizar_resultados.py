import requests
import json
import os
import sys

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "pt-BR,pt;q=0.9",
    "Referer": "https://loterias.caixa.gov.br/",
}

# (base, nome usado para "último concurso")
FONTES = [
    ("https://servicebus2.caixa.gov.br/portaldeloterias/api/lotofacil", None),
    ("https://api.guidi.dev.br/loteria/lotofacil", "ultimo"),
    ("https://loteriascaixa-api.herokuapp.com/api/lotofacil", "latest"),
]

fontes_mortas = set()


def normalizar(d):
    """Aceita os formatos das diferentes fontes."""
    return {
        'numero': int(d.get('numero') or d.get('concurso')),
        'data': d.get('dataApuracao') or d.get('data'),
        'dezenas': sorted(int(x) for x in (d.get('listaDezenas') or d.get('dezenas'))),
    }


def buscar_concurso(numero=None):
    ultimo_erro = None
    for base, sufixo_ultimo in FONTES:
        if base in fontes_mortas:
            continue
        if numero:
            url = f"{base}/{numero}"
        else:
            url = f"{base}/{sufixo_ultimo}" if sufixo_ultimo else base
        try:
            r = requests.get(url, headers=HEADERS, timeout=15)
            r.raise_for_status()
            return normalizar(r.json())
        except Exception as e:
            ultimo_erro = e
            print(f"Fonte falhou ({base}): {e}")
            if isinstance(e, requests.HTTPError) and e.response is not None \
                    and e.response.status_code in (403, 429):
                fontes_mortas.add(base)  # não insiste nessa fonte
    raise RuntimeError(f"Nenhuma fonte respondeu: {ultimo_erro}")


def main():
    caminho = 'data/resultados.json'
    resultados = []
    if os.path.exists(caminho):
        with open(caminho) as f:
            resultados = json.load(f)

    numeros_existentes = {r['numero'] for r in resultados}

    ultimo = buscar_concurso()
    numero_atual = ultimo['numero']

    if numero_atual not in numeros_existentes:
        resultados.append(ultimo)
        numeros_existentes.add(numero_atual)

    inicio = max(1, numero_atual - 99)
    for n in range(inicio, numero_atual):
        if n in numeros_existentes:
            continue
        try:
            resultados.append(buscar_concurso(n))
            print(f"Baixado concurso {n}")
        except Exception as e:
            print(f"Erro no concurso {n}: {e}")

    resultados.sort(key=lambda x: x['numero'])

    with open(caminho, 'w') as f:
        json.dump(resultados, f)

    print(f"Total: {len(resultados)} concursos salvos")


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print(f"Falha: {e}")
        sys.exit(1)
