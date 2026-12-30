//! These tests require an isolated, freshly migrated development database.
use convs_core::{
    Settings,
    ids::{AccountId, IdempotencyKey, ResourceId, Revision},
};
use convs_service::{
    db::{Db, Role},
    idempotency::{self, Begin, Outcome},
    jobs::{self, Intent},
    request::sha256,
};
use std::{env, path::PathBuf, time::Duration};
use uuid::Uuid;

async fn setup() -> (Db, Db, Db) {
    assert_eq!(
        env::var("CONVS_TEST_CONFIRM_DISPOSABLE").as_deref(),
        Ok("convs-disposable"),
        "refusing to run against an unconfirmed database"
    );
    let settings = Settings::from_env(false).unwrap();
    let admin = Db::connect(&settings, Role::Migrator).await.unwrap();
    let with_secret = |name: &str| Settings {
        host: settings.host.clone(),
        port: settings.port,
        secret: PathBuf::from(env::var(name).unwrap()),
        media: None,
    };
    let api = Db::connect(&with_secret("CONVS_RUNTIME_PASSWORD_FILE"), Role::Api)
        .await
        .unwrap();
    let worker = Db::connect(&with_secret("CONVS_WORKER_PASSWORD_FILE"), Role::Worker)
        .await
        .unwrap();
    assert!(api.ready().await && worker.ready().await);
    (admin, api, worker)
}
async fn count(db: &Db, sql: &'static str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(db.pool()).await.unwrap()
}
async fn insert_intent(api: &Db, intent: Intent) -> convs_core::ids::JobId {
    let mut tx = api.begin().await.unwrap();
    let id = jobs::enqueue(&mut tx, intent).await.unwrap();
    tx.commit().await.unwrap();
    id
}
async fn state(db: &Db, id: Uuid) -> String {
    sqlx::query_scalar("SELECT state FROM convs.outbox WHERE id=$1")
        .bind(id)
        .fetch_one(db.pool())
        .await
        .unwrap()
}
async fn expire(admin: &Db, id: Uuid) {
    sqlx::query(
        "UPDATE convs.outbox SET leased_until=clock_timestamp()-interval '1 second' WHERE id=$1",
    )
    .bind(id)
    .execute(admin.pool())
    .await
    .unwrap();
}
async fn available(admin: &Db, id: Uuid) {
    sqlx::query(
        "UPDATE convs.outbox SET available_at=clock_timestamp()-interval '1 second' WHERE id=$1",
    )
    .bind(id)
    .execute(admin.pool())
    .await
    .unwrap();
}

