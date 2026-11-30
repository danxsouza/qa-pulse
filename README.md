# QA Pulse

Painel local para testes HTTP de performance e carga com k6. Esta primeira versão oferece configuração de carga, acompanhamento, limites e histórico local. É possível importar sistemas do QA Agent; a integração com QA Change Watcher permanece planejada.

## Começar

Requisitos: Node.js 20 ou superior e [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/) disponível no PATH.

```bash
npm start
```

Abra <http://localhost:4317>. Para usar outra porta, execute `PORT=4318 npm start`. Para parar o painel, pressione Ctrl+C no terminal.

Configure um endpoint HTTP, o ambiente, o perfil de carga e os limites; opcionalmente defina o status HTTP esperado e um trecho esperado no corpo e inicie o teste. Os perfis rápidos usam uma rampa seguida de patamar, sem descida. Em **Etapas personalizadas**, adicione até 20 etapas: cada uma define a duração em segundos e a quantidade de VUs ao final, incluindo 0 para descer. A soma das etapas é limitada a 3600 segundos e o pico a 200 VUs. Um gráfico mostra o perfil antes da execução. O k6 avalia os limites e verificações ao final. A taxa de erros usa a métrica `http_req_failed` do k6, e o painel também agrupa as respostas por código de status HTTP (`200`, `401`, `429`, `500`, erro de rede/timeout). Durante a execução, o painel exibe barra de progresso por fase ou etapa, cronômetro ao vivo, indicador na barra lateral e gráficos em tempo real (latência p95, vazão/VUs e erros HTTP), usando até as últimas 10 mil amostras para o p95 ao vivo; o resultado final usa o resumo do k6, permanece com os gráficos no histórico e pode ser reaproveitado com **Ajustar e repetir**.

Quando o teste gera dados suficientes para o exportador do k6, um relatório HTML completo também fica disponível em `output/execucoes/<id>.k6.html` com botões para abrir ou baixar diretamente pelo painel.

Para testes HTTP visuais, o resultado e o histórico exibem um relatório orientado: p95 e taxa de erros são avaliados contra as metas da própria execução, verificações funcionais são analisadas separadamente e as sugestões de investigação usam os códigos de resposta disponíveis. Vazão e tempo de espera são informativos, sem classificação universal. Execuções incompletas, resumos ausentes e amostras menores que 100 requisições recebem avisos; 100 é apenas um alerta indicativo, não uma garantia estatística. O relatório não identifica automaticamente a causa de problemas nem mede o carregamento visual de páginas no navegador. Scripts k6 continuam com a leitura rápida existente.

Na visão geral, a aprovação considera somente execuções com resultados de limites disponíveis; falhas de execução são contadas separadamente. O p95 exibido pertence à execução finalizada identificada no cartão, e não é uma média entre testes diferentes. Para analisar tendências de um teste, use o filtro do histórico e confira as diferenças de configuração na comparação.

Os resultados ficam em `output/execucoes/`, fora do Git. O painel aceita uma execução por vez. O formulário HTTP aceita parâmetros de consulta apenas em memória; scripts importados podem construir URLs conforme seu próprio código. Evite incluir dados sensíveis no caminho da URL: o destino e os resultados são armazenados localmente. Para produção, marque a opção e confirme digitando `producao` (acentos e maiúsculas são opcionais); só execute carga em destinos autorizados. A identificação de produção depende da informação fornecida pelo usuário.

## Verificação

```bash
npm test
```

## Sistemas e ambientes

Em **Sistemas**, cadastre, edite ou exclua sistemas e seus ambientes. O cadastro fica em `output/sistemas.json` e não contém credenciais. Para usar um ambiente, selecione-o em **Novo teste** e informe, opcionalmente, um caminho relativo à URL base. A classificação de produção do ambiente cadastrado é aplicada pelo servidor e exige confirmação antes da execução. O histórico preserva o nome do sistema, do ambiente e o destino usados, mesmo após alterações no cadastro.

Para importar do QA Agent, selecione a pasta do projeto (ou informe o caminho absoluto) e escolha os sistemas na prévia. Além de `url`, quando o ambiente no QA Agent define `apiUrl` diferente, o painel importa também o ambiente `(API)` correspondente e extrai as rotas estáticas em `routes/<empresa>/<sistema>/*Rotas.ts` (ou `routes/<sistema>/`), permitindo selecioná-las em **Novo teste** ou gerar testes no catálogo automaticamente. Apenas nomes, caminhos relativos válidos e URLs HTTP(S) sem credenciais, parâmetros ou fragmentos são importados; perfis sem ambientes válidos são ignorados. Revise em cada ambiente a opção de produção, pois nomes diferentes de `producao` e `production` não são classificados automaticamente. Arquivos do QA Agent são apenas lidos e sistemas com nome duplicado não são sobrescritos. A integração com QA Change Watcher permanece planejada.

