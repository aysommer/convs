use crate::db::{Db, Result};
use convs_core::ids::{AccountId, IdempotencyKey, ResourceId, Revision};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

const OPERATION: &str = "resource.change.v1";
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Outcome {
    pub resource: ResourceId,
    pub revision: Revision,
}
pub enum Begin {
    Fresh(Guard),
    Replay(Outcome),
    Conflict,
}

pub struct Guard {
    tx: Transaction<'static, Postgres>,
    account: AccountId,
    key: IdempotencyKey,
}
impl Guard {
    pub fn transaction(&mut self) -> &mut Transaction<'static, Postgres> {
        &mut self.tx
    }
    pub async fn commit(mut self, outcome: Outcome) -> Result<Outcome> {
        let changed=sqlx::query("UPDATE convs.idempotency_records SET resource_id=$4,revision=$5 WHERE account_id=$1 AND operation=$2 AND request_key=$3 AND resource_id IS NULL").bind(self.account.as_uuid()).bind(OPERATION).bind(self.key.as_uuid()).bind(outcome.resource.as_uuid()).bind(outcome.revision.get()).execute(&mut *self.tx).await?;
        if changed.rows_affected() != 1 {
            return Err(std::io::Error::other("idempotency reservation missing").into());
        }
        self.tx.commit().await?;
        Ok(outcome)
    }
}

/// A reservation, the mutation, and the result commit together. Dropping the guard rolls back.
/// The fingerprint is computed from the caller's validated canonical mutation, not supplied by the client.
/// Recheck current resource access before disclosing a replay outcome.
pub async fn begin(
    db: &Db,
    account: AccountId,
    key: IdempotencyKey,
    fingerprint: [u8; 32],
) -> Result<Begin> {
    let mut tx = db.begin().await?;
    let inserted=sqlx::query("INSERT INTO convs.idempotency_records(account_id,operation,request_key,fingerprint) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING").bind(account.as_uuid()).bind(OPERATION).bind(key.as_uuid()).bind(fingerprint.as_slice()).execute(&mut *tx).await?.rows_affected()==1;
    if inserted {
        return Ok(Begin::Fresh(Guard { tx, account, key }));
    }
    let (stored,resource,revision)=sqlx::query_as::<_,(Vec<u8>,Option<Uuid>,Option<i64>)>("SELECT fingerprint,resource_id,revision FROM convs.idempotency_records WHERE account_id=$1 AND operation=$2 AND request_key=$3 FOR UPDATE").bind(account.as_uuid()).bind(OPERATION).bind(key.as_uuid()).fetch_one(&mut *tx).await?;
    let result = if stored.as_slice() != fingerprint {
        Begin::Conflict
    } else if let (Some(resource), Some(revision)) = (resource, revision) {
        Begin::Replay(Outcome {
            resource: ResourceId::try_from(resource)?,
            revision: Revision::try_from(revision)?,
        })
    } else {
        return Err(std::io::Error::other("incomplete committed reservation").into());
    };
    tx.rollback().await?;
    Ok(result)
}
