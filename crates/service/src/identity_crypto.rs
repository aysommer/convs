use crate::http::Code;
use argon2::{
    Algorithm, Argon2, Params, PasswordHash, PasswordHasher, PasswordVerifier, Version,
    password_hash::SaltString,
};
use chacha20poly1305::{
    ChaCha20Poly1305, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use data_encoding::{BASE32_NOPAD, HEXLOWER};
use hmac::Hmac;
use sha1::Sha1;
use std::sync::Arc;
use subtle::ConstantTimeEq;
use tokio::sync::Semaphore;

pub type Result<T> = std::result::Result<T, Code>;
pub fn random<const N: usize>() -> Result<[u8; N]> {
    let mut value = [0; N];
    getrandom::fill(&mut value).map_err(|_| Code::Unavailable)?;
    Ok(value)
}
pub fn token() -> Result<String> {
    Ok(HEXLOWER.encode(&random::<32>()?))
}
pub fn digest(value: &str) -> Result<Vec<u8>> {
    if value.len() != 64 || HEXLOWER.decode(value.as_bytes()).is_err() {
        return Err(Code::InvalidValue);
    }
    Ok(crate::request::sha256(value.as_bytes()).to_vec())
}
pub fn password_ok(value: &str) -> bool {
    value.chars().count() >= 12 && value.len() <= 512 && !value.contains('\0')
}
fn argon() -> Argon2<'static> {
    Argon2::new(
        Algorithm::Argon2id,
        Version::V0x13,
        Params::new(32 * 1024, 3, 1, None).expect("fixed parameters"),
    )
}
fn hash_sync(value: &str) -> Result<String> {
    let salt = SaltString::encode_b64(&random::<16>()?).map_err(|_| Code::Unavailable)?;
    argon()
        .hash_password(value.as_bytes(), &salt)
        .map(|p| p.to_string())
        .map_err(|_| Code::Unavailable)
}
#[derive(Clone)]
pub struct Passwords {
    permits: Arc<Semaphore>,
    dummy: Arc<String>,
}
impl Passwords {
    pub async fn new() -> Result<Self> {
        let v = token()?;
        let dummy = tokio::task::spawn_blocking(move || hash_sync(&v))
            .await
            .map_err(|_| Code::Unavailable)??;
        Ok(Self {
            permits: Arc::new(Semaphore::new(2)),
            dummy: Arc::new(dummy),
        })
    }
    pub async fn hash(&self, value: String) -> Result<String> {
        if !password_ok(&value) {
            return Err(Code::InvalidValue);
        }
        let permit = self
            .permits
            .clone()
            .try_acquire_owned()
            .map_err(|_| Code::Throttled)?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            hash_sync(&value)
        })
        .await
        .map_err(|_| Code::Unavailable)?
    }
    pub async fn verify(&self, value: String, hash: Option<String>) -> Result<bool> {
        if value.len() > 512 {
            return Err(Code::InvalidValue);
        }
        let permit = self
            .permits
            .clone()
            .try_acquire_owned()
            .map_err(|_| Code::Throttled)?;
        let known = hash.is_some();
        let hash = hash.unwrap_or_else(|| self.dummy.as_ref().clone());
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let parsed = PasswordHash::new(&hash).map_err(|_| Code::Unavailable)?;
            Ok(argon().verify_password(value.as_bytes(), &parsed).is_ok() && known)
        })
        .await
        .map_err(|_| Code::Unavailable)?
    }
}

#[derive(Clone)]
pub struct Vault(Arc<ChaCha20Poly1305>);
impl Vault {
    pub fn from_hex(key: &str) -> Result<Self> {
        let bytes = HEXLOWER
            .decode(key.as_bytes())
            .map_err(|_| Code::Unavailable)?;
        Ok(Self(Arc::new(
            ChaCha20Poly1305::new_from_slice(&bytes).map_err(|_| Code::Unavailable)?,
        )))
    }
    pub fn seal(&self, aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>> {
        let nonce = random::<12>()?;
        let ciphertext = self
            .0
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: plaintext,
                    aad,
                },
            )
            .map_err(|_| Code::Unavailable)?;
        Ok([nonce.as_slice(), &ciphertext].concat())
    }
    pub fn open(&self, aad: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>> {
        if ciphertext.len() < 28 {
            return Err(Code::Unavailable);
        }
        self.0
            .decrypt(
                Nonce::from_slice(&ciphertext[..12]),
                Payload {
                    msg: &ciphertext[12..],
                    aad,
                },
            )
            .map_err(|_| Code::Unavailable)
    }
}
pub fn factor_seed() -> Result<([u8; 20], String)> {
    let seed = random::<20>()?;
    Ok((seed, BASE32_NOPAD.encode(&seed)))
}
fn totp(seed: &[u8], step: u64) -> Result<String> {
    use hmac::Mac;
    let mut mac =
        <Hmac<Sha1> as hmac::KeyInit>::new_from_slice(seed).map_err(|_| Code::Unavailable)?;
    mac.update(&step.to_be_bytes());
    let bytes = mac.finalize().into_bytes();
    let offset = (bytes[19] & 15) as usize;
    let n = u32::from_be_bytes(
        bytes[offset..offset + 4]
            .try_into()
            .map_err(|_| Code::Unavailable)?,
    ) & 0x7fff_ffff;
    Ok(format!("{:06}", n % 1_000_000))
}
pub fn factor_step(seed: &[u8], code: &str, now: u64, previous: i64) -> Result<Option<i64>> {
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(None);
    }
    let step = now / 30;
    let mut matched = None;
    for candidate in [step.saturating_sub(1), step, step.saturating_add(1)] {
        if candidate as i64 > previous
            && bool::from(totp(seed, candidate)?.as_bytes().ct_eq(code.as_bytes()))
        {
            matched = Some(candidate as i64);
        }
    }
    Ok(matched)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn factor_rfc_vector_and_replay() {
        let seed = b"12345678901234567890";
        assert_eq!(totp(seed, 1).unwrap(), "287082");
        assert_eq!(factor_step(seed, "287082", 59, -1).unwrap(), Some(1));
        assert_eq!(factor_step(seed, "287082", 59, 1).unwrap(), None);
    }
    #[test]
    fn encrypted_payload_is_bound_to_context() {
        let vault = Vault::from_hex(&"12".repeat(32)).unwrap();
        let mut sealed = vault.seal(b"a", b"secret").unwrap();
        assert_eq!(vault.open(b"a", &sealed).unwrap(), b"secret");
        assert!(vault.open(b"b", &sealed).is_err());
        sealed[15] ^= 1;
        assert!(vault.open(b"a", &sealed).is_err());
    }
}
