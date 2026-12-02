import type en from "../en/playlists";
import type { Translation } from "#locale-types";

export default {
  repeatTitle: "Na okrągło",
  repeatBlurb: "Twoje najczęściej słuchane utwory z ostatnich 7 dni",
  monthTitle: "Hity miesiąca",
  monthBlurb: "Twoje najczęściej słuchane utwory z ostatnich 30 dni",
  favouritesTitle: "Hity wszech czasów",
  favouritesBlurb: "50 utworów, których słuchasz najczęściej",
  forgottenTitle: "Zapomniane perełki",
  forgottenBlurb: "Utwory często grane, ale nie w ostatnich 3 miesiącach",
  freshTitle: "Świeże odkrycia",
  freshBlurb: "Utwory po raz pierwszy zagrane w ostatnich 30 dniach",
  yearAgoTitle: "Rok temu",
  yearAgoBlurb: "Twoje najczęściej słuchane utwory mniej więcej rok temu",
  lovedTitle: "Ulubione utwory",
  lovedBlurb: "50 ostatnio dodanych ulubionych utworów",
  csvImport: "Importuj plik CSV",
  csvExport: "Eksportuj plik CSV",
  csvFile: "Plik CSV listy odtwarzania",
  csvTooLarge: "Wybierz plik CSV nie większy niż 1 MB.",
  csvFormat:
    "Użyj pliku CSV z kolumnami wykonawców i utworów. Można importować tylko utwory znajdujące się już w katalogu.",
  csvPreview: "Podgląd dopasowań",
  csvPreviewSummary: "{matched} dopasowane · {unmatched} niedopasowane",
  csvMatched: "Dopasowane ścieżki",
  csvUnmatched: "Niedopasowane wiersze (pominięte)",
  csvRow: "Rząd {row}: {artist} / {track}",
  csvMissingValue: "Brak",
  saveCopy: "Zapisz kopię",
  copiedFrom: "Skopiowano z {playlist} przez {owner}",
} satisfies Translation<typeof en>;
