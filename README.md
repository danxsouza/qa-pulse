# QA Pulse

Painel local para testes HTTP de performance e carga com k6. Esta primeira versão oferece configuração de carga, acompanhamento, limites e histórico local. É possível importar sistemas do QA Agent; a integração com QA Change Watcher permanece planejada.

## Começar

Requisitos: Node.js 20 ou superior e [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/) disponível no PATH.

```bash
npm start
```

Abra <http://localhost:4317>. Para usar outra porta, execute `PORT=4318 npm start`. Para parar o painel, pressione Ctrl+C no terminal.

Configure um endpoint HTTP, o ambiente, a quantidade de usuários virtuais, a rampa, o tempo de patamar e os limites; depois inicie o teste. A duração total inclui a rampa. O teste termina ao fim do patamar, sem rampa de descida. O k6 avalia os limites ao final. A taxa de erros usa a métrica `http_req_failed` do k6. Durante a execução, o painel exibe gráficos em tempo real (latência p95, vazão/VUs e erros HTTP) e o p95 ao vivo usa até as últimas 10 mil amostras; o resultado final usa o resumo do k6 e permanece com os gráficos disponíveis no histórico.

Quando o teste gera dados suficientes para o exportador do k6, um relatório HTML completo também fica disponível em `output/execucoes/<id>.k6.html` com botões para abrir ou baixar diretamente pelo painel.

Os resultados ficam em `output/execucoes/`, fora do Git. O painel aceita uma execução por vez. Esta versão não oferece parâmetros de URL nem importação de scripts k6. Evite incluir dados sensíveis no caminho da URL: o destino e os resultados são armazenados localmente. Para produção, marque a opção e confirme digitando PRODUÇÃO; só execute carga em destinos autorizados. A identificação de produção depende da informação fornecida pelo usuário.

## Verificação

```bash
npm test
```

## Sistemas e ambientes

Em **Sistemas**, cadastre, edite ou exclua sistemas e seus ambientes. O cadastro fica em `output/sistemas.json` e não contém credenciais. Para usar um ambiente, selecione-o em **Novo teste** e informe, opcionalmente, um caminho relativo à URL base. A classificação de produção do ambiente cadastrado é aplicada pelo servidor e exige confirmação antes da execução. O histórico preserva o nome do sistema, do ambiente e o destino usados, mesmo após alterações no cadastro.

Para importar do QA Agent, selecione a pasta do projeto (ou informe o caminho absoluto) e escolha os sistemas na prévia. Apenas nomes e URLs HTTP(S) sem credenciais, parâmetros ou fragmentos são importados; perfis sem ambientes válidos são ignorados. Revise em cada ambiente a opção de produção, pois nomes diferentes de `producao` e `production` não são classificados automaticamente. Arquivos do QA Agent são apenas lidos e sistemas com nome duplicado não são sobrescritos. A integração com QA Change Watcher permanece planejada.

## Requisições autenticadas

Em **Novo teste**, configure opcionalmente um token Bearer, cabeçalhos personalizados e corpo JSON para POST, PUT e PATCH. Revise a prévia antes de iniciar: os valores de cabeçalhos, o token e o conteúdo do corpo ficam ocultos. Para JSON, o painel adiciona `Content-Type: application/json` se não informado. `Authorization` é reservado ao campo Bearer. Redirecionamentos automáticos estão desativados.

Token, valores dos cabeçalhos e corpo são mantidos em memória e enviados ao processo k6 por sua variável de ambiente; eles não são salvos no script temporário nem no histórico do QA Pulse e são apagados do formulário após o início. Outros processos com acesso às variáveis de ambiente do processo k6 podem ter acesso aos valores: use uma conta de sistema protegida. O painel não exibe a saída de erro detalhada do k6 para evitar vazamentos. A URL, o método e o resultado continuam salvos no histórico; não coloque segredos na URL.
