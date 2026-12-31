#![forbid(unsafe_code)]
use convs_core::{Settings, path_from_env, read_secret, verify_media_directory};
use convs_service::{
    db::{self, Db, Result, Role},
    http::{self, AppState},
    identity::{Identity, SqlSessions},
    identity_crypto::Vault,
    identity_mail::MailWorker,
    jobs,
    request::{CursorCodec, NoSessions, Origins},
};
use std::{
    env, io,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    signal,
    time::timeout,
};
const PORT: u16 = 8080;
#[tokio::main]
async fn main() {
    let command = env::args().nth(1).unwrap_or_default();
    let result = match command.as_str() {
        "init" => db::initialize(),
        "migrate" => db::migrate().await,
        "api" => serve(Role::Api).await,
        "worker" => serve(Role::Worker).await,
        "probe" => probe().await,
        "staff-grant" | "staff-revoke" => staff_command(&command).await,
        _ => Err(io::Error::new(io::ErrorKind::InvalidInput, "unknown command").into()),
    };
    if result.is_err() {
        eprintln!(
            "convs: {} failed",
            match command.as_str() {
                "init" => "initialization",
                "migrate" => "migration",
                "api" => "api startup",
                "worker" => "worker startup",
                "probe" => "readiness probe",
                _ => "command",
            }
        );
        std::process::exit(1);
    }
}

async fn staff_command(command: &str) -> Result<()> {
    let args: Vec<String> = env::args().skip(2).collect();
    let expected = if command == "staff-grant" { 2 } else { 1 };
    if args.len() != expected {
        return Err(io::Error::other("invalid staff command arguments").into());
    }
    let account = uuid::Uuid::parse_str(&args[0])?;
    convs_service::moderation::provision_staff(account, args.get(1).map(String::as_str)).await
}

fn listen_address() -> Result<SocketAddr> {
    let ip = env::var("CONVS_BIND")
        .unwrap_or_else(|_| "127.0.0.1".into())
        .parse::<IpAddr>()?;
    let port = env::var("CONVS_PORT")
        .unwrap_or_else(|_| PORT.to_string())
        .parse::<u16>()?;
    if !matches!(ip, IpAddr::V4(v) if v == Ipv4Addr::LOCALHOST || v == Ipv4Addr::UNSPECIFIED)
        || port == 0
    {
        return Err(io::Error::other("invalid service bind address").into());
    }
    Ok(SocketAddr::new(ip, port))
}

async fn serve(role: Role) -> Result<()> {
    let settings = Settings::from_env(true)?;
    let media = settings
        .media
        .as_ref()
        .ok_or_else(|| io::Error::other("media directory missing"))?;
    verify_media_directory(media)?;
    let db = Db::connect(&settings, role).await?;
    if !db.ready().await {
        return Err(io::Error::other("schema unavailable").into());
    }
    let listener = TcpListener::bind(listen_address()?).await?;
    let is_api = role == Role::Api;
    let cursor = if is_api {
        Some(
            CursorCodec::from_secret(&read_secret(&path_from_env("CONVS_CURSOR_KEY_FILE")?)?)
                .map_err(|_| io::Error::other("invalid cursor key"))?,
        )
    } else {
        None
    };
    let gateway_port = env::var("CONVS_HTTP_PORT")
        .unwrap_or_else(|_| "8080".into())
        .parse::<u16>()?;
    if gateway_port == 0 {
        return Err(io::Error::other("invalid gateway port").into());
    }
    let vault = |name| -> Result<Vault> {
        Vault::from_hex(&read_secret(&path_from_env(name)?)?)
            .map_err(|_| io::Error::other("invalid encryption key").into())
    };
    let mut state = AppState::new(
        db.clone(),
        Origins::local(gateway_port),
        if is_api {
            Arc::new(SqlSessions(db.clone()))
        } else {
            Arc::new(NoSessions)
        },
        cursor,
    );
    if is_api {
        state.identity = Some(
            Identity::new(
                vault("CONVS_FACTOR_KEY_FILE")?,
                vault("CONVS_MAIL_KEY_FILE")?,
            )
            .await
            .map_err(|_| io::Error::other("identity initialization failed"))?,
        );
    }
    let (stop, receiver) = tokio::sync::watch::channel(false);
    if is_api {
        let store = db.clone();
        tokio::spawn(async move {
            loop {
                if convs_service::photos::sweep(&store).await.is_err() {
                    eprintln!("Photo cleanup deferred");
                }
                tokio::time::sleep(Duration::from_secs(3600)).await;
            }
        });
    }
    let mail_worker = if role == Role::Worker {
        let mail = MailWorker::from_env(vault("CONVS_MAIL_KEY_FILE")?)
            .map_err(|_| io::Error::other("mail initialization failed"))?;
        Some(tokio::spawn(mail.run(db.clone(), stop.subscribe())))
    } else {
        None
    };
    let worker = if role == Role::Worker {
        Some(tokio::spawn(jobs::run(db.clone(), receiver)))
    } else {
        None
    };
    let stats = state.metrics.clone();
    let summary_db = db.clone();
    let mut stats_stop = stop.subscribe();
    let reporter = tokio::spawn(async move {
        let mut period = tokio::time::interval(Duration::from_secs(60));
        period.tick().await;
        loop {
            tokio::select! {_=stats_stop.changed()=>break,_=period.tick()=>stats.report(&summary_db)}
        }
    });
    println!("convs: service ready");
    let stop_signal = stop.clone();
    let response = axum::serve(listener, http::routes(state.clone(), is_api))
        .with_graceful_shutdown(async move {
            shutdown_signal().await;
            let _ = stop_signal.send(true);
        })
        .await;
    let _ = stop.send(true);
    if let Some(worker) = worker {
        worker.await?;
    }
    if let Some(mail_worker) = mail_worker {
        mail_worker.await?;
    }
    let _ = reporter.await;
    state.metrics.report(&db);
    db.close().await;
    response?;
    Ok(())
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        if let Ok(mut terminate) = signal::unix::signal(signal::unix::SignalKind::terminate()) {
            tokio::select! {
                _ = signal::ctrl_c() => {},
                _ = terminate.recv() => {},
            }
            return;
        }
    }
    let _ = signal::ctrl_c().await;
}

async fn probe() -> Result<()> {
    let port = listen_address()?.port();
    timeout(Duration::from_secs(3), async {
        let mut socket = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await?;
        socket.write_all(b"GET /api/v1/health/ready HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").await?;
        let mut line = Vec::with_capacity(64);
        loop {
            let byte = socket.read_u8().await?;
            line.push(byte);
            if byte == b'\n' || line.len() >= 128 {
                break;
            }
        }
        if !line.starts_with(b"HTTP/1.1 200 ") {
            return Err(io::Error::other("service unavailable"));
        }
        Ok(())
    }).await??;
    Ok(())
}
