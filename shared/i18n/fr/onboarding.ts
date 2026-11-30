import type en from "../en/onboarding";
import type { Translation } from "#locale-types";

export default {
  welcomeTitle: "Bienvenue sur Sonosphere, {name}",
  welcomeBody:
    "Chaque morceau que vous écoutez s'inscrit dans un univers qui vous est propre. C'est parti, on va tout mettre en place.",
  getStarted: "Commencer",
  playedBefore: "Avez-vous déjà utilisé Scrobble ?",
  historyTitle: "Oui, j'ai des antécédents",
  historyBody: "Emportez avec vous toutes ces années d'écoute.",
  newTitle: "Non, je débute dans ce domaine",
  newBody: "Repartez à zéro. Nous allons vous expliquer comment ça marche.",
  importTitle: "Apportez tout votre parcours",
  importBody:
    "Chaque scrobble, chaque morceau que vous appréciez et chaque classement vous suit partout, ce qui garantit des recommandations pertinentes dès le premier jour.",
  later: "Plus tard",
  scrobbleTitle: "Chaque action laisse une trace",
  scrobbleBody:
    "Cette trace est un « scrobble ». Elles sont prises en compte dans vos classements, vos statistiques et les recommandations qui vous sont proposées.",
  next: "Suivant",
  connectTitle: "Connectez-vous là où vous écoutez",
  spotifyBody: "Un clic. L'enregistrement s'effectue en arrière-plan.",
  anyScrobblerTitle: "N'importe quel scrobbler",
  anyScrobblerBody:
    "Apple Music, YouTube Music, vos fichiers locaux et toutes les applications que vous utilisez déjà.",
  finish: "Terminer",
  doneTitle: "Tu es en orbite",
  doneImporting:
    "Votre historique continue de s'importer en arrière-plan et s'affiche sur votre profil au fur et à mesure.",
  doneFresh: "Écoute un morceau. Ton profil se remplit dès la première chanson.",
  goProfile: "Aller sur mon profil",
  exploreCharts: "Explorer les graphiques",
  progress: "État d'avancement de la configuration",
  skip: "Ignorer la configuration",
  nowPlaying: "En cours de lecture",
  scrobbleLabel: { one: "scrobbler", other: "scrobbles" },
  downloadingLastfm: "Téléchargement depuis Last.fm",
  uploading: "Téléchargement",
  importStopped: "Importation interrompue",
  importFinished: "Importation terminée",
  importQueued: "En attente d'importation",
  importing: "Importation",
  ofTotal: "de {total}",
  keepOpen: "Laissez cet onglet ouvert jusqu'à la fin du téléchargement.",
  fromLastfm: "Source : Last.fm",
  lastfmUsername: "Nom d'utilisateur Last.fm",
  importAction: "Importer",
  orFromFile: "Ou à partir d'un fichier",
  chooseFile: "Sélectionner un fichier",
} satisfies Translation<typeof en>;
