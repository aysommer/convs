use serde::{Deserialize, Serialize};
use std::{fmt, str::FromStr};
use uuid::Uuid;

macro_rules! id {
    ($name:ident) => {
        #[derive(
            Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize, Deserialize,
        )]
        #[serde(try_from = "Uuid", into = "Uuid")]
        pub struct $name(Uuid);
        impl $name {
            pub fn new() -> Self {
                Self(Uuid::new_v4())
            }
            pub fn as_uuid(self) -> Uuid {
                self.0
            }
        }
        impl Default for $name {
            fn default() -> Self {
                Self::new()
            }
        }
        impl TryFrom<Uuid> for $name {
            type Error = InvalidId;
            fn try_from(value: Uuid) -> Result<Self, Self::Error> {
                if value.is_nil() {
                    Err(InvalidId)
                } else {
                    Ok(Self(value))
                }
            }
        }
        impl From<$name> for Uuid {
            fn from(value: $name) -> Self {
                value.0
            }
        }
        impl FromStr for $name {
            type Err = InvalidId;
            fn from_str(value: &str) -> Result<Self, Self::Err> {
                if value.len() != 36 {
                    return Err(InvalidId);
                }
                let parsed = Uuid::parse_str(value).map_err(|_| InvalidId)?;
                if parsed.hyphenated().to_string() != value {
                    return Err(InvalidId);
                }
                Self::try_from(parsed)
            }
        }
        impl fmt::Display for $name {
            fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.0.fmt(out)
            }
        }
    };
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InvalidId;
impl fmt::Display for InvalidId {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str("invalid identifier")
    }
}
impl std::error::Error for InvalidId {}

id!(AccountId);
id!(ResourceId);
id!(JobId);
id!(LeaseId);
id!(RequestId);
id!(IdempotencyKey);
id!(SessionId);

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash, Serialize, Deserialize)]
#[serde(try_from = "i64", into = "i64")]
pub struct Revision(i64);
impl Revision {
    pub const INITIAL: Self = Self(1);
    pub fn get(self) -> i64 {
        self.0
    }
    pub fn next(self) -> Option<Self> {
        self.0.checked_add(1).map(Self)
    }
}
impl TryFrom<i64> for Revision {
    type Error = InvalidId;
    fn try_from(value: i64) -> Result<Self, Self::Error> {
        if value > 0 {
            Ok(Self(value))
        } else {
            Err(InvalidId)
        }
    }
}
impl From<Revision> for i64 {
    fn from(value: Revision) -> Self {
        value.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ids_are_opaque_canonical_non_nil_values() {
        let id = AccountId::new();
        assert_eq!(id.to_string().parse::<AccountId>().unwrap(), id);
        assert!(
            "00000000-0000-0000-0000-000000000000"
                .parse::<AccountId>()
                .is_err()
        );
        assert!(
            id.to_string().to_uppercase().parse::<AccountId>().is_err()
                || id.to_string().to_uppercase() == id.to_string()
        );
        assert!("not-an-id".parse::<AccountId>().is_err());
    }
    #[test]
    fn revisions_are_positive_and_cannot_wrap() {
        assert_eq!(Revision::INITIAL.next().unwrap().get(), 2);
        assert!(Revision::try_from(0).is_err());
        assert!(Revision::try_from(-1).is_err());
        assert!(Revision::try_from(i64::MAX).unwrap().next().is_none());
    }
}
