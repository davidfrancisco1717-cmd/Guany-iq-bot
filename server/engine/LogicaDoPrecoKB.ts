import type { KnowledgeConceptEntry } from '../../shared/types.ts';

/**
 * Base de Conhecimento Estruturada — A Lógica do Preço (Jhones Silva)
 * Módulo 19: Registo formal de todos os conceitos, regras de identificação,
 * condições necessárias, invalidação, leituras compradora/vendedora,
 * indecisões e interdependências.
 */
export const LOGICA_DO_PRECO_KB: KnowledgeConceptEntry[] = [
  {
    id: 'leitura-candles',
    name: 'Leitura dos Candles (Pavios e Domínios)',
    definition:
      'Interpretação de abertura, fechamento, máxima, mínima e função distinta de cada pavio conforme a cor do candle.',
    identificationRules: [
      'Candle verde: pavio superior = percurso comprador até à máxima; pavio inferior = especulação vendedora até à mínima.',
      'Candle vermelho: pavio inferior = percurso vendedor até à mínima; pavio superior = especulação compradora até à máxima.',
      'Pressão de baixa localiza-se acima do corpo e pressão de alta localiza-se abaixo do corpo (pág. 9).',
    ],
    requiredConditions: [
      'Candle fechado e validado.',
      'Comparação obrigatória do pavio com lotes, defesas e posicionamentos anteriores.',
    ],
    invalidationConditions: [
      'Interpretar um pavio isoladamente como rejeição sem verificar lotes e defesas.',
    ],
    bullishInterpretation:
      'Compradores vencem a disputa na mínima e deixam interesse na ponta superior para continuação ou transferência.',
    bearishInterpretation:
      'Vendedores vencem a disputa na máxima e deixam interesse na ponta inferior para continuação ou transferência.',
    indecisionCases: 'Doji ou pavios simétricos equilibrados travados dentro de posicionamentos opostos.',
    relatedConcepts: ['pressao-alta-baixa', 'liquidez-pavios', 'defesas'],
  },
  {
    id: 'vela-comando',
    name: 'Vela de Comando (Abertura na Extremidade)',
    definition:
      'Primeiro registo de uma nova posição com domínio imediato desde a abertura, sem pavio contrário.',
    identificationRules: [
      'Comando de alta: candle verde com abertura na mínima (pavio inferior ausente ou residual).',
      'Comando de baixa: candle vermelho com abertura na máxima (pavio superior ausente ou residual).',
      'Pode dividir um lote e o seu domínio inicia na taxa de abertura.',
    ],
    requiredConditions: [
      'Ausência do pavio contrário à direção do corpo.',
      'Combinação com as 2 a 3 velas anteriores para validar ciclo e posição.',
    ],
    invalidationConditions: [
      'Mais de 3 rompimentos posteriores (comando expirado, pág. 8).',
      'Confundir com Nova Alta ou Nova Baixa.',
    ],
    bullishInterpretation:
      'Retorno dentro do domínio do comando de alta sem travamento sugere continuação compradora.',
    bearishInterpretation:
      'Retorno dentro do domínio do comando de baixa sem travamento sugere continuação vendedora.',
    indecisionCases: 'Preço trava com corpo ou pavio exatamente na abertura ou 50% do comando.',
    relatedConcepts: ['lotes-divisoes', 'novas-posicoes', 'vela-final-taxa'],
  },
  {
    id: 'vela-final-taxa',
    name: 'Vela Final de Taxa',
    definition:
      'Candle que encerra o preço anterior e pode fechar um lote, marcando que a próxima vela inicia nova posição.',
    identificationRules: [
      'Vela de fechamento de lote ou descanso com níveis de abertura e extremidade de pavio bem definidos.',
      'Indica encerramento momentâneo da pressão anterior (págs. 1–4, 6 e 8).',
    ],
    requiredConditions: [
      'Verificar se fechou dentro de domínio comprador ou vendedor.',
      'Confirmar ausência de pressão contrária e de travamento em defesa antes de continuar.',
    ],
    invalidationConditions: [
      'Nunca abrir operação automaticamente logo após uma vela final de taxa sem confirmação da nova posição.',
    ],
    bullishInterpretation: 'Final de taxa vendedor fechado em domínio comprador com confirmação seguinte de compra.',
    bearishInterpretation: 'Final de taxa comprador fechado em domínio vendedor com confirmação seguinte de venda.',
    indecisionCases: 'Vela final de taxa sem quebra de defesa nem confirmação na vela seguinte.',
    relatedConcepts: ['lotes-divisoes', 'novas-posicoes', 'vela-comando'],
  },
  {
    id: 'nova-alta-baixa',
    name: 'Nova Alta e Nova Baixa',
    definition:
      'Sequência de primeiro registo seguida por candle da mesma direção que supera a máxima/mínima e fecha além do primeiro registo.',
    identificationRules: [
      'Nova Alta: primeiro registo de compra + candle seguinte supera máxima anterior, fecha acima e cria novo pavio superior.',
      'Nova Baixa: primeiro registo de venda + candle seguinte supera mínima anterior, fecha abaixo e cria novo pavio inferior.',
    ],
    requiredConditions: [
      'Fechamento além do primeiro registo.',
      'Avaliação de conexão com domínio correspondente e ausência de travamento.',
    ],
    invalidationConditions: [
      'Operar Nova Alta ou Nova Baixa isoladamente sem outras confluências.',
    ],
    bullishInterpretation: 'Nova alta forte fora de domínio vendedor e conectada a domínio comprador.',
    bearishInterpretation: 'Nova baixa forte fora de domínio comprador e conectada a domínio vendedor.',
    indecisionCases: 'Nova alta dentro de domínio vendedor (fraca) ou travada numa defesa.',
    relatedConcepts: ['nova-alta-baixa-perante-lote', 'defesas', 'pressao-nova-alta-baixa'],
  },
  {
    id: 'nova-alta-baixa-perante-lote',
    name: 'Nova Alta e Nova Baixa Perante o Lote',
    definition:
      'Rompimento com o corpo além do extremo que iniciou o lote contrário, exigindo pavio oposto no candle rompeador.',
    identificationRules: [
      'Nova Alta perante o lote: corpo rompe e fecha acima da máxima da reversão que iniciou o lote vendedor, deixando pavio inferior.',
      'Nova Baixa perante o lote: corpo rompe e fecha abaixo da mínima da reversão que iniciou o lote comprador, deixando pavio superior.',
    ],
    requiredConditions: [
      'Rompimento obrigatório com o corpo (não apenas pavio).',
      'Presença do pavio oposto (inferior na alta, superior na baixa).',
    ],
    invalidationConditions: [
      'Confundir com Vela de Comando (que não tem pavio contrário), Final de Taxa Única ou Comando Expirado (>3 rompimentos).',
    ],
    bullishInterpretation: 'Rompimento limpo da defesa vendedora com espaço até próxima defesa.',
    bearishInterpretation: 'Rompimento limpo da defesa compradora com espaço até próxima defesa.',
    indecisionCases: 'Candle fecha travado exatamente na linha do extremo do lote.',
    relatedConcepts: ['defesas', 'velas-forca', 'lotes-divisoes'],
  },
  {
    id: 'defesas',
    name: 'Defesas Compradora e Vendedora',
    definition:
      'Posicionamentos criados em reversões (abertura do primeiro candle do lote e mínima/máxima relevante), válidos até 3 rompimentos.',
    identificationRules: [
      'Defesa compradora: reversão de venda para compra (abertura do 1º candle comprador + mínima relevante).',
      'Defesa vendedora: reversão de compra para venda (abertura do 1º candle vendedor + máxima relevante).',
      'Priorizar marcações recentes e próximas em altura e lateralidade; invalidar após 3º rompimento.',
    ],
    requiredConditions: [
      'Origem numa reversão confirmada entre lotes.',
      'Máximo de 3 rompimentos desde a criação.',
    ],
    invalidationConditions: [
      'Defesa com 3 ou mais rompimentos ou muito distante no histórico.',
    ],
    bullishInterpretation: 'Conexão em defesa compradora ou rompimento de defesa vendedora para continuidade.',
    bearishInterpretation: 'Conexão em defesa vendedora ou rompimento de defesa compradora para continuidade.',
    indecisionCases: 'Travamento com corpo ou pavio na defesa indica indecisão ou possível reversão.',
    relatedConcepts: ['lotes-divisoes', 'desinstalacao', 'transferencia'],
  },
  {
    id: 'lotes-divisoes',
    name: 'Lotes, Microlotes e Divisões',
    definition:
      'Períodos de trabalho comprador ou vendedor iniciados em reversões e divididos/fechados por Comando, Final de Taxa ou nova Reversão.',
    identificationRules: [
      'Identificar Lote Comprador, Lote Vendedor, Lote Solitário (1 candle), Lote Único, Microlote (2 candles).',
      'Separar estritamente domínios compradores e vendedores.',
    ],
    requiredConditions: [
      'Leitura de abertura, fechamento, máxima e mínima de cada lote.',
      'Verificação de conexão, travamento e rompimento com corpo.',
    ],
    invalidationConditions: [
      'Misturar domínios compradores e vendedores ou considerar rompimento apenas por pavio como fechamento de lote.',
    ],
    bullishInterpretation: 'Conexão com lote comprador e corpo rompendo domínio vendedor anterior.',
    bearishInterpretation: 'Conexão com lote vendedor e corpo rompendo domínio comprador anterior.',
    indecisionCases: 'Preço preso dentro do domínio do lote anterior sem rompimento nem rejeição clara.',
    relatedConcepts: ['novas-posicoes', 'defesas', 'velas-forca'],
  },
  {
    id: 'novas-posicoes',
    name: 'Novas Posições',
    definition:
      'Abertura de uma nova intenção de preço após reversão, divisão de lote ou rompimento efetivo com fechamento fora do lote.',
    identificationRules: [
      'Após reversão: abertura do 1º candle da reversão.',
      'Após divisão de lote: abertura do Comando ou do 1º candle após Final de Taxa.',
      'Após rompimento: fechamento fora do lote + candle seguinte como nova posição.',
    ],
    requiredConditions: [
      'Fechamento efetivo fora do lote no caso de rompimento (pavio isolado não fecha lote).',
    ],
    invalidationConditions: [
      'Assumir nova posição quando apenas o pavio ultrapassou o lote.',
    ],
    bullishInterpretation: 'Nova posição compradora após rompimento ou divisão mantendo defesa abaixo.',
    bearishInterpretation: 'Nova posição vendedora após rompimento ou divisão mantendo defesa acima.',
    indecisionCases: 'Nova posição imediatamente travada em defesa oposta.',
    relatedConcepts: ['lotes-divisoes', 'vela-comando', 'vela-final-taxa'],
  },
  {
    id: 'dupla-posicao',
    name: 'Dupla Posição',
    definition:
      'Dois candles consecutivos da mesma cor em que o fechamento do segundo permanece dentro do pavio do primeiro.',
    identificationRules: [
      'Ambos os candles fechados têm a mesma direção (alta/alta para compra; baixa/baixa para venda).',
      'Fechamento do 2º candle contido dentro do pavio superior ou inferior do 1º candle.',
      'Leitura prioritária dos pavios da 2ª vela: superação de pavio anterior, rompimento de defesa, travamento de corpo/pavio e liquidez.',
    ],
    requiredConditions: [
      'Análise conjunta dos pavios da 2ª vela, rompimento ou defesa de lotes, conexão com primeiro registo e liquidez pendente.',
      'Identificar se o cenário é de continuidade na próxima vela, reversão ou indecisão.',
    ],
    invalidationConditions: [
      'Nunca executar operação apenas porque apareceu uma dupla posição (sem confluências ou sem defesa identificável = AGUARDAR).',
    ],
    bullishInterpretation:
      'Dupla posição de compra com interesse comprador no pavio, defesa/lote alinhado e confluências -> CALL na próxima vela (ou DP de venda com reversão compradora).',
    bearishInterpretation:
      'Dupla posição de venda com interesse vendedor no pavio, defesa/lote alinhado e confluências -> PUT na próxima vela (ou DP de compra com reversão vendedora).',
    indecisionCases: 'Pavios sem direção predominante, travamento contrário, ausência de defesa ou informações contraditórias.',
    relatedConcepts: ['tripla-posicao', 'primeiro-registo', 'velas-forca', 'liquidez-pavios'],
  },
  {
    id: 'tripla-posicao',
    name: 'Tripla Posição',
    definition:
      'Três candles da mesma cor em que o 2º e o 3º fecham dentro do pavio do 1º candle, revelando hesitação e perda de força.',
    identificationRules: [
      'Três candles seguidos da mesma direção.',
      'Fechamentos do 2º e 3º contidos dentro do pavio do 1º candle.',
    ],
    requiredConditions: [
      'Avaliar pavios da 3ª vela, rompimento de defesas e liquidez pendente oposta/favorável.',
    ],
    invalidationConditions: [
      'Nunca utilizar tripla posição isoladamente como gatilho.',
    ],
    bullishInterpretation: '3º candle mantém interesse de alta sem travamento e rompe defesa vendedora.',
    bearishInterpretation: '3º candle mantém interesse de baixa sem travamento e rompe defesa compradora.',
    indecisionCases: 'Acúmulo com pavios simétricos e falta de continuação.',
    relatedConcepts: ['dupla-posicao', 'velas-forca', 'desinstalacao'],
  },
  {
    id: 'pressao-alta-baixa',
    name: 'Pressão de Alta e Pressão de Baixa',
    definition:
      'Especulação direcional revelada quando o pavio contrário supera a máxima/mínima da vela anterior (vermelha acima na alta; verde abaixo na baixa).',
    identificationRules: [
      'Pressão de Alta: pavio de máxima de uma vela vermelha supera a máxima da vela anterior.',
      'Pressão de Baixa: pavio de mínima de uma vela verde supera a mínima da vela anterior.',
    ],
    requiredConditions: [
      'Verificar se rompeu domínio/defesa ou se apenas tocou/travou (não confundir toque com rompimento).',
      'Verificar ausência de pressão contrária simultânea.',
    ],
    invalidationConditions: [
      'Pressão de alta e baixa na mesma vela ou travamento direto no posicionamento anterior.',
    ],
    bullishInterpretation: 'Pressão de alta crescente rompendo posicionamento vendedor sem contradição.',
    bearishInterpretation: 'Pressão de baixa crescente rompendo posicionamento comprador sem contradição.',
    indecisionCases: 'Informações contraditórias simultâneas ou travamento no nível da vela anterior.',
    relatedConcepts: ['pressao-nova-alta-baixa', 'leitura-candles', 'motor-confluencias'],
  },
  {
    id: 'pressao-nova-alta-baixa',
    name: 'Pressão de Nova Alta e Nova Baixa',
    definition:
      'Pressão em cenário de reversão: vela verde rompe com pavio superior a abertura/máxima da vermelha anterior (ou vela vermelha na mínima/abertura da verde).',
    identificationRules: [
      'Pressão de Nova Alta: vela verde em reversão com máxima acima da abertura/máxima da vermelha anterior.',
      'Pressão de Nova Baixa: vela vermelha em reversão com mínima abaixo da abertura/mínima da verde anterior.',
    ],
    requiredConditions: [
      'Cenário de reversão válido.',
      'Ausência de travamento e ausência de pressão contrária simultânea.',
    ],
    invalidationConditions: [
      'Presença simultânea de pressão oposta gera indecisão.',
      'Nunca usar isoladamente como gatilho.',
    ],
    bullishInterpretation: 'Interesse comprador na reversão rompendo defesa compradora/vendedora sem pressão de baixa.',
    bearishInterpretation: 'Interesse vendedor na reversão rompendo defesa sem pressão de alta.',
    indecisionCases: 'Pressão de nova alta com pressão de baixa simultânea (ou vice-versa).',
    relatedConcepts: ['pressao-alta-baixa', 'nova-alta-baixa', 'transferencia'],
  },
  {
    id: 'velas-forca',
    name: 'Velas de Força (Rompimento com Corpo)',
    definition:
      'Candle cujo fechamento do corpo rompe completamente posicionamento, lote, dupla posição ou reversão relevante — independente do tamanho.',
    identificationRules: [
      'Exige fechamento do corpo além do posicionamento relevante.',
      'Se apenas o pavio ultrapassar e o corpo fechar dentro do lote, NÃO é vela de força.',
    ],
    requiredConditions: [
      'Rompimento efetivo de lote, dupla posição ou engolfo de reversão pelo fechamento.',
      'Verificação de continuidade na vela seguinte.',
    ],
    invalidationConditions: [
      'Falha de continuidade ou travamento em vela de força contrária.',
    ],
    bullishInterpretation: 'Vela de força compradora com continuidade e espaço livre.',
    bearishInterpretation: 'Vela de força vendedora com continuidade e espaço livre.',
    indecisionCases: 'Vela de força que falha na continuidade ou encontra vela de força oposta.',
    relatedConcepts: ['lotes-divisoes', 'dupla-posicao', 'nova-alta-baixa-perante-lote'],
  },
  {
    id: 'desinstalacao',
    name: 'Desinstalação (Travamento e Simetria)',
    definition:
      'Travamento com simetria de pavios/corpos numa defesa que sinaliza abandono da força anterior e instalação da força oposta (pág. 13).',
    identificationRules: [
      'Preço tenta romper defesa anterior [1] e o candle [2] trava com simetria nessa marcação.',
      'No topo -> desinstalação da compra; no fundo -> desinstalação da venda.',
    ],
    requiredConditions: [
      'Presença de defesa ou lote rompido testado.',
      'Simetria clara de pavio ou corpo travado + conexão com lote oposto.',
    ],
    invalidationConditions: [
      'Nunca considerar desinstalação isoladamente como sinal de entrada.',
    ],
    bullishInterpretation: 'Desinstalação no fundo com conexão a lote comprador e confirmação compradora.',
    bearishInterpretation: 'Desinstalação no topo com conexão a lote vendedor e confirmação vendedora.',
    indecisionCases: 'Simetria sem confirmação de pressão ou lote oposto.',
    relatedConcepts: ['transferencia', 'defesas', 'ciclo-mercado'],
  },
  {
    id: 'transferencia',
    name: 'Transferência Entre Posicionamentos',
    definition:
      'Após rompimento de defesa [2], o preço retorna em pullback [3] e trava sem romper, transferindo o domínio da ponta anterior para o nível atual (págs. 10 e 12).',
    identificationRules: [
      'Defesa na ponta do pavio [1] foi rompida pelo movimento [2].',
      'Retorno (pullback) [3] toca/trava na marcação com simetria sem rompê-la.',
    ],
    requiredConditions: [
      'Rompimento prévio + pullback à mesma defesa.',
      'Confluências como pressão, conexão com lote, engolfo e ausência de travamento contrário.',
    ],
    invalidationConditions: [
      'Nunca operar transferência como gatilho isolado.',
    ],
    bullishInterpretation: 'Compradores da ponta [1] transferem domínio para a região [3] após recusa vendedora no pullback.',
    bearishInterpretation: 'Vendedores da ponta [1] transferem domínio para a região [3] após recusa compradora no pullback.',
    indecisionCases: 'Pullback rompe a defesa com corpo em vez de travar nela.',
    relatedConcepts: ['desinstalacao', 'defesas', 'pressao-alta-baixa'],
  },
  {
    id: 'liquidez-pavios',
    name: 'Liquidez dos Pavios (Conceito do Ebook)',
    definition:
      'Pavios pendentes deixados no gráfico recente que o preço procura trabalhar e fechar (superiores em verdes para compra; inferiores em vermelhas para venda).',
    identificationRules: [
      'Marcar 1º e 2º pavios pendentes mais próximos em altura e lateralidade.',
      'Verificar fechamento efetivo do pavio e se surge nova posição ou mudança após trabalhá-lo.',
    ],
    requiredConditions: [
      'Pavios recentes ainda não fechados pelo corpo de candles posteriores.',
    ],
    invalidationConditions: [
      'Não confundir liquidez dos pavios do ebook com BSL/SSL de outros métodos.',
    ],
    bullishInterpretation: 'Pavios superiores de compra pendentes acima oferecem alvo para continuidade compradora.',
    bearishInterpretation: 'Pavios inferiores de venda pendentes abaixo oferecem alvo para continuidade vendedora.',
    indecisionCases: 'Alvo de pavio já atingido/fechado gerando exaustão ou nova defesa contrária.',
    relatedConcepts: ['leitura-candles', 'dupla-posicao', 'motor-confluencias'],
  },
  {
    id: 'primeiro-registo',
    name: 'Primeiro Registo (Reversão, Abertura e Defesa de Posição)',
    definition:
      'Primeiro registo formado na reversão de movimento que inicia uma nova posição compradora ou vendedora, com marcação da abertura e região do pavio.',
    identificationRules: [
      'Cenário A (Reversão com pavio): vela de reversão fecha deixando pavio relevante que marca a região de defesa inicial.',
      'Cenário B (Reversão sem pavio): vela de reversão fecha sem pavio e o Primeiro Registo completa-se durante a construção do lote nas velas seguintes.',
      'Acompanhar afastamento, regresso à região, defesa da posição original, perda de força oposta e recuperação.',
    ],
    requiredConditions: [
      'Velas fechadas com reversão válida entre domínios opostos e região de pavio confirmada.',
      'No regresso à região, exigir confirmação de defesa, pressão favorável e recuperação (nunca entrar por toque simples).',
    ],
    invalidationConditions: [
      'Formação incompleta (reversão sem pavio e sem construção de lote com pavio) -> Primeiro Registo não confirmado.',
      'Rompimento com fechamento de corpo além da região do registo ou contradição com Final de Taxa / pressões opostas.',
    ],
    bullishInterpretation:
      'Primeiro Registo de compra com afastamento, regresso à região, perda de força vendedora, defesa compradora, pressão de alta e recuperação -> CALL.',
    bearishInterpretation:
      'Primeiro Registo de venda com afastamento, regresso à região, perda de força compradora, defesa vendedora, pressão de baixa e recuperação -> PUT.',
    indecisionCases:
      'Toque simples na região sem defesa nem recuperação, registo ainda em formação ou sinais contraditórios.',
    relatedConcepts: ['defesas', 'lotes-divisoes', 'novas-posicoes', 'nova-alta-baixa'],
  },
];
