use convs_core::{
    ADMIN_ROLE, DATABASE_NAME, Mode, RUNTIME_ROLE, SCHEMA_VERSION, Settings, WORKER_ROLE,
    ensure_secret, path_from_env, read_secret,
};
use sqlx::{
    ConnectOptions, PgPool, Postgres, Transaction,
    migrate::Migrator,
    pool::PoolConnection,
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
};
use std::{
    io,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::time::timeout;

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
static MIGRATIONS: Migrator = sqlx::migrate!("./migrations");

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Role {
    Api,
    Worker,
    Migrator,
}
impl Role {
    fn name(self) -> &'static str {
        match self {
            Self::Api => RUNTIME_ROLE,
            Self::Worker => WORKER_ROLE,
            Self::Migrator => ADMIN_ROLE,
        }
    }
    fn max_connections(self) -> u32 {
        match self {
            Self::Api => 8,
            Self::Worker | Self::Migrator => 2,
        }
    }
}

#[derive(Default)]
pub struct PoolMetrics {
    acquisitions: AtomicU64,
    acquire_us: AtomicU64,
    acquire_failures: AtomicU64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PoolSnapshot {
    pub acquisitions: u64,
    pub acquire_us: u64,
    pub acquire_failures: u64,
}
#[derive(Clone)]
pub struct Db {
    pool: PgPool,
    metrics: Arc<PoolMetrics>,
}
impl Db {
    pub async fn connect(settings: &Settings, role: Role) -> Result<Self> {
        let password = read_secret(&settings.secret)?;
        let options = PgConnectOptions::new()
            .host(&settings.host)
            .port(settings.port)
            .database(DATABASE_NAME)
            .username(role.name())
            .password(&password)
            .ssl_mode(PgSslMode::Disable)
            .disable_statement_logging();
        let pool = PgPoolOptions::new().max_connections(role.max_connections()).min_connections(0)
            .acquire_timeout(Duration::from_secs(3))
            .after_connect(move |conn, _| Box::pin(async move {
                if role == Role::Migrator {
                    sqlx::raw_sql("SET statement_timeout = '60s'; SET lock_timeout = '10s'; SET idle_in_transaction_session_timeout = '90s'; SET search_path = public, pg_catalog;").execute(conn).await?;
                } else {
                    sqlx::raw_sql("SET statement_timeout = '5s'; SET lock_timeout = '3s'; SET idle_in_transaction_session_timeout = '15s'; SET search_path = pg_catalog;").execute(conn).await?;
                }
                Ok(())
            })).connect_with(options).await?;
        Ok(Self::from_pool(pool))
    }
    pub fn from_pool(pool: PgPool) -> Self {
        Self {
            pool,
            metrics: Arc::new(PoolMetrics::default()),
        }
    }
    pub fn pool(&self) -> &PgPool {
        &self.pool
    }
    fn observe<T>(&self, start: Instant, result: &std::result::Result<T, sqlx::Error>) {
        self.metrics.acquisitions.fetch_add(1, Ordering::Relaxed);
        self.metrics.acquire_us.fetch_add(
            start.elapsed().as_micros().min(u64::MAX as u128) as u64,
            Ordering::Relaxed,
        );
        if result.is_err() {
            self.metrics
                .acquire_failures
                .fetch_add(1, Ordering::Relaxed);
        }
    }
    pub async fn acquire(&self) -> std::result::Result<PoolConnection<Postgres>, sqlx::Error> {
        let start = Instant::now();
        let result = self.pool.acquire().await;
        self.observe(start, &result);
        result
    }
    pub async fn begin(&self) -> std::result::Result<Transaction<'static, Postgres>, sqlx::Error> {
        let start = Instant::now();
        let result = self.pool.begin().await;
        self.observe(start, &result);
        result
    }
    pub fn snapshot(&self) -> PoolSnapshot {
        PoolSnapshot {
            acquisitions: self.metrics.acquisitions.load(Ordering::Relaxed),
            acquire_us: self.metrics.acquire_us.load(Ordering::Relaxed),
            acquire_failures: self.metrics.acquire_failures.load(Ordering::Relaxed),
        }
    }
    pub async fn close(&self) {
        self.pool.close().await;
    }
    pub async fn ready(&self) -> bool {
        matches!(timeout(Duration::from_secs(2), async {
            let mut connection=self.acquire().await?;
            sqlx::query_as::<_,(i32,i32,bool)>("SELECT f.schema_version, d.version, to_regclass('convs.accounts') IS NOT NULL AND to_regclass('convs.sessions') IS NOT NULL AND to_regclass('convs.auth_mail') IS NOT NULL AND to_regclass('convs.profiles') IS NOT NULL AND to_regclass('convs.profile_handles') IS NOT NULL AND to_regclass('convs.friendships') IS NOT NULL AND to_regclass('convs.friend_lists') IS NOT NULL AND to_regclass('convs.host_controls') IS NOT NULL AND to_regclass('convs.moderation_cases') IS NOT NULL AND to_regclass('convs.sanctions') IS NOT NULL AND to_regclass('convs.photos') IS NOT NULL FROM convs.foundation f CROSS JOIN convs.data_foundation d WHERE f.singleton AND d.singleton")
                .fetch_one(&mut *connection).await
        }).await, Ok(Ok((SCHEMA_VERSION, 2, true))))
    }
}

