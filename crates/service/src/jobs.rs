use crate::db::{Db, Result};
use convs_core::ids::{AccountId, JobId, LeaseId, ResourceId, Revision};
use sqlx::{Postgres, Row, Transaction};
use std::time::Duration;
use uuid::Uuid;

const KIND: &str = "resource.changed.v1";
const MAX_ATTEMPTS: i16 = 5;
const LEASE_SECONDS: i32 = 30;

#[derive(Clone, Copy, Debug)]
pub struct Intent {
    pub recipient: AccountId,
    pub resource: ResourceId,
    pub revision: Revision,
}

/// The caller must pass the same transaction that commits the corresponding resource change.
pub async fn enqueue(tx: &mut Transaction<'_, Postgres>, intent: Intent) -> Result<JobId> {
    let id = JobId::new();
    let result=sqlx::query_scalar::<_,Uuid>("INSERT INTO convs.outbox (id,recipient_id,resource_id,revision,kind) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (recipient_id,resource_id,revision,kind) DO NOTHING RETURNING id")
        .bind(id.as_uuid()).bind(intent.recipient.as_uuid()).bind(intent.resource.as_uuid()).bind(intent.revision.get()).bind(KIND).fetch_optional(&mut **tx).await?;
    let id=match result { Some(id)=>id, None=>sqlx::query_scalar::<_,Uuid>("SELECT id FROM convs.outbox WHERE recipient_id=$1 AND resource_id=$2 AND revision=$3 AND kind=$4").bind(intent.recipient.as_uuid()).bind(intent.resource.as_uuid()).bind(intent.revision.get()).bind(KIND).fetch_one(&mut **tx).await? };
    Ok(JobId::try_from(id)?)
}

#[derive(Clone, Copy, Debug)]
pub struct Lease {
    pub job: JobId,
    token: LeaseId,
    pub attempt: i16,
}

pub async fn claim(db: &Db) -> Result<Option<Lease>> {
    let mut tx = db.begin().await?;
    // A worker that died on its final attempt must not leave the job leased forever.
    sqlx::query("WITH exhausted AS (SELECT id FROM convs.outbox WHERE state='leased' AND leased_until<=clock_timestamp() AND attempts >= $1 ORDER BY leased_until,id LIMIT 32 FOR UPDATE SKIP LOCKED) UPDATE convs.outbox o SET state='dead', lease_token=NULL, leased_until=NULL, finished_at=clock_timestamp(),last_failure='lease_expired' FROM exhausted WHERE o.id=exhausted.id")
        .bind(MAX_ATTEMPTS).execute(&mut *tx).await?;
    let token = LeaseId::new();
    let row=sqlx::query("WITH due AS (SELECT id,available_at AS due_at FROM convs.outbox WHERE state='pending' AND available_at<=statement_timestamp() AND attempts<$1 ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED), expired AS (SELECT id,leased_until AS due_at FROM convs.outbox WHERE state='leased' AND leased_until<=statement_timestamp() AND attempts<$1 ORDER BY leased_until,id LIMIT 1 FOR UPDATE SKIP LOCKED), candidate AS (SELECT id FROM (SELECT * FROM due UNION ALL SELECT * FROM expired) AS eligible ORDER BY due_at,id LIMIT 1) UPDATE convs.outbox o SET state='leased', attempts=attempts+1, lease_token=$2, leased_until=clock_timestamp()+make_interval(secs=>$3::double precision),last_failure=CASE WHEN o.state='leased' THEN 'lease_expired' ELSE o.last_failure END FROM candidate WHERE o.id=candidate.id RETURNING o.id,o.attempts")
        .bind(MAX_ATTEMPTS).bind(token.as_uuid()).bind(LEASE_SECONDS).fetch_optional(&mut *tx).await?;
    tx.commit().await?;
    row.map(|r| {
        Ok(Lease {
            job: JobId::try_from(r.try_get::<Uuid, _>("id")?)?,
            token,
            attempt: r.try_get("attempts")?,
        })
    })
    .transpose()
}