## Requisições autenticadas e parâmetros de consulta

Em **Novo teste**, configure opcionalmente um token Bearer, parâmetros de consulta (Query Params), cabeçalhos personalizados e corpo JSON para POST, PUT e PATCH. Revise a prévia antes de iniciar: os valores de parâmetros, cabeçalhos, token e conteúdo do corpo ficam ocultos. Para JSON, o painel adiciona `Content-Type: application/json` se não informado. `Authorization` é reservado ao campo Bearer. Redirecionamentos automáticos estão desativados.

Ao colar uma URL com parâmetros no teste HTTP visual, o painel os separa para **Requisição HTTP avançada** e mantém a URL do endpoint sem a consulta. Isso também funciona ao informar um caminho em um ambiente cadastrado. Parâmetros já preenchidos são preservados, inclusive nomes repetidos; valores vazios também são aceitos. Valores permanecem em memória e precisam ser preenchidos novamente ao preparar um teste salvo. Parâmetros são codificados como formulário de URL, de modo que a representação pode mudar (por exemplo, espaços podem virar `+`); para URLs assinadas que dependam da codificação exata, essa conversão pode invalidar a assinatura. Fragmentos e credenciais na URL continuam não sendo aceitos.

Token, valores dos parâmetros de consulta, valores dos cabeçalhos e corpo são mantidos em memória e enviados ao processo k6 por sua variável de ambiente; eles não são salvos no script temporário nem no histórico do QA Pulse e são apagados do formulário após o início. Outros processos com acesso às variáveis de ambiente do processo k6 podem ter acesso aos valores: use uma conta de sistema protegida. O painel não exibe a saída de erro detalhada do k6 para evitar vazamentos. A URL base, o método e o resultado continuam salvos no histórico; não coloque segredos na URL.

Quando o k6 falha, o painel mostra orientações gerais com base no código de encerramento ou na falha de inicialização. Essas mensagens não incluem a saída do processo, que pode conter dados sensíveis; códigos não reconhecidos recebem uma orientação genérica.

## Teste de página no navegador

Em **Novo teste → Página no navegador**, informe a URL e o ambiente e revise antes de iniciar. O k6 precisa de um navegador Chromium compatível instalado; se não for encontrado automaticamente, inicie o painel com `K6_BROWSER_EXECUTABLE_PATH` apontando para o executável. O painel abre uma página em modo automatizado, aguarda o carregamento e observa a página por alguns segundos. É uma visita de laboratório nesta máquina, não um teste de carga nem uma medição de usuários reais.

O relatório mostra LCP, CLS e uma estimativa de INP de uma interação quando ela for registrada pelo navegador. Para tentar medi-la, informe opcionalmente um seletor CSS: o navegador clicará nele, o que pode alterar dados ou navegar para outra página; escolha somente uma ação autorizada que permaneça na mesma página. Sem interação, INP normalmente não é medido. A estimativa usa eventos de interação registrados durante o clique, e pode não representar o INP de uma visita completa. Redirecionamentos e recursos da página podem acessar outros destinos; use páginas autorizadas. O teste não usa autenticação de navegador existente e não simula dispositivos ou rede móvel.

A URL da página pode conter parâmetros de consulta, que são enviados ao navegador sem separá-los em campos. O painel registra no histórico apenas o endereço sem parâmetros e uma indicação de que eles existiam; ao repetir, informe-os novamente. Para evitar que a URL completa apareça nos artefatos do k6, o resumo e o HTML do k6 não são exportados para essas execuções; o relatório de Core Web Vitals continua disponível no painel. A URL completa é passada ao processo k6 em uma variável de ambiente e enviada à página: outros processos autorizados, a página, serviços externos ou seus registros podem acessá-la. O caminho da URL e o seletor são salvos no histórico; não coloque segredos neles. Credenciais na URL e fragmentos continuam não sendo aceitos.