pub fn initialize() -> Result<()> {
    Mode::from_env()?;
    let paths = [
        path_from_env("CONVS_DB_PASSWORD_FILE")?,
        path_from_env("CONVS_RUNTIME_PASSWORD_FILE")?,
        path_from_env("CONVS_WORKER_PASSWORD_FILE")?,
        path_from_env("CONVS_CURSOR_KEY_FILE")?,
        path_from_env("CONVS_FACTOR_KEY_FILE")?,
        path_from_env("CONVS_MAIL_KEY_FILE")?,
    ];
    for (i, p) in paths.iter().enumerate() {
        if paths[..i].contains(p) {
            return Err(io::Error::other("secret paths must be distinct").into());
        }
        ensure_secret(p)?;
    }
    let values = paths
        .iter()
        .map(|p| read_secret(p))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    for (i, value) in values.iter().enumerate() {
        if values[..i].contains(value) {
            return Err(io::Error::other("secrets must be distinct").into());
        }
    }
    Ok(())
}

async fn provision(tx: &mut Transaction<'_, Postgres>, role: Role, password: &str) -> Result<()> {
    let attributes = sqlx::query_as::<_,(bool,bool,bool,bool,bool,bool,bool)>("SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolcanlogin, rolinherit FROM pg_roles WHERE rolname=$1")
        .bind(role.name()).fetch_optional(&mut **tx).await?;
    if let Some(attributes) = attributes {
        if attributes != (false, false, false, false, false, true, false) {
            return Err(io::Error::other("unexpected service role attributes").into());
        }
        let membership:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=$1)").bind(role.name()).fetch_one(&mut **tx).await?;
        if membership {
            return Err(io::Error::other("unexpected service role membership").into());
        }
        let owns_object:bool=sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner WHERE r.rolname=$1) OR EXISTS (SELECT 1 FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner WHERE r.rolname=$1)").bind(role.name()).fetch_one(&mut **tx).await?;
        if owns_object {
            return Err(io::Error::other("unexpected service role ownership").into());
        }
    }
    sqlx::query("SELECT set_config('convs.role_name', $1, true), set_config('convs.role_password', $2, true)").bind(role.name()).bind(password).execute(&mut **tx).await?;
    // Identifiers and passwords are quoted by the server, not interpolated into application SQL.
    sqlx::raw_sql("DO $convs$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_setting('convs.role_name')) THEN EXECUTE format('ALTER ROLE %I PASSWORD %L',current_setting('convs.role_name'),current_setting('convs.role_password')); ELSE EXECUTE format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD %L',current_setting('convs.role_name'),current_setting('convs.role_password')); END IF; END $convs$").execute(&mut **tx).await?;
    Ok(())
}

