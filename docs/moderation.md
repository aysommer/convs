# Moderation and support

Members can report a visible profile, send a private support request and appeal a sanction. Only selected, currently visible profile fields are eligible for a report. Preview the excerpts before submitting. The service rechecks visibility and content at submission; a changed excerpt requires a new preview. Each request accepts a client-generated idempotency key. Retrying the same payload returns the original case instead of creating duplicates.

Support lists only the signed-in member's cases and sanctions. Reporters see the case status, not reviewer notes or unrelated account information. Reviewers receive the submitted excerpts or the private support message after claiming a case, not access to a user's private profile. Selected evidence is retained with the case even if it is later removed from the profile. Do not send passwords, recovery codes or other secrets in support messages.

## Staff

A moderator can review reports and support requests, apply temporary profile restrictions and review eligible appeals. An operator can also suspend accounts, reverse sanctions, change host controls and inspect the audit log. Staff roles cannot be assigned through the HTTP API. The account must have a verified address and a confirmed two-factor authenticator before provisioning. Staff actions require recent authentication. Use Account to confirm identity again if the session is no longer recent.

On a trusted host, run the administrative commands using the same migration service credentials:

```sh
docker compose run --rm migrate staff-grant ACCOUNT_UUID moderator
docker compose run --rm migrate staff-grant ACCOUNT_UUID operator
docker compose run --rm migrate staff-revoke ACCOUNT_UUID
```

Replace `ACCOUNT_UUID` with the verified account identifier. Provisioning and revocation invalidate existing sessions and are recorded in the audit log. Revocation retains the privileged account's two-factor requirement. Ordinary members and the worker cannot change staff roles. Privileged and staff accounts cannot be sanctioned through the review API; access to these accounts must be managed separately by the host administrator.

## Decisions and appeals

Cases are ordered by urgency and age. Staff members cannot review reports they submitted or that target themselves. Claim a case to open submitted evidence; release it to return it to the queue. A report can be dismissed or resolved by a temporary sanction, with a reason and a duration from one hour to 30 days.

- Restriction prevents new profile edits, relationship writes and invitation creation. Existing permitted reads remain available.
- Profile hiding prevents other users and guests from opening the profile or reading its fields.
- Suspension combines profile hiding with restrictions on social reads and new social actions. Sign-in, security settings, privacy controls, support and safety cleanup remain available.

Restrictions expire without a separate job. Reversal ends the selected sanction but does not restore access blocked by another active sanction or by privacy settings. Rejected actions are not replayed. Each sanction may be appealed once; the original reviewer is excluded when another eligible reviewer exists. Only an operator may decide a suspension appeal. Appeal decisions include a member-visible reason; other staff notes remain private.

## Host controls

Operators can pause registration, disable new connections or profile edits, and configure pending-request, follow, daily report and daily support quotas. Existing permitted reads and safety cleanup are not disabled by these controls. The upload switch is stored now; the media service must enforce it when uploads become available. Host control updates use a revision check and are audited. Changes to limits do not remove existing relationships or cases.

The audit log records staff provisioning, host changes, case actions, decisions and reversals. The application cannot update or delete existing audit entries. The operator can view decision reasons; submitted evidence and private ticket bodies are not copied into the log.

## Upgrade and verification

Stop the old application and worker before applying migration 0007. The compatibility epoch increases to 3; old readers must not run against this schema. The native acceptance suite exercises real database roles, staff provisioning, host changes, evidence visibility, idempotency, sanctions, appeals and support. This release covers profile reports only. Each new resource type must integrate evidence selection, visibility and sanction enforcement before it is enabled.
