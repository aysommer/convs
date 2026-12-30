use crate::{
    db::Db,
    http::Code,
    identity_crypto::{Result, Vault},
};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, Transaction};
use std::time::Duration;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
struct Mail {
    address: String,
    subject: String,
    body: String,
}
pub async fn enqueue(
    tx: &mut Transaction<'_, Postgres>,
    vault: &Vault,
    address: &str,
    subject: &str,
    body: String,
) -> Result<()> {
    let id = Uuid::new_v4();
    let mail = Mail {
        address: address.to_owned(),
        subject: subject.to_owned(),
        body,
    };
    let bytes = serde_json::to_vec(&mail).map_err(|_| Code::Unavailable)?;
    let payload = vault.seal(id.as_bytes(), &bytes)?;
    sqlx::query("INSERT INTO convs.auth_mail(id,payload) VALUES ($1,$2)")
        .bind(id)
        .bind(payload)
        .execute(&mut **tx)
        .await
        .map_err(|_| Code::Unavailable)?;
    Ok(())
}
pub struct MailWorker {
    transport: AsyncSmtpTransport<Tokio1Executor>,
    vault: Vault,
}
impl MailWorker {
    pub fn from_env(vault: Vault) -> Result<Self> {
        let host = std::env::var("CONVS_SMTP_HOST").unwrap_or_else(|_| "mail-test".into());
        if !matches!(host.as_str(), "mail-test" | "127.0.0.1") {
            return Err(Code::Unavailable);
        }
        let port = std::env::var("CONVS_SMTP_PORT")
            .unwrap_or_else(|_| "1025".into())
            .parse::<u16>()
            .map_err(|_| Code::Unavailable)?;
        if port == 0 {
            return Err(Code::Unavailable);
        }
        let transport = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host)
            .port(port)
            .timeout(Some(Duration::from_secs(8)))
            .build();
        Ok(Self { transport, vault })
    }
    async fn deliver(&self, id: Uuid, bytes: &[u8]) -> Result<()> {
        let mail: Mail = serde_json::from_slice(&self.vault.open(id.as_bytes(), bytes)?)
            .map_err(|_| Code::Unavailable)?;
        let message = Message::builder()
            .from(
                "no-reply@convs.invalid"
                    .parse()
                    .map_err(|_| Code::Unavailable)?,
            )
            .to(mail.address.parse().map_err(|_| Code::Unavailable)?)
            .subject(mail.subject)
            .body(mail.body)
            .map_err(|_| Code::Unavailable)?;
        tokio::time::timeout(Duration::from_secs(10), self.transport.send(message))
            .await
            .map_err(|_| Code::Unavailable)?
            .map_err(|_| Code::Unavailable)?;
        Ok(())
    }
    async fn one(&self, db: &Db) -> Result<bool> {
        let lease = Uuid::new_v4();
        // Clear terminal deliveries, including leases abandoned by a terminated worker.
        sqlx::query("UPDATE convs.auth_mail SET payload=NULL,lease_id=NULL,leased_until=NULL WHERE payload IS NOT NULL AND attempts=5 AND leased_until<=now()")
            .execute(db.pool()).await.map_err(|_| Code::Unavailable)?;
        let row: Option<(Uuid,Vec<u8>)> = sqlx::query_as("WITH next AS (SELECT id FROM convs.auth_mail WHERE payload IS NOT NULL AND attempts<5 AND available_at<=now() AND (leased_until IS NULL OR leased_until<=now()) ORDER BY available_at,id FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE convs.auth_mail m SET attempts=m.attempts+1,lease_id=$1,leased_until=now()+interval '30 seconds' FROM next WHERE m.id=next.id RETURNING m.id,m.payload")
            .bind(lease).fetch_optional(db.pool()).await.map_err(|_| Code::Unavailable)?;
        let Some((id, payload)) = row else {
            return Ok(false);
        };
        let success = self.deliver(id, &payload).await.is_ok();
        sqlx::query("UPDATE convs.auth_mail SET lease_id=NULL,leased_until=NULL,available_at=now()+interval '30 seconds',delivered_at=CASE WHEN $3 THEN now() END,payload=CASE WHEN $3 OR attempts=5 THEN NULL ELSE payload END WHERE id=$1 AND lease_id=$2")
            .bind(id).bind(lease).bind(success).execute(db.pool()).await.map_err(|_| Code::Unavailable)?;
        Ok(true)
    }
    pub async fn run(self, db: Db, mut stop: tokio::sync::watch::Receiver<bool>) {
        loop {
            if *stop.borrow() {
                break;
            }
            let delay = match self.one(&db).await {
                Ok(true) => Duration::from_millis(50),
                _ => Duration::from_millis(500),
            };
            tokio::select! { _=stop.changed()=>break, _=tokio::time::sleep(delay)=>{} }
        }
    }
}
