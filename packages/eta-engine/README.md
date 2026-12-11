# ETA Engine

Motor Node local para estimar tempo restante da tarefa atual a partir de
execuções comparáveis. Usa quantis empíricos condicionados ao tempo ativo,
metadados técnicos, SQLite nativo e avaliação online. Não acessa originais,
prompts ou serviços de IA.

`EtaEngine` recebe `TaskObservation`, retorna `EtaPrediction` e isola falhas
de persistência. `HistoryStore` permite testes sintéticos e `SqliteHistory`
implementa armazenamento privado. O módulo pode ser desativado sem afetar
o monitoramento principal.

Métodos, limites, confiança, armazenamento e configuração estão em
[eta-evaluation.md](../../docs/eta-evaluation.md).
