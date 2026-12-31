# Data and delivery

## Database access

`convs_migrator` applies embedded migrations and provisions roles. The API uses `convs_runtime`; the worker uses `convs_worker`. Each has a separate credential, and only the migration process can provision permissions. The API pool is capped at eight connections and the worker and migration pools at two each. Database timeouts are bounded. The local gateway is the only externally published service.

Migrations are append-only. A compatible change adds tables or columns without invalidating old readers. The foundation marker is a compatibility epoch, not the migration count. The current reader also checks the delivery schema. Stop all API and worker processes before applying migrations. Deploy new migrations before starting the matching application. The moderation migration raises the compatibility epoch to 3: old servers do not enforce the host controls and sanctions and must not run against this schema. If a reader rollback is needed, stop the new applications and start the previous compatible readers without rerunning the old migration process. An older migrator must reject an unknown migration history. For incompatible changes, restore a tested backup in isolation instead of rewriting history.

The native acceptance runner uses a cold copy of a cleanly stopped disposable database and boots the copy on another port. It is not a production backup procedure. Production requires encrypted backups, key separation, continuous log archiving, media snapshots and tested erasure replay before restored data is exposed.

## Identifiers and changes

Typed non-nil UUIDs distinguish accounts, resources, jobs, leases, request keys and session scopes. Revisions start at one and increase without wrapping. Use the expected revision in a write predicate and return a conflict rather than silently overwriting a changed resource.

Use `idempotency::begin` only after authorizing a mutation. Compute the fingerprint from validated canonical values and the operation, never from a client-supplied digest. A fresh guard owns the transaction; perform the mutation and enqueue its invalidation using that transaction, then commit the canonical resource ID and revision. Dropping the guard rolls back. A replay returns the stored outcome only after current access has been checked again. A key with different values is a conflict. An account's key is independent of every other account. Retention and quotas must be decided before exposing mutating product routes.

## Queue

`jobs::enqueue` takes the mutation's open transaction. A unique recipient/resource/revision/kind tuple deduplicates repeated intents. Workers select due or expired rows with bounded leases and row locks that skip work already claimed. Every claim generates a unique fencing token. A completion or retry must present the current, unexpired lease. A job receives at most five attempts, with bounded exponential delay after transient failures. An expired final lease becomes dead. Terminal jobs are kept for inspection until a retention policy is defined.

Completion records a content-free internal receipt and acknowledges the job in the same transaction. The database enforces a unique receipt identity; recipient and resource are derived from the referenced outbox row rather than duplicated. The receipt is an invalidation, not an access grant, notification text, email or message. No recipient-facing transport is enabled. Future dispatch must re-evaluate access, and any external transport must implement its own durable recipient idempotency; an internal receipt alone does not provide exactly-once external delivery.

Worker summaries report processed jobs, errors, oldest pending age and pool acquisition statistics without resource IDs or payloads.

## Request boundaries

The shared policy denies unconfigured resources, conceals private objects from other viewers, and projects fields and allowed actions separately. Product repositories must enforce the same policy in queries before pagination, counts and snippets. The bounded in-memory collection helper is a reference implementation, not a substitute for database filtering.

Errors have a stable code and request ID, with only known field names. Signed cursors bind the viewer, session scope, policy revision, route and filter fingerprint and expire after 15 minutes. Full viewer identity is not included in the cursor payload. The current session directory denies all presented tokens until account authentication is implemented. Unsafe methods require an exact local origin. The application returns `no-store` responses, applies bounded global and actor rate limits and emits aggregate request logs without credentials or raw paths. The local rate limiter is process-local; a deployment with multiple replicas needs shared rate controls.
