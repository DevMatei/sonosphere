import type en from "../en/dev";
import type { Translation } from "#locale-types";

export default {
  applications: "Applikationer",
  account: "Konto",
  apiDocumentation: "API-dokumentation",
  developers: "Utvecklare",
  onThisPage: "På den här sidan",

  apiHeading: "Sonosphere API",
  apiIntro:
    "API:et följer Last.fm 2.0-protokollet, så det mesta scrobblerkod fungerar genom att byta rot-URL. Vill du bara scrobbla från en spelare? Se {help}.",
  apiHelpLink: "hjälpen för scrobbling",
  scalarIntro: "Bläddra bland ändpunkter, se kodexempel och skicka testanrop via {reference}.",
  scalarReference: "API-referensen i Scalar",
  basics: "Grunder",
  rootUrl: "Rot-URL:",
  basicsSend:
    "Skicka {method}, {apiKey} och parametrar som query string (läsningar) eller formulärkodad POST (skrivningar).",
  basicsFormat: "Lägg till {format} för JSON. XML är standard.",
  basicsKey: "Skaffa en nyckel och en delad hemlighet under {applications}.",
  authentication: "Autentisering",
  authWeb:
    "{label} skicka användaren till {url}. Hen kommer tillbaka med {token}; byt ut den med {getSession} inom en timme. Utan {cb} används din sparade callback, och en angiven {cb} måste ligga på samma webbplats.",
  authWebLabel: "Webb:",
  authDesktop: "{label} anropa {getToken}, skicka användaren till {url} och anropa sedan {getSession}.",
  authDesktopLabel: "Dator:",
  authScripts: "{label} POST:a {getMobileSession} med {username} och {password}.",
  authScriptsLabel: "Skript:",
  sessionKeys: "Sessionsnycklar går inte ut. Alla tre anropen signeras.",
  signing: "Signering",
  signingBody:
    "Sortera alla parametrar utom {format} och {callback} efter namn, slå ihop dem som {pair}, lägg till din hemlighet och skicka MD5-hexsumman som {apiSig}.",
  examples: "Exempel",
  batch: "Batchscrobblingar använder indexerade parametrar ({artist}, {track}, …), upp till 50 per anrop.",
  errors: "Fel",
  errorsBody:
    "Fel returnerar {shape}: 3 ogiltig metod, 4 autentisering misslyckades, 6 ogiltiga parametrar, 9 ogiltig session, 10 ogiltig API-nyckel, 13 ogiltig signatur, 14 obehörig token.",
  lbHeading: "ListenBrainz API",
  lbIntro:
    "ListenBrainz-API:et finns på {root} med samma sökvägar, förfrågningar och svar, så ListenBrainz-klienter och bibliotek fungerar genom att byta rot-URL till {origin}.",
  lbTokens:
    "{label} användare skapar en under {applications}. Skicka den som {header}. Läsningar behöver ingen, utom för att se ditt eget privata lyssnande.",
  lbTokensLabel: "Tokens:",
  lbErrors: "{label} {shape} med matchande HTTP-status. Statistik utan något att visa returnerar 204.",
  lbErrorsLabel: "Fel:",
  lbRateLimit: "{label} 100 förfrågningar per 10 sekunder per adress, redovisat i {header}-headrarna.",
  lbRateLimitLabel: "Hastighetsgräns:",
  lbRecordingIds:
    "{label} {msid}-värden är Sonospheres egna och betyder bara något här. En {mbid} blir känd när en klient har skickat den med en lyssning.",
  lbRecordingIdsLabel: "Inspelnings-ID:n:",
  lbStats: "{label} är live och använder UTC. Alla intervall stöds, från {from} till {to}.",
  lbStatsLabel: "Statistik",
  lbSupported: "Endpoints som stöds:",
  lbUnavailable: "Spellistor, rekommendationer, radio, metadatauppslag och datadumpar är inte tillgängliga.",
  npHeading: "Publikt API för spelas nu",
  npIntro:
    "Visa en lyssnares aktuella låt på en webbplats. Ingen nyckel, signatur eller inloggning, och förfrågningar från andra domäner tillåts.",
  npSnapshot: "{endpoint}: en JSON-ögonblicksbild",
  npSse: "{endpoint}: Server-Sent Events",
  npWs: "{endpoint}: WebSocket",
  npNull: "{nowPlaying} är {null} när inget spelas. {album} och {imageUrl} kan vara {null}.",
  npDuration:
    "{duration} anges i sekunder (0 om okänt). {startedAt} är Unix-tiden för senaste uppdateringen, inte en uppspelningsposition.",
  npStreams:
    "Strömmar skickar aktuellt läge vid anslutning och sedan en ögonblicksbild vid varje ändring. Tidigare händelser spelas inte upp igen.",
  npUnavailable:
    "Om lyssnandet blir privat eller kontot försvinner skickar strömmar {unavailable} och stängs. Återanslut inte efter det.",
  npPing: "WebSockets skickar {ping} var 15:e sekund; inget svar behövs.",
  npErrors: "Fel: 400 felaktigt namn, 403 privat, 404 okänd användare, 429 hastighetsbegränsad (med {retryAfter}).",
  npSpotify: "Lyssnande på Spotify kontrolleras ungefär en gång i minuten, så ändringar kan ta så lång tid att synas.",
  otherApis: "Andra API:er",
  otherApisLb: "ListenBrainz-kompatibelt API",
  otherApisNp: "Ögonblicksbilder av spelas nu, SSE och WebSockets",
  methods: "Metoder",
  groupLabel: "{group}:",
  groupAuth: "Autentisering",
  groupTrack: "Låt",
  groupArtist: "Artist",
  groupAlbum: "Album",
  groupUser: "Användare",
  groupTag: "Tagg",
  groupChart: "Topplista",
  groupListens: "Lyssningar",
  groupFeedback: "Omdömen",
  groupSocial: "Socialt",
  groupUserStats: "Användarstatistik (GET stats/user/{user}/…)",
  groupSiteStats: "Webbplatsstatistik (GET stats/sitewide/…)",
  groupListeners: "Lyssnare",

  helpHeading: "Hjälp med scrobbling",
  helpIntro: "Sonosphere registrerar musiken du spelar. Välj det alternativ som passar hur du lyssnar.",
  helpSpotifyOpen: "Öppna {applications}.",
  helpSpotifyFollow: "Följ stegen för Spotify där för att koppla ditt konto.",
  helpSpotifyPlay: "Spela musik. Nya låtar dyker upp inom ungefär en minut, och inget behöver vara öppet på din enhet.",
  helpPanoServer: "I Pano, välj alternativet ”Last.fm-like instance”.",
  helpPanoFields: "Fyll i de tre fälten:",
  helpPanoApiUrl: "API-URL:",
  helpPanoUsername: "{label} ditt användarnamn på Sonosphere",
  helpPanoUsernameLabel: "Användarnamn:",
  helpPanoPassword: "{label} ditt lösenord på Sonosphere",
  helpPanoPasswordLabel: "Lösenord:",
  helpPanoLogIn: "Logga in. Pano dyker upp under {applications}, där du kan koppla bort den när som helst.",
  helpPanoNote:
    "Registrerade du dig via en annan tjänst? Välj först ett lösenord under {account}. Du behöver inget API-konto: Pano använder sin inbyggda nyckel och hemlighet {secret}.",
  helpListenBrainz: "ListenBrainz-appar",
  helpLbIntro:
    "Spelare och scrobblers som stöder ListenBrainz (multi-scrobbler, Navidrome, Jellyfin-plugins, Pano med flera) kan skicka spelningar hit i stället.",
  helpLbOpen: "Öppna {applications} och välj {button}. Kopiera token: den visas bara en gång.",
  helpLbCreateToken: "Skapa ListenBrainz-token",
  helpLbServer:
    "I appen, ställ in ListenBrainz-servern eller API-URL:en till {origin} och klistra in token. Om appen vill ha hela API-adressen, använd {full}.",
  helpLbPlay: "Spela musik. Token dyker upp under {applications}, där du kan koppla bort den när som helst.",
  helpNavidromeConfig:
    "Sätt {option} (eller miljövariabeln {env}) till {url} i Navidromes konfiguration och starta om Navidrome.",
  helpNavidromeLink:
    "Öppna dina personliga inställningar i Navidrome, slå på scrobbling till ListenBrainz och klistra in token.",
  helpNavidromeNote:
    "Bas-URL:en gäller hela Navidrome-servern: alla där som slår på ListenBrainz-scrobbling skickar sina lyssningar hit, var och en med sin egen token.",
  helpJellyfinRepo: "Öppna Plugins i Jellyfins kontrollpanel, sedan fliken Repositories, och lägg till {repo}.",
  helpJellyfinInstall: "Installera ListenBrainz-pluginet från katalogen och starta om Jellyfin.",
  helpJellyfinUrl: "Sätt {setting} till {url} på fliken General i pluginets inställningar och spara.",
  helpJellyfinUser:
    "Välj din användare på fliken User Config, klistra in token i {field}, kryssa i {enable} och spara.",
  helpPlexIntro:
    "Plex kan inte skicka lyssningar till en annan server på egen hand, så kör {app} bredvid för att skicka dem vidare.",
  helpPlexSource: "Lägg till Plex som källa: sätt {url} till din Plex-servers adress och {token} till din Plex-token.",
  helpPlexClient:
    "Lägg till en ListenBrainz-klient: sätt {url} till {origin}, {token} till din token och {user} till ditt Sonosphere-användarnamn.",
  helpPlexPlay: "Starta om multi-scrobbler och spela något i Plex.",
  helpWebScrobblerIntro: "Web Scrobbler är ett webbläsartillägg som scrobblar från musiksajter.",
  helpWebScrobblerEdit: "Hitta ListenBrainz bland kontona i Web Scrobblers alternativ och redigera dess egenskaper.",
  helpWebScrobblerFields: "Sätt API-URL:en till {url} och användartoken till din token och spara.",
  helpOtherApps: "Andra scrobblers",
  helpOtherIntro: "Alla spelare som stöder Last.fm 2.0-protokollet och låter dig byta server kan scrobbla hit.",
  helpOtherServerUrl: "Server-URL:",
  helpOtherKey: "{label} om appen ber om dem, skapa ett API-konto under {applications}.",
  helpOtherKeyLabel: "API-nyckel och hemlighet:",
  helpOwnScrobbler: "Bygger du en egen scrobbler eller widget? Se {docs}.",
  helpManual: "Manuella scrobblingar och importer",
  helpManualAdd: "Lägg till spelningar för hand på {scrobble}.",
  helpScrobblePage: "scrobblingsidan",
  helpManualImport: "Ta med din historik via {import}.",
  helpImportLink: "Importera lyssningshistorik",

  changelogHeading: "Ändringslogg",
  changelogManage: "Hantera inlägg",
  changelogNew: "Nytt inlägg",
  changelogEdit: "Redigera",
  changelogEmpty: "Inga inlägg i ändringsloggen än.",
  lbRelay:
    "För att skicka uppgifter om nya lyssningar till både ListenBrainz och Sonosphere ska du skapa en Scrobble-relälänk under {applications}. Konfigurera spelaren med {root} som ListenBrainz-server och använd dess riktiga ListenBrainz-token. Reläet vidarebefordrar uppgifter om enstaka lyssningar och uppdateringar om vad som spelas just nu; det importerar inte lyssningshistoriken.",
  helpLbRelay:
    "Vill du ha nya lyssningar på båda platserna? Skapa en Scrobble-relälänk under {applications}. Ställ in appens ListenBrainz-server på relä-URL:en och använd ditt riktiga ListenBrainz-token. Befintlig historik måste fortfarande importeras.",
  helpNavidromeRelay:
    "För att skicka nya Navidrome-uppspelningar till både ListenBrainz och Sonosphere ska du ställa in {option} till ListenBrainz-relä-URL:en från {applications} och använda lyssnarens riktiga ListenBrainz-token.",
  methodsReference: "Sök upp parametrar och returvärden för valfri metod i API-referensen",
  contents: "Innehållsförteckning",
  referenceFailed:
    "Den interaktiva referensen kunde inte laddas. OpenAPI-dokumentet och den skriftliga dokumentationen finns fortfarande tillgängliga.",
  tryAgain: "Försök igen",
} satisfies Translation<typeof en>;