pub async fn migrate() -> Result<()> {
    let settings = Settings::from_env(false)?;
    let api_password = read_secret(&path_from_env("CONVS_RUNTIME_PASSWORD_FILE")?)?;
    let worker_password = read_secret(&path_from_env("CONVS_WORKER_PASSWORD_FILE")?)?;
    let admin_password = read_secret(&settings.secret)?;
    if api_password == worker_password
        || api_password == admin_password
        || worker_password == admin_password
    {
        return Err(io::Error::other("database credentials must differ").into());
    }
    let db = Db::connect(&settings, Role::Migrator).await?;
    let mut lock = db.acquire().await?;
    // The administrative connection is separate from application traffic.
    sqlx::query("SELECT pg_advisory_lock(289744201)")
        .execute(&mut *lock)
        .await?;
    let result:Result<()>=async {
        MIGRATIONS.run(db.pool()).await?;
        let mut tx=db.begin().await?;
        provision(&mut tx,Role::Api,&api_password).await?;
        provision(&mut tx,Role::Worker,&worker_password).await?;
        sqlx::raw_sql("REVOKE ALL ON DATABASE convs FROM PUBLIC, convs_runtime, convs_worker;
            REVOKE ALL ON SCHEMA public, convs FROM PUBLIC, convs_runtime, convs_worker;
            REVOKE ALL ON ALL TABLES IN SCHEMA convs FROM PUBLIC, convs_runtime, convs_worker;
            GRANT CONNECT ON DATABASE convs TO convs_runtime, convs_worker;
            GRANT USAGE ON SCHEMA convs TO convs_runtime, convs_worker;
            GRANT SELECT ON convs.foundation, convs.data_foundation TO convs_runtime, convs_worker;
            GRANT SELECT (id,recipient_id,resource_id,revision,kind), INSERT (id,recipient_id,resource_id,revision,kind) ON convs.outbox TO convs_runtime;
            GRANT SELECT ON convs.outbox, convs.delivery_receipts TO convs_worker;
            GRANT UPDATE (state,attempts,available_at,lease_token,leased_until,finished_at,last_failure) ON convs.outbox TO convs_worker;
            GRANT INSERT (job_id) ON convs.delivery_receipts TO convs_worker;
            GRANT SELECT, INSERT ON convs.idempotency_records TO convs_runtime;
            GRANT UPDATE (resource_id,revision) ON convs.idempotency_records TO convs_runtime;
            GRANT SELECT ON convs.accounts TO convs_runtime;
            GRANT INSERT (id,email,handle,display_name,password_hash) ON convs.accounts TO convs_runtime;
            GRANT UPDATE (email,handle,display_name,password_hash,verified_at,credential_revision,policy_revision,factor_secret,factor_step) ON convs.accounts TO convs_runtime;
            GRANT SELECT, INSERT, UPDATE ON convs.sessions, convs.invitations, convs.auth_proofs, convs.factor_enrollments, convs.recovery_codes TO convs_runtime;
            GRANT DELETE ON convs.factor_enrollments, convs.recovery_codes TO convs_runtime;
            GRANT INSERT (id,payload) ON convs.auth_mail TO convs_runtime;
            GRANT SELECT ON convs.profiles, convs.profile_handles TO convs_runtime;
            GRANT UPDATE (fields,audiences,interactions,guest_visible,directory_visible,revision,settings,settings_revision,list_rules) ON convs.profiles TO convs_runtime;
            GRANT INSERT (handle,account_id) ON convs.profile_handles TO convs_runtime;
            GRANT SELECT, INSERT, DELETE ON convs.friendships, convs.follows, convs.blocks, convs.mutes, convs.dismissed_people, convs.friend_lists, convs.friend_list_members TO convs_runtime;
            GRANT UPDATE (accepted) ON convs.friendships TO convs_runtime;
            GRANT UPDATE (name) ON convs.friend_lists TO convs_runtime;
            GRANT EXECUTE ON FUNCTION convs.are_friends(uuid,uuid), convs.is_blocked(uuid,uuid), convs.in_friend_list(uuid,uuid,text), convs.can_see_field(uuid,uuid,text) TO convs_runtime;
            GRANT SELECT, INSERT, UPDATE, DELETE ON convs.albums, convs.photos, convs.album_grants, convs.saved_photos, convs.portraits TO convs_runtime;
            GRANT EXECUTE ON FUNCTION convs.album_visible(convs.albums,uuid) TO convs_runtime;
            GRANT SELECT ON convs.host_controls, convs.staff_roles, convs.moderation_cases, convs.sanctions, convs.moderation_audit TO convs_runtime;
            GRANT UPDATE (revision,registration_paused,new_connections_enabled,profile_edits_enabled,uploads_enabled,pending_requests,follows,reports_per_day,tickets_per_day) ON convs.host_controls TO convs_runtime;
            GRANT INSERT ON convs.moderation_cases, convs.sanctions, convs.moderation_audit TO convs_runtime;
            GRANT UPDATE (assigned_to,status,public_reply,updated_at) ON convs.moderation_cases TO convs_runtime;
            GRANT UPDATE (reversed_at) ON convs.sanctions TO convs_runtime;
            GRANT EXECUTE ON FUNCTION convs.has_sanction(uuid,text), convs.profile_available(uuid) TO convs_runtime;
            GRANT SELECT ON convs.auth_mail TO convs_worker;
            GRANT UPDATE (payload,available_at,lease_id,leased_until,attempts,delivered_at) ON convs.auth_mail TO convs_worker;").execute(&mut *tx).await?;
        tx.commit().await?; Ok(())
    }.await;
    let unlock = sqlx::query("SELECT pg_advisory_unlock(289744201)")
        .execute(&mut *lock)
        .await;
    drop(lock);
    db.close().await;
    result?;
    unlock?;
    println!("convs: schema ready");
    Ok(())
}
