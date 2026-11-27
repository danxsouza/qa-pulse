# QA Pulse

Painel local para testes HTTP de performance e carga com k6. Esta primeira versão oferece configuração de carga, acompanhamento, limites e histórico local. É possível importar sistemas do QA Agent; a integração com QA Change Watcher permanece planejada.

## Começar

Requisitos: Node.js 20 ou superior e [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/) disponível no PATH.

```bash
npm start
```

Abra <http://localhost:4317>. Para usar outra porta, execute `PORT=4318 npm start`. Para parar o painel, pressione Ctrl+C no terminal.

Configure um endpoint HTTP, o ambiente, a quantidade de usuários virtuais, a rampa, o tempo de patamar e os limites; depois inicie o teste. A duração total inclui a rampa. O teste termina ao fim do patamar, sem rampa de descida. O k6 avalia os limites ao final. A taxa de erros usa a métrica `http_req_failed` do k6. Durante a execução, o p95 exibido usa até as últimas 10 mil amostras; o resultado final usa o resumo do k6.

Os resultados ficam em `output/execucoes/`, fora do Git. O painel aceita uma execução por vez. Esta versão não oferece autenticação, corpo HTTP, parâmetros de URL ou importação de scripts; métodos de escrita são enviados sem corpo. Evite incluir dados sensíveis no caminho da URL: o destino e os resultados são armazenados localmente. Para produção, marque a opção e confirme digitando PRODUÇÃO; só execute carga em destinos autorizados. A identificação de produção depende da informação fornecida pelo usuário.

## Verificação

```bash
npm test
```

## Sistemas e ambientes

Em **Sistemas**, cadastre, edite ou exclua sistemas e seus ambientes. O cadastro fica em `output/sistemas.json` e não contém credenciais. Para usar um ambiente, selecione-o em **Novo teste** e informe, opcionalmente, um caminho relativo à URL base. A classificação de produção do ambiente cadastrado é aplicada pelo servidor e exige confirmação antes da execução. O histórico preserva o nome do sistema, do ambiente e o destino usados, mesmo após alterações no cadastro.

Para importar do QA Agent, selecione a pasta do projeto (ou informe o caminho absoluto) e escolha os sistemas na prévia. Apenas nomes e URLs HTTP(S) sem credenciais, parâmetros ou fragmentos são importados; perfis sem ambientes válidos são ignorados. Revise em cada ambiente a opção de produção, pois nomes diferentes de `producao` e `production` não são classificados automaticamente. Arquivos do QA Agent são apenas lidos e sistemas com nome duplicado não são sobrescritos. A integração com QA Change Watcher permanece planejada.
