import type en from "../en/playlists";
import type { Translation } from "#locale-types";

export default {
  repeatTitle: "Uz atkārtošanu",
  repeatBlurb: "Tavas visvairāk klausītās dziesmas pēdējās 7 dienās",
  monthTitle: "Mēneša topā",
  monthBlurb: "Tavas visvairāk klausītās dziesmas pēdējās 30 dienās",
  favouritesTitle: "Visu laiku mīļākās",
  favouritesBlurb: "Tavas 50 visvairāk klausītās dziesmas",
  forgottenTitle: "Aizmirstās mīļākās",
  forgottenBlurb: "Dziesmas, kuras daudz klausījies, bet ne pēdējos 3 mēnešos",
  freshTitle: "Svaigi atradumi",
  freshBlurb: "Dziesmas, kuras pirmoreiz klausījies pēdējās 30 dienās",
  yearAgoTitle: "Pirms gada",
  yearAgoBlurb: "Ko tu visvairāk klausījies šajā laikā pērn",
  lovedTitle: "Mīļākās dziesmas",
  lovedBlurb: "Tavas 50 pēdējās mīļākajām pievienotās dziesmas",
  csvImport: "Importēt CSV",
  csvExport: "Eksportēt CSV",
  csvFile: "Atskaņošanas saraksta CSV fails",
  csvTooLarge: "Izvēlieties CSV failu, kura izmērs nepārsniedz 1 MB.",
  csvFormat:
    "Izmantojiet CSV failu, kurā ir kolonnas „izpildītājs” un „dziesma”. Importēt var tikai tās dziesmas, kas jau atrodas katalogā.",
  csvPreview: "Spēļu priekšskatījums",
  csvPreviewSummary: "{matched} atbilst · {unmatched} neatbilst",
  csvMatched: "Saskaņotie ieraksti",
  csvUnmatched: "Nesaskaņotās rindas (izlaistas)",
  csvRow: "Rinda {row}: {artist} / {track}",
  csvMissingValue: "Trūkst",
  copiedFrom: "Kopēts no {playlist} — {owner}",
  saveCopy: "Saglabāt kopiju",
} satisfies Translation<typeof en>;
