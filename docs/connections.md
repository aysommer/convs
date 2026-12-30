# Connections

A friendship occupies one row per unordered pair of accounts. Sending a request creates a pending row; a crossed request shows the existing incoming request rather than creating a second row. Only the recipient can accept or decline. The sender can cancel. Either friend can remove an accepted friendship. Removing friendship also removes both parties from the other party's private lists.

Following is independent. A request may explicitly include a follow. Neither a pending request nor following grants friend-only access. Declining a request does not remove a separate follow. Unfollowing does not remove an accepted friendship.

A block removes both directions of following, pending or accepted friendship, mute entries and friend-list membership in one transaction. No new request or follow is allowed while either direction is blocked. Unblocking restores nothing. Signed-in profile reads are also denied for blocked pairs. A public profile can still be viewed by a guest if its guest policy permits it. Muting preserves friendship and contact permissions; the future feed will apply the saved mute.

## Lists and visibility

Each account can create up to 50 named private lists. Friends can belong to multiple lists. Only the owner can read or edit list membership. A list rule uses a key such as `field:biography`, `field:friends` or `action:message` in the profile privacy object. Its value is an owned list ID, and the corresponding base audience must be private. Membership is checked against the current accepted friendship and block state on each read. Deleting a list narrows every referring rule to owner-only in the same transaction. Former members receive no access through a deleted list.

Connection queries return at most 50 people per page, sorted by permitted display name or handle. Names that are hidden from the reader are not matched by the search. Other members' friend and mutual-friend results require the list owner and the returned friend to permit that relationship to be seen. The first mutual-friend page reports the number of visible results, exact if the page contains all results or a lower bound if it has another page. No hidden relationship count is returned. Suggestions are limited to verified accounts opted into the directory whose names are visible to the reader; blocked, pending, already followed and dismissed accounts are excluded. Suggestions do not expose a contact graph or send requests.

Presence and online filtering are not enabled. Authentication activity is not a public presence signal. Public discovery, feed delivery and other interaction enforcement are separate services.

## API

These endpoints require a valid session. Mutations also require an allowed origin.

| Endpoint | Request or result |
| --- | --- |
| GET /api/v1/me/connections?kind=friends&q=&offset=0 | Own connections; kind can be friends, incoming, outgoing, followers, following, blocked, muted or recommendations |
| GET /api/v1/me/connections/{account_id} | Relationship state, following, muted and own-block status |
| POST /api/v1/me/connections/{account_id} | action; optional follow on request |
| GET /api/v1/connections/{account_id}?kind=mutual | Visible friends or mutual friends; q and offset supported |
| GET /api/v1/me/friend-lists | Owned list IDs and names |
| POST /api/v1/me/friend-lists | name |
| POST /api/v1/me/friend-lists/{list_id} | action: rename (name), delete, add (member), remove (member) |
| GET /api/v1/me/friend-lists/{list_id}/members | Visible list members; q and offset supported |

Connection actions are request, accept, decline, cancel, remove, follow, unfollow, block, unblock, mute, unmute and dismiss. Mutations lock accounts in stable identifier order, recheck the session and commit the relationship changes together. Requests and follows are bounded per actor (200 pending outbound requests and 5,000 follows); the service also applies request rate limits. Pagination uses bounded offsets. Large-scale query performance must be measured before a public deployment.

## Upgrade

Stop all running API and worker processes before applying the connection migration. It raises the compatibility epoch because older readers do not enforce blocking or friend-list policies. Do not start an old binary against the upgraded database. Rehearse a backup restore separately; do not remove the migration or rewrite acknowledged social data.
