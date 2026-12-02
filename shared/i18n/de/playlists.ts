import type en from "../en/playlists";
import type { Translation } from "#locale-types";

export default {
  repeatTitle: "In Dauerschleife",
  repeatBlurb: "Deine meistgehörten Titel der letzten 7 Tage",
  monthTitle: "Top des Monats",
  monthBlurb: "Deine meistgehörten Titel der letzten 30 Tage",
  favouritesTitle: "Ewige Favoriten",
  favouritesBlurb: "Deine 50 meistgehörten Titel aller Zeiten",
  forgottenTitle: "Vergessene Favoriten",
  forgottenBlurb: "Titel, die du oft gehört hast, aber nicht in den letzten 3 Monaten",
  freshTitle: "Neuentdeckungen",
  freshBlurb: "Titel, die du in den letzten 30 Tagen zum ersten Mal gehört hast",
  yearAgoTitle: "Vor einem Jahr",
  yearAgoBlurb: "Was du letztes Jahr um diese Zeit am meisten gehört hast",
  lovedTitle: "Lieblingstitel",
  lovedBlurb: "Deine 50 zuletzt geliebten Titel",
  csvImport: "CSV importieren",
  csvExport: "Als CSV exportieren",
  csvFile: "CSV-Datei mit der Wiedergabeliste",
  csvTooLarge: "Wählen Sie eine CSV-Datei aus, die nicht größer als 1 MB ist.",
  csvFormat:
    "Verwenden Sie eine CSV-Datei mit Spalten für Interpreten und Titel. Es können nur Titel importiert werden, die bereits im Katalog enthalten sind.",
  csvPreview: "Vorschau auf die Spiele",
  csvPreviewSummary: "{matched} übereinstimmend · {unmatched} nicht übereinstimmend",
  csvMatched: "Übereinstimmende Titel",
  csvUnmatched: "Nicht übereinstimmende Zeilen (übersprungen)",
  csvRow: "Zeile {row}: {artist} / {track}",
  csvMissingValue: "Fehlt",
  saveCopy: "Kopie speichern",
  copiedFrom: "Kopiert von {playlist} durch {owner}",
} satisfies Translation<typeof en>;
