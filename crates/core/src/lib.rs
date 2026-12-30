#![forbid(unsafe_code)]

use std::{
    env, fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

pub const DATABASE_NAME: &str = "convs";
pub const ADMIN_ROLE: &str = "convs_migrator";
pub const RUNTIME_ROLE: &str = "convs_runtime";
pub const SCHEMA_VERSION: i32 = 2; // Compatibility epoch. Additive migrations preserve it.
pub const WORKER_ROLE: &str = "convs_worker";
pub mod ids;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Mode {
    Development,
}

impl Mode {
    pub fn from_env() -> io::Result<Self> {
        Self::parse(&env::var("CONVS_MODE").unwrap_or_default())
    }

    pub fn parse(value: &str) -> io::Result<Self> {
        match value {
            "development" => Ok(Self::Development),
            _ => Err(invalid(
                "CONVS_MODE must be development; public deployment is not configured",
            )),
        }
    }
}

pub struct Settings {
    pub host: String,
    pub port: u16,
    pub secret: PathBuf,
    pub media: Option<PathBuf>,
}

impl Settings {
    pub fn from_env(require_media: bool) -> io::Result<Self> {
        Mode::from_env()?;
        let host = env::var("CONVS_DB_HOST").map_err(|_| invalid("CONVS_DB_HOST is required"))?;
        if host.is_empty()
            || host.len() > 253
            || !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
        {
            return Err(invalid("invalid database hostname"));
        }
        let port = env::var("CONVS_DB_PORT")
            .unwrap_or_else(|_| "5432".into())
            .parse::<u16>()
            .ok()
            .filter(|value| *value != 0)
            .ok_or_else(|| invalid("invalid database port"))?;
        let secret = path_from_env("CONVS_DB_PASSWORD_FILE")?;
        let media = if require_media {
            Some(path_from_env("CONVS_MEDIA_DIR")?)
        } else {
            None
        };
        Ok(Self {
            host,
            port,
            secret,
            media,
        })
    }
}

pub fn path_from_env(name: &str) -> io::Result<PathBuf> {
    let path = env::var_os(name)
        .map(PathBuf::from)
        .ok_or_else(|| invalid("required path is missing"))?;
    if !path.is_absolute() {
        return Err(invalid("configured paths must be absolute"));
    }
    Ok(path)
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

pub fn generate_secret() -> io::Result<String> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|_| io::Error::other("secure random source unavailable"))?;
    Ok(bytes.iter().map(|value| format!("{value:02x}")).collect())
}

pub fn valid_secret(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && value.as_bytes().windows(2).any(|pair| pair[0] != pair[1])
}

pub fn read_secret(path: &Path) -> io::Result<String> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.file_type().is_file() || meta.len() != 64 {
        return Err(invalid("invalid secret file"));
    }
    let mut value = String::new();
    fs::File::open(path)?.take(65).read_to_string(&mut value)?;
    if !valid_secret(&value) {
        return Err(invalid("invalid secret value"));
    }
    Ok(value)
}

/// Publish the completed file atomically so a restart never consumes a partial secret.
#[cfg(unix)]
pub fn ensure_secret(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(_) => return read_secret(path).map(|_| ()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let value = generate_secret()?;
    let directory = path
        .parent()
        .ok_or_else(|| invalid("secret has no parent"))?;
    let temporary = directory.join(format!(".{}", generate_secret()?));
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temporary)?;
        file.write_all(value.as_bytes())?;
        file.set_permissions(fs::Permissions::from_mode(0o444))?;
        file.sync_all()?;

        // A hard link publishes exactly one complete value even when initializers overlap.
        match fs::hard_link(&temporary, path) {
            Ok(()) => fs::File::open(directory)?.sync_all(),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                read_secret(path).map(|_| ())
            }
            Err(error) => Err(error),
        }
    })();
    let _ = fs::remove_file(temporary);
    result
}

#[cfg(not(unix))]
pub fn ensure_secret(_path: &Path) -> io::Result<()> {
    Err(io::Error::other(
        "initialize secrets inside the Linux container",
    ))
}

pub fn verify_media_directory(path: &Path) -> io::Result<()> {
    if !fs::metadata(path)?.is_dir() {
        return Err(invalid("media path is not a directory"));
    }
    let probe = path.join(format!(".probe-{}", generate_secret()?));
    let file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&probe)?;
    drop(file);
    fs::remove_file(probe)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn production_and_missing_mode_are_rejected() {
        assert_eq!(Mode::parse("development").unwrap(), Mode::Development);
        assert!(Mode::parse("production").is_err());
        assert!(Mode::parse("").is_err());
    }

    #[test]
    fn secrets_are_random_hex_with_required_length() {
        let a = generate_secret().unwrap();
        let b = generate_secret().unwrap();
        assert!(valid_secret(&a));
        assert!(valid_secret(&b));
        assert_ne!(a, b);
        assert!(!valid_secret(&"0".repeat(64)));
        assert!(!valid_secret("password"));
        assert!(!valid_secret(&"G".repeat(64)));
    }

    #[cfg(unix)]
    #[test]
    fn repeated_bootstrap_preserves_existing_secret_and_rejects_malformed_file() {
        let directory = env::temp_dir().join(format!("convs-test-{}", generate_secret().unwrap()));
        fs::create_dir(&directory).unwrap();
        let path = directory.join("password");
        ensure_secret(&path).unwrap();
        let original = read_secret(&path).unwrap();
        ensure_secret(&path).unwrap();
        assert_eq!(read_secret(&path).unwrap(), original);
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o444
        );
        let invalid_path = directory.join("invalid");
        fs::write(&invalid_path, "invalid").unwrap();
        assert!(ensure_secret(&invalid_path).is_err());
        let link = directory.join("symlink");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(read_secret(&link).is_err());
        fs::remove_dir_all(directory).unwrap();
    }
}
