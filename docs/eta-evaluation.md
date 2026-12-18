# Avaliar o tempo de espera

O motor condiciona os tempos restantes à duração ativa observada e a tarefas
anteriores comparáveis. A mediana é a estimativa central padrão. Conclusões
futuras nunca podem entrar no cálculo de uma previsão passada.

O coletor registra no máximo um ponto por faixa de 30 segundos de execução e
até 128 pontos por tarefa. Ao observar uma conclusão explícita e confiável,
compara essas previsões com o tempo ativo realmente restante. Esperas humanas
confirmadas são descontadas. Tarefas interrompidas ou ambíguas não viram acertos.

## Novos pedidos durante a execução

O tempo exibido estima quanto falta para a execução atual terminar, considerando
as mensagens adicionais recebidas durante ela. Ele pode aumentar quando o pedido
muda; não é uma contagem regressiva fixa nem soma minutos por mensagem.

Uma mensagem adicional invalida o cache da estimativa imediatamente, preservando
o início e o tempo já decorrido da execução. O histórico passa a exigir pelo
menos oito exemplos com a mesma quantidade de pedidos conhecida naquele ponto.
Contagens finais e mensagens recebidas mais tarde nunca substituem esses dados.
Se faltar suporte, a API retorna `unavailable` com motivo `scope-changed`, e o
painel mostra **Sem estimativa / Faltam exemplos após novo pedido**, sem
reaproveitar o número do pedido anterior. O cálculo já terminou; não está preso
em uma fila. Os detalhes mostram a quantidade de exemplos e o mínimo de oito.
O coletor verifica a base automaticamente e pode voltar a estimar se houver
suporte, mas apenas aguardar não garante isso. `estimating` fica reservado à
leitura inicial do histórico. A interface também reconhece respostas de versões
anteriores que usavam esse estado indevidamente para `scope-changed`.
A confiança permanece baixa enquanto a precisão desse caso não tiver validação
separada.

O monitor reconhece mensagens, não interpreta o esforço descrito no texto.
Uma explicação curta e uma tarefa grande podem ambas alterar o pedido.
Respostas estruturadas a perguntas, contexto do IDE e registros duplicados não
aumentam a contagem. O banco retém apenas contagens numéricas nos marcos da
execução, sem textos. Registros antigos sem contagem continuam compatíveis,
mas não sustentam uma previsão de escopo ampliado até serem relidos.

Uma conclusão explícita encerra essa execução. Um novo início confirmado tem
seus próprios limites; o painel não inventa uma fila nem controla o que o agente
vai realizar. Esperas por resposta humana continuam separadas do tempo ativo.

## Revisão por duração

```sh
pnpm eta:review
```

O relatório usa até 200 tarefas pareadas recentes e 25.600 pontos. Cada tarefa
recebe o mesmo peso. Mostra a mediana atual e os candidatos fixos p35, p65 e
mediana das 32 execuções recentes, nos mesmos instantes em que foram salvos.
Não reconstrói candidatos retroativamente para tarefas antigas.

A revisão separa tarefas de até dois minutos, de dois a dez minutos e acima de
dez minutos. A duração final só é usada para avaliar; não é uma variável que o
motor conhece durante a previsão. Melhora na média pode esconder regressão em
um desses grupos.

O mínimo de 30 tarefas pareadas no total e oito em cada grupo é apenas um ponto
de revisão. A ferramenta conserva o método atual quando falta evidência ou
quando uma alternativa piora um grupo com suporte. Mesmo um candidato elegível
precisa de validação futura independente antes de mudar o produto. Não há
promoção automática nem aumento artificial da confiança.

## Como contribuir

Use tarefas com objetivo e critério de conclusão claros e mantenha o coletor
ligado até a conclusão explícita. Reporte erros do algoritmo com exemplos
sintéticos reproduzíveis. Não envie banco estatístico, prompts, sessões reais,
URLs móveis, senhas ou capturas com dados privados para issues ou pull requests.

Mais observações permitem medir melhor, mas não garantem estimativas exatas.
Um modelo pode errar vários minutos e continua precisando se abster quando
não há base compatível para a tarefa atual.
