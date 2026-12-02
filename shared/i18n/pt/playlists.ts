import type en from "../en/playlists";
import type { Translation } from "#locale-types";

export default {
  repeatTitle: "No repeat",
  repeatBlurb: "Suas faixas mais tocadas dos últimos 7 dias",
  monthTitle: "Top do mês",
  monthBlurb: "Suas faixas mais tocadas dos últimos 30 dias",
  favouritesTitle: "Favoritas de todos os tempos",
  favouritesBlurb: "Suas 50 faixas mais tocadas de todos os tempos",
  forgottenTitle: "Favoritas esquecidas",
  forgottenBlurb: "Faixas que você ouviu muito, mas não nos últimos 3 meses",
  freshTitle: "Novas descobertas",
  freshBlurb: "Faixas que você ouviu pela primeira vez nos últimos 30 dias",
  yearAgoTitle: "Há um ano",
  yearAgoBlurb: "O que você mais ouviu nesta época no ano passado",
  lovedTitle: "Faixas amadas",
  lovedBlurb: "Suas 50 faixas amadas mais recentes",
  csvImport: "Importar CSV",
  csvExport: "Exportar CSV",
  csvFile: "Arquivo CSV da lista de reprodução",
  csvTooLarge: "Escolha um arquivo CSV com tamanho não superior a 1 MB.",
  csvFormat:
    "Utilize um CSV com colunas de artistas e faixas. Somente faixas já existentes no catálogo podem ser importadas.",
  csvPreview: "Visualizar partidas",
  csvPreviewSummary: "{matched} correspondido · {unmatched} não correspondido",
  csvMatched: "Faixas correspondentes",
  csvUnmatched: "Linhas sem correspondência (ignoradas)",
  csvRow: "Linha {row}: {artist} / {track}",
  csvMissingValue: "Faltando",
  saveCopy: "Salvar uma cópia",
  copiedFrom: "Copiado de {playlist} por {owner}",
} satisfies Translation<typeof en>;
