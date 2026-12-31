# convs

Sign in to manage your profile, connections and photo albums. Settings contains privacy, appearance, session controls and service readiness. The service also exposes reporting, support and moderation APIs.

## Local access

The default stack provisions the verified, non-staff account `convs_test` after migrations. It preserves existing credentials and skips creation if the handle or address is taken. Keep the gateway on loopback. Do not expose this development stack to a public network or use it for real user data.

Before upgrading an existing installation, stop the old services with `docker compose down` and preserve the database, credentials and media volumes. Back up the database and media together.

## Start

From the repository root:

```sh
docker compose up --build
```

Open [http://localhost:8080](http://localhost:8080). The first start initializes persistent storage and generates local service credentials. This setup binds the gateway to loopback and accepts development mode only.

To use another local port:

```sh
CONVS_HTTP_PORT=8081 docker compose up --build
```

Use `docker compose down` to stop without deleting named volumes. Do not remove needed database or credential volumes.

## Checks

```sh
cargo fmt --all -- --check
cargo clippy --workspace --locked --all-targets -- -D warnings
cargo test --workspace --locked
(cd web && npm ci --ignore-scripts && npm test && npm run build)
```

The browser suite uses the compiled frontend with a loopback fixture server. Install a browser for the test runner, then run:

```sh
cd web
npx playwright install chromium --only-shell
npm run test:browser
```

An existing compatible executable may be selected with `CONVS_BROWSER_EXECUTABLE`.

The container smoke test creates and removes a separate disposable project:

```sh
sh scripts/check-compose.sh
```

The native PostgreSQL acceptance suite requires PostgreSQL 18 tools, Rust, Node and a Linux or macOS shell. It creates its own database cluster, kills only its test processes after durable commit, checks recovery and deletes the isolated fixture. It does not connect to a running development database.

```sh
cd scripts/native
npm ci --ignore-scripts
npm test
```

Set `CONVS_PG_BIN_DIR` if `initdb` and `pg_ctl` are not on `PATH`. To rehearse the migration and old-binary startup boundary, provide the previous compiled service in `CONVS_PREVIOUS_BINARY`.

- [Data and delivery](docs/data.md)
- [Client controls](docs/controls.md)

Account registration and security settings are described in [Accounts and sessions](docs/identity.md).

See [Profiles and preferences](docs/profiles.md) for profile visibility, handles and preferences.

See [Connections](docs/connections.md) for friendship, follow, list and block behavior.

See [Moderation and support](docs/moderation.md) for staff provisioning, case review, sanctions and host controls.
