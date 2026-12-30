# Accounts and sessions

The development service supports open, invitation-only and closed registration. Set `CONVS_REGISTRATION_MODE` to `open`, `invite-only` or `closed` before starting the API. Start an instance in open mode to create its first verified account, then switch to invitation-only if desired. Closed mode does not disable recovery. There are no default accounts or privileged credentials.

The API requires a verified address to issue a session. One-time confirmation and recovery codes are entered in the application, not placed in URLs. A password has at least 12 characters and at most 512 UTF-8 bytes. Passwords are stored as salted Argon2id hashes (32 MiB, three iterations, one lane). Two concurrent hash operations are allowed per API process; other requests receive a retry response.

Session cookies are host-only, Secure, HttpOnly, SameSite=Strict, and valid for seven days. The local browser must support Secure cookies on loopback. Account changes and session endpoints check server-side session state. Sensitive changes require authentication within ten minutes; reauthentication issues a replacement session. Resetting the password does not remove an existing second factor. A verified account can enroll a time-based authenticator and receives ten single-use recovery codes. A privileged account without an enrolled factor cannot sign in, and a privileged account cannot disable its second factor.

## API

All endpoints are under `/api/v1`. POST requests accept JSON and require an allowed origin.

| Endpoint | Request or result |
| --- | --- |
| GET /registration | Registration mode |
| POST /accounts | email, handle, display_name, password, optional invitation; 202 |
| POST /verifications | token; 204 |
| POST /verifications/resend | email; 202 |
| POST /sessions | identity, password; 204 or factor_required with short-lived challenge |
| POST /sessions/factor | token, code; 204 |
| GET /sessions | Current and other active sessions |
| DELETE /sessions/{id} | Revoke own session; 204 |
| POST /sessions/logout-all | Revoke all own sessions; 204 |
| POST /sessions/reauth | password, optional factor; rotates session |
| POST /recovery | email; 202 |
| POST /recovery/complete | token, password; 204 |
| GET /security | Own email and factor state |
| POST /credentials/password | password; 204 and new session |
| POST /credentials/email | email; 202 |
| POST /credentials/email/confirm | token; 204 and new session |
| POST /factors/enrollment | Time-based authenticator seed |
| POST /factors/confirm | code; recovery codes and new session |
| POST /factors/disable | code; 204 and new session |
| GET /invitations | Own invitation statuses |
| POST /invitations | One-time invitation token |
| DELETE /invitations/{id} | Revoke own unused invitation; 204 |

## Development email

Mail is queued transactionally, encrypted with a dedicated key, and delivered by the worker to the isolated local SMTP sink. The worker does not need access to account credentials or the authenticator encryption key. The API has no SMTP network. Mail delivery may retry; a duplicate message does not create another valid proof. Delivered or exhausted queue payloads are cleared. Retain the factor and mail keys with database backups. Losing the factor key makes enrolled authenticators unusable.

By default the mail sink does not publish an interface. During local testing only, a developer may add a separate Compose override mapping the sink's HTTP port 8025 to a loopback port, then remove that override after testing. Never expose the sink publicly or send real mail. Use synthetic addresses during testing.

This is a development configuration, not a production deployment. TLS at the public edge, production mail delivery, durable multi-instance rate limiting, key rotation, retention cleanup, and live-channel invalidation require further implementation and deployment validation.
