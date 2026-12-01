import type en from "../en/dev";
import type { Translation } from "#locale-types";

export default {
  applications: "アプリケーション",
  account: "アカウント",
  apiDocumentation: "APIドキュメント",
  developers: "開発者",
  onThisPage: "このページの内容",

  apiHeading: "Sonosphere API",
  apiIntro:
    "APIはLast.fm 2.0プロトコルに準拠しているため、ほとんどのスクロブラーのコードはルートURLを変更するだけで動作します。プレーヤーからスクロブルしたいだけなら、{help}をご覧ください。",
  apiHelpLink: "スクロブルのヘルプ",
  scalarIntro: "{reference}では、エンドポイントやコード例を確認し、テストリクエストを送信できます。",
  scalarReference: "Scalar API リファレンス",
  basics: "基本",
  rootUrl: "ルートURL:",
  basicsSend:
    "{method}、{apiKey}、パラメータを、クエリ文字列（読み取り）またはフォームエンコードのPOST（書き込み）で送信します。",
  basicsFormat: "JSONが必要な場合は{format}を追加します。デフォルトはXMLです。",
  basicsKey: "キーと共有シークレットは{applications}で取得できます。",
  authentication: "認証",
  authWeb:
    "{label} ユーザーを{url}に送ります。ユーザーは{token}付きで戻ってくるので、1時間以内に{getSession}で交換してください。{cb}を省略すると保存済みのコールバックが使われ、{cb}を指定する場合は同じサイト上である必要があります。",
  authWebLabel: "Web:",
  authDesktop: "{label} {getToken}を呼び出し、ユーザーを{url}に送ってから{getSession}を呼び出します。",
  authDesktopLabel: "デスクトップ:",
  authScripts: "{label} {username}と{password}を付けて{getMobileSession}にPOSTします。",
  authScriptsLabel: "スクリプト:",
  sessionKeys: "セッションキーに有効期限はありません。3つの呼び出しはすべて署名付きです。",
  signing: "署名",
  signingBody:
    "{format}と{callback}を除くすべてのパラメータを名前順に並べ、{pair}の形で連結し、末尾にシークレットを付け加えて、そのMD5の16進ダイジェストを{apiSig}として送信します。",
  examples: "例",
  batch:
    "一括スクロブルではインデックス付きパラメータ（{artist}、{track}、…）を使い、1回の呼び出しで最大50件まで送れます。",
  errors: "エラー",
  errorsBody:
    "失敗時は{shape}を返します: 3 無効なメソッド、4 認証失敗、6 無効なパラメータ、9 無効なセッション、10 無効なAPIキー、13 無効な署名、14 未承認のトークン。",
  lbHeading: "ListenBrainz API",
  lbIntro:
    "ListenBrainz APIは{root}で、同じパス、リクエストボディ、レスポンスで提供されています。ListenBrainzのクライアントやライブラリは、ルートURLを{origin}に変更するだけで動作します。",
  lbTokens:
    "{label} ユーザーが{applications}で作成します。{header}として送信してください。読み取りには不要ですが、自分の非公開の再生情報を見る場合は必要です。",
  lbTokensLabel: "トークン:",
  lbErrors: "{label} 対応するHTTPステータスとともに{shape}を返します。表示するものがない統計は204を返します。",
  lbErrorsLabel: "エラー:",
  lbRateLimit: "{label} アドレスごとに10秒あたり100リクエストまで。{header}ヘッダーで通知されます。",
  lbRateLimitLabel: "レート制限:",
  lbRecordingIds:
    "{label} {msid}の値はSonosphere独自のもので、ここでのみ意味を持ちます。{mbid}は、クライアントが再生記録とともに送信した時点で認識されます。",
  lbRecordingIdsLabel: "レコーディングID:",
  lbStats: "{label}はリアルタイムで、UTCを使用します。{from}から{to}まで、すべての範囲に対応しています。",
  lbStatsLabel: "統計",
  lbSupported: "対応エンドポイント:",
  lbUnavailable: "プレイリスト、おすすめ、ラジオ、メタデータ検索、データダンプは利用できません。",
  npHeading: "公開「再生中」API",
  npIntro:
    "リスナーが今聴いている曲をWebサイトに表示できます。キー、署名、ログインは不要で、クロスオリジンリクエストも許可されています。",
  npSnapshot: "{endpoint}: JSONスナップショット1件",
  npSse: "{endpoint}: Server-Sent Events",
  npWs: "{endpoint}: WebSocket",
  npNull: "何も再生していないとき、{nowPlaying}は{null}です。{album}と{imageUrl}は{null}になることがあります。",
  npDuration:
    "{duration}は秒単位です（不明な場合は0）。{startedAt}は最新の更新時刻のUnix時間で、再生位置ではありません。",
  npStreams:
    "ストリームは接続時に現在の状態を送り、その後は変更があるたびにスナップショットを送ります。過去のイベントは再送されません。",
  npUnavailable:
    "再生情報が非公開になったりアカウントが削除されたりすると、ストリームは{unavailable}を送って切断します。その後は再接続しないでください。",
  npPing: "WebSocketは15秒ごとに{ping}を送ります。返信は不要です。",
  npErrors: "エラー: 400 不正な名前、403 非公開、404 不明なユーザー、429 レート制限（{retryAfter}付き）。",
  npSpotify: "Spotifyの再生状況は約1分ごとに確認されるため、変更の反映にそのくらいかかることがあります。",
  otherApis: "その他のAPI",
  otherApisLb: "ListenBrainz互換API",
  otherApisNp: "「再生中」のスナップショット、SSE、WebSocket",
  methods: "メソッド",
  groupLabel: "{group}:",
  groupAuth: "認証",
  groupTrack: "トラック",
  groupArtist: "アーティスト",
  groupAlbum: "アルバム",
  groupUser: "ユーザー",
  groupTag: "タグ",
  groupChart: "チャート",
  groupListens: "再生記録",
  groupFeedback: "フィードバック",
  groupSocial: "ソーシャル",
  groupUserStats: "ユーザー統計（GET stats/user/{user}/…）",
  groupSiteStats: "サイト全体の統計（GET stats/sitewide/…）",
  groupListeners: "リスナー",

  helpHeading: "スクロブルのヘルプ",
  helpIntro: "Sonosphereはあなたが再生した音楽を記録します。聴き方に合った方法を選んでください。",
  helpSpotifyOpen: "{applications}を開きます。",
  helpSpotifyFollow: "そこにあるSpotifyの手順に従ってアカウントを接続します。",
  helpSpotifyPlay: "音楽を再生します。新しい曲は1分ほどで表示され、端末で何かを開いたままにしておく必要もありません。",
  helpPanoServer: "Panoで「Last.fm-like instance」オプションを選びます。",
  helpPanoFields: "3つの項目を入力します:",
  helpPanoApiUrl: "API URL:",
  helpPanoUsername: "{label} Sonosphereのユーザー名",
  helpPanoUsernameLabel: "ユーザー名:",
  helpPanoPassword: "{label} Sonosphereのパスワード",
  helpPanoPasswordLabel: "パスワード:",
  helpPanoLogIn: "ログインします。Panoは{applications}に表示され、いつでも接続を解除できます。",
  helpPanoNote:
    "ほかのサービス経由で登録した場合は、先に{account}でパスワードを設定してください。APIアカウントは不要です。Panoは組み込みのキーとシークレット{secret}を使います。",
  helpListenBrainz: "ListenBrainzアプリ",
  helpLbIntro:
    "ListenBrainzに対応したプレーヤーやスクロブラー（multi-scrobbler、Navidrome、Jellyfinプラグイン、Panoなど）は、代わりにここへ再生を送信できます。",
  helpLbOpen: "{applications}を開き、{button}を選びます。トークンは一度しか表示されないのでコピーしてください。",
  helpLbCreateToken: "ListenBrainzトークンを作成",
  helpLbServer:
    "アプリでListenBrainzのサーバーまたはAPI URLを{origin}に設定し、トークンを貼り付けます。APIの完全なアドレスが必要な場合は{full}を使ってください。",
  helpLbPlay: "音楽を再生します。トークンは{applications}に表示され、いつでも接続を解除できます。",
  helpNavidromeConfig: "Navidrome の設定で {option}（または環境変数 {env}）を {url} にして、Navidrome を再起動します。",
  helpNavidromeLink: "Navidrome で個人設定を開き、ListenBrainz へのスクロブルをオンにしてトークンを貼り付けます。",
  helpNavidromeNote:
    "ベース URL は Navidrome サーバー全体に適用されます。ListenBrainz へのスクロブルをオンにした人は全員、それぞれのトークンで再生をここに送ります。",
  helpJellyfinRepo: "Jellyfin のダッシュボードで「プラグイン」を開き、「リポジトリ」タブで {repo} を追加します。",
  helpJellyfinInstall: "カタログから ListenBrainz プラグインをインストールし、Jellyfin を再起動します。",
  helpJellyfinUrl: "プラグイン設定の General タブで {setting} を {url} にして保存します。",
  helpJellyfinUser:
    "User Config タブで自分のユーザーを選び、{field} にトークンを貼り付け、{enable} にチェックを入れて保存します。",
  helpPlexIntro: "Plex は単体では別のサーバーに再生を送れないため、横で {app} を動かして中継します。",
  helpPlexSource:
    "Plex をソースとして追加します。{url} に Plex サーバーのアドレス、{token} に Plex トークンを設定します。",
  helpPlexClient:
    "ListenBrainz クライアントを追加します。{url} に {origin}、{token} にトークン、{user} に Sonosphere のユーザー名を設定します。",
  helpPlexPlay: "multi-scrobbler を再起動し、Plex で何か再生します。",
  helpWebScrobblerIntro: "Web Scrobbler は、音楽サイトからスクロブルするブラウザ拡張機能です。",
  helpWebScrobblerEdit:
    "Web Scrobbler のオプションで、アカウントの中から ListenBrainz を見つけてプロパティを編集します。",
  helpWebScrobblerFields: "API URL を {url}、ユーザートークンを自分のトークンにして保存します。",
  helpOtherApps: "その他のスクロブラー",
  helpOtherIntro: "Last.fm 2.0プロトコルに対応し、サーバーを変更できるプレーヤーなら、ここにスクロブルできます。",
  helpOtherServerUrl: "サーバーURL:",
  helpOtherKey: "{label} アプリで求められた場合は、{applications}でAPIアカウントを作成してください。",
  helpOtherKeyLabel: "APIキーとシークレット:",
  helpOwnScrobbler: "自分でスクロブラーやウィジェットを作るなら、{docs}をご覧ください。",
  helpManual: "手動スクロブルとインポート",
  helpManualAdd: "{scrobble}で再生を手動で追加できます。",
  helpScrobblePage: "スクロブルページ",
  helpManualImport: "{import}で履歴を取り込めます。",
  helpImportLink: "再生履歴のインポート",

  changelogHeading: "更新履歴",
  changelogManage: "投稿を管理",
  changelogNew: "新しい投稿",
  changelogEdit: "編集",
  changelogEmpty: "まだ更新履歴の投稿はありません。",
  lbRelay:
    "ListenBrainz と Sonosphere の両方に新しい再生情報を送信するには、{applications} の下に Scrobble リレーリンクを作成してください。プレーヤーの設定で、ListenBrainz サーバーとして {root} を指定し、実際の ListenBrainz トークンを使用してください。このリレーは、単発の再生情報と「現在再生中」の更新情報を転送しますが、再生履歴はインポートしません。",
  helpLbRelay:
    "両方の場所で新しい再生履歴を取得したいですか？ {applications} で、Scrobble リレーリンクを作成してください。アプリ内の ListenBrainz サーバーをそのリレー URL に設定し、ご自身の ListenBrainz トークンを使用してください。既存の履歴については、引き続きインポートを行う必要があります。",
  helpNavidromeRelay:
    "Navidromeの新しい再生データをListenBrainzとSonosphereの両方に送信するには、{option}に{applications}から取得したListenBrainzのリレーURLを設定し、リスナーの実際のListenBrainzトークンを使用してください。",
  methodsReference: "APIリファレンスで、任意のメソッドのパラメータとレスポンスを検索する",
  contents: "目次",
  referenceFailed:
    "インタラクティブなリファレンスを読み込むことができませんでした。OpenAPIドキュメントおよびテキスト形式のドキュメントは引き続きご利用いただけます。",
  tryAgain: "もう一度試してみてください",
} satisfies Translation<typeof en>;
