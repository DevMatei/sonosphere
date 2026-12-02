import type en from "../en/playlists";
import type { Translation } from "#locale-types";

export default {
  repeatTitle: "En boucle",
  repeatBlurb: "Tes titres les plus écoutés des 7 derniers jours",
  monthTitle: "Top du mois",
  monthBlurb: "Tes titres les plus écoutés des 30 derniers jours",
  favouritesTitle: "Favoris de toujours",
  favouritesBlurb: "Tes 50 titres les plus écoutés depuis toujours",
  forgottenTitle: "Favoris oubliés",
  forgottenBlurb: "Des titres que tu as beaucoup écoutés, mais pas ces 3 derniers mois",
  freshTitle: "Nouvelles trouvailles",
  freshBlurb: "Les titres que tu as découverts ces 30 derniers jours",
  yearAgoTitle: "Il y a un an",
  yearAgoBlurb: "Ce que tu écoutais le plus à la même époque l'an dernier",
  lovedTitle: "Titres aimés",
  lovedBlurb: "Tes 50 derniers titres aimés",
  csvImport: "Importer un fichier CSV",
  csvExport: "Exporter au format CSV",
  csvFile: "Fichier CSV de liste de lecture",
  csvTooLarge: "Choisissez un fichier CSV dont la taille ne dépasse pas 1 Mo.",
  csvFormat:
    "Utilisez un fichier CSV comportant des colonnes « Artiste » et « Titre ». Seuls les titres déjà présents dans le catalogue peuvent être importés.",
  csvPreview: "Aperçu des matchs",
  csvPreviewSummary: "{matched} correspond · {unmatched} ne correspond pas",
  csvMatched: "Titres correspondants",
  csvUnmatched: "Lignes non correspondantes (ignorées)",
  csvRow: "Ligne {row} : {artist} / {track}",
  csvMissingValue: "Disparu(e)",
  saveCopy: "Enregistrer une copie",
  copiedFrom: "Copié depuis {playlist} par {owner}",
} satisfies Translation<typeof en>;