/// Recording an internal receipt and acknowledging its job is a single transaction.
/// The receipt contains no text, attachment or granted access. Later readers must authorize it.
pub async fn complete(db: &Db, lease: Lease) -> Result<bool> {
    let mut tx = db.begin().await?;
    let active=sqlx::query_scalar::<_,Uuid>("SELECT id FROM convs.outbox WHERE id=$1 AND state='leased' AND lease_token=$2 AND leased_until>clock_timestamp() FOR UPDATE")
        .bind(lease.job.as_uuid()).bind(lease.token.as_uuid()).fetch_optional(&mut *tx).await?;
    if active.is_none() {
        tx.rollback().await?;
        return Ok(false);
    }
    sqlx::query(
        "INSERT INTO convs.delivery_receipts (job_id) VALUES ($1) ON CONFLICT (job_id) DO NOTHING",
    )
    .bind(lease.job.as_uuid())
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE convs.outbox SET state='delivered',lease_token=NULL,leased_until=NULL,finished_at=clock_timestamp(),last_failure=NULL WHERE id=$1").bind(lease.job.as_uuid()).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(true)
}

pub async fn fail(db: &Db, lease: Lease) -> Result<bool> {
    let mut conn = db.acquire().await?;
    let result=sqlx::query("UPDATE convs.outbox SET state=CASE WHEN attempts >= $3 THEN 'dead' ELSE 'pending' END, available_at=clock_timestamp()+make_interval(secs=>least(60,power(2,attempts))::double precision), lease_token=NULL,leased_until=NULL,finished_at=CASE WHEN attempts >= $3 THEN clock_timestamp() ELSE NULL END,last_failure='transient' WHERE id=$1 AND state='leased' AND lease_token=$2 AND leased_until>clock_timestamp()")
        .bind(lease.job.as_uuid()).bind(lease.token.as_uuid()).bind(MAX_ATTEMPTS).execute(&mut *conn).await?;
    Ok(result.rows_affected() == 1)
}

pub async fn process_one(db: &Db) -> Result<bool> {
    let Some(lease) = claim(db).await? else {
        return Ok(false);
    };
    match complete(db, lease).await {
        Ok(_) => Ok(true),
        Err(error) => {
            let _ = fail(db, lease).await;
            Err(error)
        }
    }
}

pub async fn run(db: Db, mut stop: tokio::sync::watch::Receiver<bool>) {
    let mut completed = 0_u64;
    let mut failures = 0_u64;
    let mut report = tokio::time::interval(Duration::from_secs(60));
    report.tick().await;
    loop {
        if *stop.borrow() {
            break;
        }
        let delay = match process_one(&db).await {
            Ok(true) => {
                completed += 1;
                Duration::from_millis(20)
            }
            Ok(false) => Duration::from_millis(500),
            Err(_) => {
                failures += 1;
                Duration::from_secs(2)
            }
        };
        tokio::select! { _=stop.changed()=>break, _=tokio::time::sleep(delay)=>{}, _=report.tick()=>{
            let stats=db.snapshot();
            let lag=async {let mut conn=db.acquire().await?;sqlx::query_scalar::<_,i64>("SELECT greatest(0,extract(epoch FROM statement_timestamp()-created_at)::bigint) FROM convs.outbox WHERE state IN ('pending','leased') ORDER BY created_at LIMIT 1").fetch_optional(&mut *conn).await}.await;
            let lag=match lag {Ok(Some(seconds))=>seconds.to_string(),Ok(None)=>"0".to_owned(),Err(_)=>"unavailable".to_owned()};
            println!("convs: jobs processed={completed} errors={failures} oldest_pending_seconds={lag} acquisitions={} acquire_us={} acquire_failures={}",stats.acquisitions,stats.acquire_us,stats.acquire_failures);
        }}
    }
}