#[tokio::test]
#[ignore = "requires a freshly migrated disposable PostgreSQL instance; not run by default"]
async fn transaction_delivery_roles_and_idempotency() {
    let (admin, api, worker) = setup().await;
    assert_eq!(count(&admin, "SELECT count(*) FROM convs.outbox").await, 0);
    sqlx::raw_sql("CREATE TABLE convs.test_mutations(id uuid PRIMARY KEY,revision bigint NOT NULL CHECK(revision>0)); GRANT SELECT,INSERT ON convs.test_mutations TO convs_runtime;").execute(admin.pool()).await.unwrap();
    let account = AccountId::new();
    let resource = ResourceId::new();
    let intent = Intent {
        recipient: account,
        resource,
        revision: Revision::INITIAL,
    };
    let mut rolled_back = api.begin().await.unwrap();
    sqlx::query("INSERT INTO convs.test_mutations VALUES($1,1)")
        .bind(resource.as_uuid())
        .execute(&mut *rolled_back)
        .await
        .unwrap();
    jobs::enqueue(&mut rolled_back, intent).await.unwrap();
    rolled_back.rollback().await.unwrap();
    assert_eq!(
        count(&admin, "SELECT count(*) FROM convs.test_mutations").await,
        0
    );
    assert_eq!(count(&admin, "SELECT count(*) FROM convs.outbox").await, 0);
    let key = IdempotencyKey::new();
    let fp = sha256(b"canonical change");
    let Begin::Fresh(mut guard) = idempotency::begin(&api, account, key, fp).await.unwrap() else {
        panic!("expected fresh reservation")
    };
    sqlx::query("INSERT INTO convs.test_mutations VALUES($1,1)")
        .bind(resource.as_uuid())
        .execute(&mut **guard.transaction())
        .await
        .unwrap();
    let job = jobs::enqueue(guard.transaction(), intent).await.unwrap();
    let duplicate = jobs::enqueue(guard.transaction(), intent).await.unwrap();
    assert_eq!(job, duplicate);
    let concurrent_api = api.clone();
    let duplicate_request = tokio::spawn(async move {
        idempotency::begin(&concurrent_api, account, key, fp)
            .await
            .unwrap()
    });
    tokio::time::sleep(Duration::from_millis(80)).await;
    let outcome = Outcome {
        resource,
        revision: Revision::INITIAL,
    };
    assert_eq!(guard.commit(outcome).await.unwrap(), outcome);
    assert!(matches!(duplicate_request.await.unwrap(),Begin::Replay(result) if result==outcome));
    assert!(matches!(
        idempotency::begin(&api, account, key, sha256(b"different"))
            .await
            .unwrap(),
        Begin::Conflict
    ));
    let other = AccountId::new();
    let Begin::Fresh(dropped) = idempotency::begin(&api, other, key, fp).await.unwrap() else {
        panic!("account scope collision")
    };
    drop(dropped);
    assert_eq!(count(&admin, "SELECT count(*) FROM convs.outbox").await, 1);
    assert_eq!(
        count(&admin, "SELECT count(*) FROM convs.test_mutations").await,
        1
    );
    let (first, second) = tokio::join!(jobs::claim(&worker), jobs::claim(&worker));
    let (first, second) = (first.unwrap(), second.unwrap());
    assert_ne!(first.is_some(), second.is_some());
    let stale = first.or(second).unwrap();
    assert_eq!(stale.job, job);
    expire(&admin, job.as_uuid()).await;
    let replacement = jobs::claim(&worker).await.unwrap().unwrap();
    assert_eq!(replacement.job, job);
    assert_eq!(replacement.attempt, 2);
    assert!(!jobs::complete(&worker, stale).await.unwrap());
    assert!(!jobs::fail(&worker, stale).await.unwrap());
    assert!(jobs::complete(&worker, replacement).await.unwrap());
    assert!(!jobs::complete(&worker, replacement).await.unwrap());
    assert_eq!(state(&admin, job.as_uuid()).await, "delivered");
    assert_eq!(
        count(&admin, "SELECT count(*) FROM convs.delivery_receipts").await,
        1
    );
    let retry_job = insert_intent(
        &api,
        Intent {
            resource: ResourceId::new(),
            ..intent
        },
    )
    .await;
    for attempt in 1..=5 {
        let lease = jobs::claim(&worker).await.unwrap().unwrap();
        assert_eq!(lease.job, retry_job);
        assert_eq!(lease.attempt, attempt);
        assert!(jobs::fail(&worker, lease).await.unwrap());
        assert!(jobs::claim(&worker).await.unwrap().is_none());
        if attempt < 5 {
            assert_eq!(state(&admin, retry_job.as_uuid()).await, "pending");
            available(&admin, retry_job.as_uuid()).await;
        }
    }
    assert_eq!(state(&admin, retry_job.as_uuid()).await, "dead");
    let exhausted = insert_intent(
        &api,
        Intent {
            resource: ResourceId::new(),
            ..intent
        },
    )
    .await;
    for attempt in 1..=5 {
        let lease = jobs::claim(&worker).await.unwrap().unwrap();
        assert_eq!(lease.job, exhausted);
        assert_eq!(lease.attempt, attempt);
        if attempt < 5 {
            jobs::fail(&worker, lease).await.unwrap();
            available(&admin, exhausted.as_uuid()).await;
        } else {
            expire(&admin, exhausted.as_uuid()).await;
        }
    }
    assert!(jobs::claim(&worker).await.unwrap().is_none());
    assert_eq!(state(&admin, exhausted.as_uuid()).await, "dead");
    for query in [
        "SELECT * FROM convs.delivery_receipts",
        "UPDATE convs.outbox SET state='dead'",
        "CREATE TABLE convs.unauthorized(id int)",
        "SELECT * FROM public._sqlx_migrations",
    ] {
        assert!(
            sqlx::raw_sql(query).execute(api.pool()).await.is_err(),
            "API privilege exceeded"
        );
    }
    for query in [
        "SELECT * FROM convs.idempotency_records",
        "SELECT * FROM convs.test_mutations",
        "DELETE FROM convs.outbox",
        "UPDATE convs.outbox SET recipient_id=gen_random_uuid()",
        "INSERT INTO convs.outbox(id,recipient_id,resource_id,revision,kind) VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,'resource.changed.v1')",
    ] {
        assert!(
            sqlx::raw_sql(query).execute(worker.pool()).await.is_err(),
            "worker privilege exceeded"
        );
    }
    assert!(api.snapshot().acquisitions > 0 && worker.snapshot().acquisitions > 0);
    println!(
        "PASS: atomic rollback, racing idempotency, lease fencing, retry and expiry, one recipient receipt, role isolation"
    );
}

#[tokio::test]
#[ignore = "requires isolated fixture; harness kills this process after durable commit"]
async fn commit_and_wait_for_crash() {
    let (_admin, api, _worker) = setup().await;
    let account = AccountId::new();
    let resource = ResourceId::new();
    let mut tx = api.begin().await.unwrap();
    sqlx::query("INSERT INTO convs.test_mutations VALUES ($1,1)")
        .bind(resource.as_uuid())
        .execute(&mut *tx)
        .await
        .unwrap();
    let job = jobs::enqueue(
        &mut tx,
        Intent {
            recipient: account,
            resource,
            revision: Revision::INITIAL,
        },
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    println!("COMMITTED {job} {resource}");
    tokio::time::sleep(Duration::from_secs(60)).await;
    panic!("crash harness did not stop the fixture");
}
