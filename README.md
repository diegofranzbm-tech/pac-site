# PAC · Planejamento de cursos

Site estático para acompanhamento dos calendários dos cursos e consulta da escala mensal de serviço do CEBM.

## Arquivos

- `index.html` e `Calendarios de Ensino.html`: entradas do site, com seletor de mês na seção de escala.
- `escala-data.js`: dados das escalas de novembro e dezembro de 2026. Para publicar um novo mês, adicione uma entrada com a chave `AAAA-MM`, a versão, o link da planilha e os turnos em ordem de data. O seletor abre no mês atual quando ele está disponível ou na escala publicada mais recente.
- `cursos-funcional-data.js`: dados compartilhados pelas duas entradas do site.
- `matrix-rain.png`: imagem de fundo Matrix, de Jamie Zawinski, via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:The.Matrix.glmatrix.2.png), usada com atribuição.

Mantenha os arquivos do site na mesma pasta ao abrir localmente ou publicar. A página pode ser servida por qualquer hospedagem estática.

## Cursos FUNCIONAL · atualização de 07/12/2026

Os calendários foram atualizados a partir das planilhas do CFO 2025, CFO 2026, CFS 2026, CHOE, CFP 2026 (Calendário 2.0), Oficial Temporário e SGT Temporário. Os dois CFOs têm os quatro semestres. O CFP usa a aba consolidada “CFP (4 turmas) - atualizado” e o CFS usa a aba dos dois pelotões. As abas VISOR fornecem os nomes das disciplinas e as cargas horárias.

Nos dois primeiros semestres do CFO 2026, o ano `20027` foi interpretado como `2027` nas datas cujo dia da semana confere com a coluna. A correção é aplicada na importação para o site. O arquivo `cursos-atualizacao-resumo.json` registra a cobertura e a quantidade de cabeçalhos ajustados.

A interface usa os dados publicados por padrão. CSVs previamente importados continuam no navegador e podem ser selecionados com “Usar CSV importado neste navegador”. Novas importações ativam essa opção automaticamente. As métricas por data continuam sendo estimativas de programação, sem confirmação de presença ou realização da aula.
