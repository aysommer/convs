# Profiles and preferences

Each account has a stable identifier and a current handle. Former handles remain linked to the account that reserved them, so an old profile address still resolves to its owner. An account can reserve up to 20 distinct handles, including its initial handle. Restoring an existing alias does not consume another reservation. Reserved system names and aliases held by other accounts cannot be claimed.

A verified member can edit their display name, status, biography, city, birthday, education, work, interests and contacts. Birthdays use the ISO date format. Text limits are enforced by the API in UTF-8 bytes.

## Privacy

Guest access and directory inclusion are independent and disabled by default. Display names are visible to signed-in members by default; optional fields are private. The server projects fields according to the reader's permissions. It omits hidden and empty fields rather than sending them to the client for filtering. A guest receives a not-found response for a profile without guest access.

The owner may compare current and proposed field visibility as a guest, member or friend without saving a change. Friend-only fields require an accepted friendship. A private friend list can further restrict a field or collection. List previews simulate membership in the selected list; they do not grant actual access. Signed-in accounts blocked in either direction cannot read one another's profiles. Public guest access remains independent.

The application stores audience choices for portraits, friends, albums and posts, and contact permissions for writing, commenting, invitations, messages, tagging and calls. Profile fields and the friend list enforce these choices. The remaining services must apply their policies when enabled. See [Connections](connections.md).

## API

All paths below are relative to /api/v1. Own-profile and settings endpoints require a valid session. Mutations also require an allowed origin.

| Endpoint | Request or result |
| --- | --- |
| GET /profiles/{handle} | Stable ID, current handle and permitted fields |
| GET /me/profile | Complete own-profile record, privacy and revision |
| PATCH /me/profile | revision, handle, display_name, fields |
| GET /me/privacy | Complete own-profile record, privacy and revision |
| PATCH /me/privacy | revision, privacy |
| POST /me/privacy/preview | role, optional list and privacy; current and proposed projected profiles |
| GET /me/settings | revision and preferences |
| PATCH /me/settings | revision and preferences |

Profile and privacy updates share a revision. Preferences use a separate revision. A stale mutation returns a conflict rather than silently replacing a concurrent change. The editors show the saved version for comparison and preserve the draft until the owner discards it. A failed request does not confirm a save.

Account preferences contain the light, dark or system theme and message and social alert switches. Signed-in preferences are stored with the account; guest theme choices remain in browser storage. Alert delivery is not enabled. Account and session controls are available, Blocked accounts are managed in Connections. Personal-data actions await their service.