As faixas de referência são da [documentação Web Vitals](https://web.dev/articles/vitals?hl=pt-br). A avaliação oficial considera o percentil 75 de experiências reais por dispositivo; uma visita isolada não comprova que o site atende esse critério. Métricas ausentes ou de testes interrompidos aparecem como não medidas. O relatório fica na execução e no histórico; a comparação de testes HTTP não inclui testes de página.

## Scripts k6

Em **Novo teste**, escolha **Script k6** para escrever ou colar JavaScript, ou importar um arquivo `.js` independente de até 128 KB. Salve a versão do script, revise seu código, escolha o sistema e ambiente ou declare um destino avulso, informe variáveis e confirme que confia no script. Alterar o código exige salvar uma nova versão e revisar novamente. Revise a prévia antes de executar. Os scripts ficam em `output/scripts-k6/` e o histórico registra nome e SHA-256 do conteúdo executado. O script mantém suas próprias opções de carga, duração e limites; os gráficos mostram as métricas HTTP disponíveis.

No modo **Visual**, use **Ver script gerado** e **Criar script editável** para partir da configuração HTTP. A conversão copia o código e a URL para o modo de script e transfere os dados da requisição para `PULSE_REQUEST`, uma variável temporária cujo valor não é salvo. O script usa `PULSE_BASE_URL` como destino. No editor, **Criar teste visual** reconstrói o formulário somente para scripts gerados pelo QA Pulse com opções e código suportados, desde que a variável `PULSE_REQUEST` original esteja disponível. É possível alterar etapas e limites em `options`; código, cenários ou opções adicionais são recusados para evitar perda de comportamento. A conversão solicita confirmação antes de substituir o formulário e preserva o script. Ao preparar novamente um teste salvo, preencha o valor de `PULSE_REQUEST` novamente quando necessário.

A URL declarada é passada em `__ENV.PULSE_BASE_URL`, mas o painel não força o script a utilizá-la nem consegue identificar todos os destinos que ele acessará. A confirmação de produção depende do ambiente declarado. Execute apenas código confiável e revise também seus imports: o k6 pode acessar a rede, ler arquivos acessíveis e gerar arquivos. Somente o arquivo `.js` é copiado; dependências locais relativas e arquivos auxiliares não são importados.

Valores das variáveis informadas são passados ao processo por variáveis de ambiente e não são gravados intencionalmente pelo painel. O próprio script, suas dependências ou as métricas que ele gerar podem expor ou gravar esses valores nos resultados, relatórios ou em outros destinos; revise-o antes de usar credenciais. Não grave segredos no código, que é salvo localmente. Outros processos autorizados a inspecionar o ambiente do k6 podem ver as variáveis.

## Comparar execuções

Em **Comparar**, selecione uma execução de referência e outra para confrontar lado a lado. A tabela usa as métricas finais do resumo do k6: latência p95, vazão média, requisições e taxa de erros. A duração é o tempo observado entre início e fim pelo painel; a diferença é a segunda execução menos a referência. Taxa de erros mostra diferença em pontos percentuais e variação relativa. Quando a referência é zero, a variação percentual não é calculada.

A comparação também mostra os limites registrados em cada resumo e avisa sobre diferenças ou dados ausentes de configuração. Cabeçalhos, corpos, autenticação e variáveis não são guardados no histórico e podem ser diferentes. Para scripts, o hash identifica o conteúdo, mas o destino é declarado e parâmetros ou dependências externas podem mudar. Resultados parciais ou sem resumo final devem ser interpretados com cuidado; valores ausentes aparecem como indisponíveis. A comparação não classifica automaticamente regressões.

## Catálogo de testes

Em **Novo teste** ou **Scripts k6**, use **Salvar no catálogo** para guardar a configuração reutilizável. Em **Catálogo de testes**, prepare, edite, duplique ou exclua um teste. Ao preparar, revise a configuração novamente; mudanças feitas apenas na execução não atualizam o cadastro até usar **Salvar alterações no catálogo**. O botão **Desvincular teste salvo** permite preparar uma execução avulsa.

Os cadastros em `output/testes.json` podem lembrar os nomes de parâmetros de consulta, cabeçalhos, variáveis de script e flags de Bearer/JSON para preencher os campos ao preparar, mas nunca guardam tokens, valores de parâmetros, valores de cabeçalhos, corpo da requisição ou valores de variáveis. Esses valores precisam ser informados novamente. Não coloque segredos na URL, no caminho ou no nome do teste. Cada execução vinculada registra o identificador e o nome do teste no momento da execução; o **Histórico** permite buscar por texto, filtrar por status ou teste salvo (exibindo curvas de tendência de p95 e vazão e classificação de estabilidade), marcar duas execuções para comparar, repetir uma execução ou excluir execuções individuais sem afetar o catálogo.

Os testes que usam script guardam a referência e o hash do script no momento do salvamento. Se o conteúdo mudar, o painel avisa ao preparar; sempre revise o código e confirme confiança antes de executar. A confirmação de produção continua obrigatória em cada execução. Se um sistema, ambiente ou script salvo não estiver disponível, será necessário recuperá-lo ou ajustar a configuração.
