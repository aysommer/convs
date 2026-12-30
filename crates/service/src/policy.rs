use convs_core::ids::{AccountId, ResourceId, Revision, SessionId};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Viewer {
    Anonymous,
    Member {
        account: AccountId,
        scope: SessionId,
        policy_revision: Revision,
    },
}
impl Viewer {
    pub fn account(self) -> Option<AccountId> {
        match self {
            Self::Anonymous => None,
            Self::Member { account, .. } => Some(account),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Visibility {
    Unconfigured,
    Private,
    Public,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Read,
    Edit,
    Remove,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Decision {
    Allowed,
    Concealed,
    Denied,
}

/// Generic policy input. A feature must explicitly provide its own audience and owner.
#[derive(Clone, Debug)]
pub struct Resource {
    pub id: ResourceId,
    pub owner: AccountId,
    pub revision: Revision,
    pub visibility: Visibility,
    pub title: String,
    pub owner_note: String,
}

pub fn decide(viewer: Viewer, action: Action, resource: &Resource) -> Decision {
    if resource.visibility == Visibility::Unconfigured {
        return Decision::Concealed;
    }
    let owner = viewer.account() == Some(resource.owner);
    if !owner && resource.visibility != Visibility::Public {
        return Decision::Concealed;
    }
    match action {
        Action::Read => Decision::Allowed,
        Action::Edit | Action::Remove if owner => Decision::Allowed,
        _ => Decision::Denied,
    }
}

#[derive(Debug, Serialize)]
pub struct Projection {
    pub id: ResourceId,
    pub revision: Revision,
    pub title: String,
    pub actions: Vec<Action>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_note: Option<String>,
}

pub fn project(viewer: Viewer, resource: &Resource) -> Option<Projection> {
    if decide(viewer, Action::Read, resource) != Decision::Allowed {
        return None;
    }
    let actions = [Action::Read, Action::Edit, Action::Remove]
        .into_iter()
        .filter(|a| decide(viewer, *a, resource) == Decision::Allowed)
        .collect();
    Some(Projection {
        id: resource.id,
        revision: resource.revision,
        title: resource.title.clone(),
        actions,
        owner_note: (viewer.account() == Some(resource.owner)).then(|| resource.owner_note.clone()),
    })
}

/// Reference policy projection for already bounded fixture collections. Product repositories
/// must apply the same authorization predicate in SQL before pagination and counts.
pub fn visible_page(
    viewer: Viewer,
    rows: &[Resource],
    after: Option<ResourceId>,
    limit: usize,
) -> Vec<Projection> {
    let mut visible: Vec<_> = rows
        .iter()
        .filter(|r| after.is_none_or(|id| r.id > id))
        .filter_map(|r| project(viewer, r))
        .collect();
    visible.sort_unstable_by_key(|r| r.id);
    visible.truncate(limit.clamp(1, 50));
    visible
}

#[cfg(test)]
mod tests {
    use super::*;
    fn member(account: AccountId) -> Viewer {
        Viewer::Member {
            account,
            scope: SessionId::new(),
            policy_revision: Revision::INITIAL,
        }
    }
    #[test]
    fn private_fields_and_objects_are_concealed_before_pagination() {
        let a = AccountId::new();
        let b = AccountId::new();
        let a_view = member(a);
        let b_view = member(b);
        let rows = [
            Resource {
                id: ResourceId::new(),
                owner: a,
                revision: Revision::INITIAL,
                visibility: Visibility::Private,
                title: "A private".into(),
                owner_note: "A secret".into(),
            },
            Resource {
                id: ResourceId::new(),
                owner: b,
                revision: Revision::INITIAL,
                visibility: Visibility::Private,
                title: "B private".into(),
                owner_note: "B secret".into(),
            },
            Resource {
                id: ResourceId::new(),
                owner: a,
                revision: Revision::INITIAL,
                visibility: Visibility::Public,
                title: "Public".into(),
                owner_note: "A private note".into(),
            },
        ];
        assert!(project(b_view, &rows[0]).is_none());
        assert!(project(a_view, &rows[1]).is_none());
        assert!(project(Viewer::Anonymous, &rows[0]).is_none());
        let page = serde_json::to_string(&visible_page(b_view, &rows, None, 50)).unwrap();
        assert!(!page.contains("A private"));
        assert!(!page.contains("A secret"));
        assert!(page.contains("B private"));
        assert!(page.contains("Public"));
        let other = serde_json::to_value(project(b_view, &rows[2]).unwrap()).unwrap();
        assert!(other.get("owner_note").is_none());
        assert_eq!(decide(b_view, Action::Edit, &rows[2]), Decision::Denied);
        assert_eq!(decide(b_view, Action::Edit, &rows[0]), Decision::Concealed);
    }
    #[test]
    fn unspecified_policy_denies_even_owner() {
        let owner = AccountId::new();
        let resource = Resource {
            id: ResourceId::new(),
            owner,
            revision: Revision::INITIAL,
            visibility: Visibility::Unconfigured,
            title: "x".into(),
            owner_note: "y".into(),
        };
        assert!(project(member(owner), &resource).is_none());
    }
}
