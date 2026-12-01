<p align="center">
  <a href="https://sonosphere.fm"><img src="brand/readme-banner.svg" alt="sonosphere" width="100%"></a>
</p>

<p align="center">
  <b>Track what you love.</b>
</p>

<p align="center">
  <a href="https://sonosphere.fm">sonosphere.fm</a> ·
  <a href="https://sonosphere.fm/help">Scrobbling help</a> ·
  <a href="https://sonosphere.fm/developers">API docs</a> ·
  <a href="https://discord.gg/sonosphere">Discord</a>
</p>

[Sonosphere](https://sonosphere.fm) is a free music tracking and discovery site. It keeps a log of what you listen to, builds your charts and listening reports, and helps you find new music and people with similar taste.

## Scrobble where you already listen

Sonosphere doesn't require you to migrate to a new music player. Connect Spotify, log plays from your Discord status, scrobble manually, or point your existing scrobbler at us.

We speak the Last.fm 2.0 and ListenBrainz protocols for scrobbling, now playing and loved tracks, along with many of their read methods, so most existing scrobblers work with just a change of server URL. Not every Last.fm method is implemented: unsupported ones return error 3, and a few behave differently. The [API docs](https://sonosphere.fm/developers) list what's covered.

If you're not ready to fully make the switch to Sonosphere, we've got you covered. Our Last.fm and ListenBrainz relays let you scrobble new plays to Sonosphere and your existing service at the same time.

And finally, if you have a history of scrobbles and loved tracks somewhere else, you can import them into Sonosphere with one click. In the spirit of open data and portability, we allow users to [import data](https://sonosphere.fm/import) from Last.fm, ListenBrainz, Spotify, CSV, or JSON and [export](https://sonosphere.fm/settings/data) their entire history back out as CSV or JSON anytime.

## Browser notifications for messages

In **Settings → Notifications**, you can enable browser notifications for direct and group messages. This is an opt-in setting for your account in the current browser. Message previews are off by default; turn them on only if you want message text to appear in alerts, including on your lock screen where supported.

When the tab is visible, Sonosphere uses its in-app alerts according to your settings. A hidden tab can show browser alerts while it is still running and connected. Sonosphere does not use Web Push: a suspended tab, a closed tab, or a closed browser cannot receive new alerts. Messages missed while disconnected are available in your inbox when you return.

## Free API

Sonosphere will always be free to use, including our API. We believe that charging for access to your own data is a violation not only of the basic principles of data ownership, but of the open web itself. Service providers - including us - have no right to hold your data hostage, demanding money merely to integrate it into your own projects.

API keys are free for all users, with access to our supported Last.fm 2.0 and ListenBrainz endpoints. Public Last.fm-compatible reads do not require a key; writes and private account context do. If you'd simply like to display what you're currently playing on a personal website, we also support a public, unauthenticated now-playing endpoint (JSON, SSE, and WebSockets). Full details are in the [API docs](https://sonosphere.fm/developers).

## Local development

Use [Bun](https://bun.sh) 1.4.5 (the version pinned in `Dockerfile`) and PostgreSQL 17. Start PostgreSQL, create a login for local development, then create a database owned by that login. The login must be able to run migrations; ask your PostgreSQL administrator to enable `pg_stat_statements` in the database if the login cannot create that extension.

Copy `.env.example` to `.env` and set `DATABASE_URL` to match your local database and PostgreSQL authentication. For example, with a password-authenticated `sonosphere` login and database on the default port:

```dotenv
DATABASE_URL=postgres://sonosphere:your-local-password@localhost:5432/sonosphere
```

```sh
bun install
bun run dev
```

This runs migrations and starts the server on `:3000`. A new database starts empty by default. If you have compatible dev import files, put them in `data/import/` (or set `IMPORT_DIR` to their directory) before the first start to seed the database. Set `IMPORT=0` to skip automatic import.

## Contributing

We welcome contributions from the community. Please refer to the [CONTRIBUTING.md](CONTRIBUTING.md) file for more details.

## License

Sonosphere is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for the copyright notice and the terms for the Sonosphere name and logo, which are not covered by the license.
