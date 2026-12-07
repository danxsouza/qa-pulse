# QA Pulse

Painel local para rodar testes de **performance e carga HTTP** com o [k6](https://k6.io/), sem precisar escrever script. Você configura o endpoint, a carga e os limites num formulário, acompanha a execução em tempo real e consulta o resultado e o histórico depois.

Tudo roda na sua máquina: o painel só escuta em `127.0.0.1` e os dados ficam na pasta `output/`, fora do Git.

## O que dá para fazer

- **Teste HTTP visual**: informe URL, método, perfil de carga (rampa + patamar ou etapas personalizadas) e limites de p95 e taxa de erros.
- **Requisições autenticadas**: token Bearer, parâmetros de consulta, cabeçalhos e corpo JSON. Os valores ficam só em memória e não vão para o histórico.
- **Teste de página no navegador**: mede LCP, CLS e uma estimativa de INP (Core Web Vitals) com o navegador do k6.
- **Scripts k6**: escreva, cole ou importe um `.js` e execute com revisão e confirmação de confiança. Também dá para gerar um script a partir do teste visual.
- **Acompanhamento ao vivo**: progresso por fase, cronômetro e gráficos de latência p95, vazão/VUs e erros por código HTTP.
- **Relatórios**: resumo orientado no painel e relatório HTML completo do k6 por execução.
- **Histórico e comparação**: busque execuções, veja tendências, compare duas execuções e repita um teste com **Ajustar e repetir**.
- **Catálogo, sistemas e ambientes**: salve testes reutilizáveis e cadastre sistemas com seus ambientes (homologação, produção etc.).

## Requisitos

| Item | Versão |
| --- | --- |
| [Node.js](https://nodejs.org/) | 20 ou superior |
| [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/) | instalado e disponível no `PATH` |
| Chromium/Chrome | somente para o teste de página no navegador |

O QA Pulse não tem dependências npm, então não é preciso rodar `npm install`.

## Como usar

```bash
git clone https://github.com/danxsouza/qa-pulse.git
cd qa-pulse
npm start
```

Abra <http://localhost:4317>. Para usar outra porta:

```bash
PORT=4318 npm start
```

Para parar o painel, pressione `Ctrl+C` no terminal.

### Primeiro teste

1. Abra **Novo teste**.
2. Em **Destino**, informe a URL de um endpoint que você tem autorização para testar e o ambiente.
3. Em **Perfil de carga**, escolha um perfil rápido ou monte etapas personalizadas.
4. Em **Limites e verificações**, defina o p95 e a taxa de erros aceitáveis (e, se quiser, o status HTTP e um trecho esperado no corpo).
5. Revise a **Prévia da execução** e inicie. O resultado aparece em **Execução** e depois em **Histórico**.

> Para um primeiro contato, use uma carga baixa (poucos VUs, poucos segundos) e um destino seu, como um servidor local.

## Telas do painel

| Menu | Para que serve |
| --- | --- |
| **Visão geral** | Resumo das execuções, última execução e atalhos |
| **Novo teste** | Configurar e iniciar um teste HTTP, de página ou um script k6 |
| **Execução** | Acompanhar o teste em andamento |
| **Catálogo de testes** | Preparar, editar, duplicar ou excluir testes salvos |
| **Scripts k6** | Gerenciar scripts salvos |
| **Sistemas** | Cadastrar sistemas e ambientes, ou importar do QA Agent |
| **Histórico** | Buscar, filtrar, repetir ou excluir execuções |
| **Comparar** | Confrontar duas execuções lado a lado |

## Perfis de carga

- **Perfis rápidos**: uma rampa de subida seguida de patamar, sem descida.
- **Etapas personalizadas**: até 20 etapas, cada uma com duração em segundos e quantidade de VUs ao final (use 0 para descer). A soma das etapas é limitada a **3600 segundos** e o pico a **200 VUs**. Um gráfico mostra o perfil antes da execução.

O painel executa **um teste por vez**.

## Como ler o resultado

- O k6 avalia os limites e as verificações ao final. A taxa de erros usa a métrica `http_req_failed` do k6.
- As respostas são agrupadas por código HTTP (`200`, `401`, `429`, `500`, erro de rede/timeout).
- **p95 e taxa de erros** são avaliados contra as metas da própria execução. **Verificações funcionais** são analisadas à parte. **Vazão** e **tempo de espera** são apenas informativos.
- Execuções incompletas, resumos ausentes e amostras com menos de 100 requisições geram avisos. Esse número é só um alerta, não uma garantia estatística.
- O relatório não identifica a causa de um problema nem mede o carregamento visual de páginas; ele sugere onde investigar com base nos códigos de resposta.
- O gráfico de p95 ao vivo usa até as últimas 10 mil amostras. O resultado final vem do resumo do k6.
- Quando há dados suficientes, o relatório HTML completo do k6 fica em `output/execucoes/<id>.k6.html`, com botões para abrir ou baixar pelo painel.
- Na visão geral, a aprovação considera só execuções com resultado de limites; falhas de execução são contadas à parte. O p95 exibido pertence à execução indicada no cartão, não é média entre testes.

## Teste de página no navegador

Em **Novo teste → Página no navegador**, informe a URL e o ambiente. O k6 abre a página em modo automatizado, espera o carregamento e observa por alguns segundos.

- É uma **visita de laboratório** nesta máquina, não um teste de carga nem uma medição de usuários reais.
- Mede **LCP**, **CLS** e, se houver interação, uma estimativa de **INP**. Para tentar medir o INP, informe um seletor CSS: o navegador vai clicar nele, o que pode alterar dados ou navegar. Use apenas uma ação autorizada que permaneça na mesma página.
- Precisa de um Chromium compatível. Se o k6 não encontrar, informe o executável:

  ```bash
  K6_BROWSER_EXECUTABLE_PATH="/caminho/para/chrome" npm start
  ```

- Não usa sua sessão de navegador existente e não simula dispositivos nem rede móvel.
- Parâmetros de consulta na URL são enviados ao navegador. O histórico guarda só o endereço sem parâmetros. Por isso, o resumo e o HTML do k6 não são exportados nessas execuções.
- As faixas de referência vêm da [documentação Web Vitals](https://web.dev/articles/vitals?hl=pt-br). Uma visita isolada não comprova que um site atende ao critério oficial (percentil 75 de experiências reais).

## Requisições autenticadas e parâmetros

Em **Novo teste**, você pode configurar opcionalmente:

- token **Bearer** (o cabeçalho `Authorization` é reservado a esse campo);
- **Query Params** e **cabeçalhos** personalizados;
- **corpo JSON** para `POST`, `PUT` e `PATCH` (o painel adiciona `Content-Type: application/json` se você não informar).

Ao colar uma URL com parâmetros, o painel os separa em **Requisição HTTP avançada** e mantém a URL do endpoint sem a consulta. Nomes repetidos e valores vazios são preservados. Os parâmetros são codificados como formulário de URL (espaços podem virar `+`), o que pode invalidar URLs assinadas que dependam da codificação exata. Fragmentos (`#`) e credenciais na URL não são aceitos.

Redirecionamentos automáticos ficam desativados.

## Scripts k6

Em **Novo teste → Script k6**, escreva ou cole JavaScript, ou importe um arquivo `.js` independente de até 128 KB.

1. Salve a versão do script e revise o código.
2. Escolha o sistema e o ambiente (ou declare um destino avulso) e informe variáveis.
3. Confirme que confia no script e revise a prévia.

Alterar o código exige salvar uma nova versão e revisar de novo. Os scripts ficam em `output/scripts-k6/` e o histórico registra o nome e o SHA-256 do conteúdo executado. O script mantém suas próprias opções de carga, duração e limites.

No modo **Visual**, use **Ver script gerado** e **Criar script editável** para partir da configuração HTTP. Em scripts gerados pelo QA Pulse, **Criar teste visual** reconstrói o formulário, desde que o script use apenas opções e código suportados. Os dados da requisição vão para `PULSE_REQUEST` (variável temporária, não salva) e o destino para `PULSE_BASE_URL`.

> **Execute apenas código em que você confia.** O k6 pode acessar a rede, ler arquivos acessíveis e gerar arquivos. Somente o `.js` é copiado: dependências locais relativas e arquivos auxiliares não são importados.

## Sistemas, ambientes e catálogo

- **Sistemas**: cadastre, edite ou exclua sistemas e ambientes. O cadastro fica em `output/sistemas.json` e não guarda credenciais. O histórico preserva o sistema, o ambiente e o destino usados, mesmo que o cadastro mude depois.
- **Catálogo de testes**: use **Salvar no catálogo** para guardar uma configuração reutilizável em `output/testes.json`. Ao preparar um teste salvo, revise a configuração novamente. O botão **Desvincular teste salvo** permite fazer uma execução avulsa.
- Testes salvos lembram os **nomes** de parâmetros, cabeçalhos e variáveis, mas nunca os valores, o token nem o corpo. Informe-os de novo a cada execução.
- Testes com script guardam o hash do script. Se o conteúdo mudar, o painel avisa.

### Importar do QA Agent (opcional)

Se você usa o QA Agent, selecione a pasta do projeto (ou informe o caminho absoluto) em **Sistemas** e escolha os sistemas na prévia. Além de `url`, o painel importa o ambiente `(API)` quando o `apiUrl` é diferente e extrai as rotas estáticas de `routes/<empresa>/<sistema>/*Rotas.ts` (ou `routes/<sistema>/`).

Só são importados nomes, caminhos relativos válidos e URLs HTTP(S) sem credenciais, parâmetros ou fragmentos. Os arquivos do QA Agent são apenas lidos, e sistemas com nome duplicado não são sobrescritos. Revise a opção de produção em cada ambiente importado. A integração com o QA Change Watcher ainda é apenas planejada.

## Histórico e comparação

- **Histórico**: busque por texto, filtre por status ou teste salvo, veja curvas de tendência de p95 e vazão com classificação de estabilidade, repita uma execução ou exclua execuções individuais (isso não afeta o catálogo).
- **Comparar**: escolha uma execução de referência e outra. A tabela mostra p95, vazão média, requisições e taxa de erros, e a diferença é a segunda menos a referência. A comparação avisa sobre limites e configurações diferentes, mas não classifica regressões automaticamente. Testes de página no navegador não entram na comparação.

## Segurança e privacidade

**Use o QA Pulse apenas em sistemas que você tem autorização para testar.** Teste de carga contra um serviço de terceiros sem permissão pode causar indisponibilidade e ser ilegal.

- O painel só aceita conexões locais (`127.0.0.1`/`localhost`).
- **Produção**: marque a opção no teste e confirme digitando `producao` (acentos e maiúsculas são opcionais). A identificação de produção depende do que você informa; em ambientes importados, nomes diferentes de `producao` e `production` não são detectados automaticamente.
- **Segredos**: token, valores de parâmetros, valores de cabeçalhos, corpo e variáveis de script ficam em memória e são enviados ao k6 por variável de ambiente. Não são salvos no script temporário nem no histórico, e o formulário é limpo após o início. Outros processos com acesso ao ambiente do k6 podem lê-los, então use uma conta de sistema protegida.
- O painel não exibe a saída de erro detalhada do k6, porque ela pode conter dados sensíveis. Em caso de falha, mostra orientações gerais.
- **Não coloque segredos** na URL, no caminho, no seletor, no nome do teste nem no código de scripts: esses itens são salvos localmente.
- Um script k6 próprio pode gravar ou expor valores nos resultados e relatórios. Revise-o antes de usar credenciais.

## Onde ficam os dados

Tudo em `output/`, que está no `.gitignore`:

| Caminho | Conteúdo |
| --- | --- |
| `output/execucoes/` | Resultados, resumos e relatórios HTML do k6 |
| `output/scripts-k6/` | Scripts k6 salvos |
| `output/sistemas.json` | Sistemas e ambientes |
| `output/testes.json` | Catálogo de testes |

Para limpar tudo, pare o painel e apague a pasta `output/`.

## Desenvolvimento

```bash
npm test
```

Usa o test runner nativo do Node (`node --test`), sem dependências extras. Estrutura:

| Caminho | Conteúdo |
| --- | --- |
| `server.mjs` | Servidor HTTP local, validação e execução do k6 |
| `scripts-k6.mjs`, `browser-test.mjs` | Geração dos scripts k6 |
| `catalog.mjs`, `saved-tests.mjs` | Catálogo de sistemas e de testes |
| `public/` | Interface web (HTML, CSS e JavaScript sem build) |
| `test/` | Testes automatizados |

## Solução de problemas

| Sintoma | O que verificar |
| --- | --- |
| O teste falha ao iniciar | Rode `k6 version` no terminal. O k6 precisa estar no `PATH` do processo que iniciou o `npm start`. |
| `EADDRINUSE` ao iniciar | A porta 4317 está em uso. Use `PORT=4318 npm start`. |
| Teste de página não encontra o navegador | Defina `K6_BROWSER_EXECUTABLE_PATH` com o caminho do Chrome/Chromium. |
| INP aparece como não medido | É esperado sem interação. Informe um seletor CSS para tentar medir. |
| Valores sumiram ao repetir um teste | É proposital: segredos nunca são salvos. Preencha-os novamente. |

## Licença

Distribuído sob a licença [MIT](LICENSE).

## Status

Primeira versão, em evolução. A integração com o QA Change Watcher está planejada.
