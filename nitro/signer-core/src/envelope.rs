//! Version 1 envelope format shared with the Node envelope provider.
use aes_gcm::{
    aead::{rand_core::RngCore, AeadInPlace, KeyInit, OsRng},
    Aes256Gcm, Nonce, Tag,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Envelope {
    pub version: u32,
    pub algorithm: String,
    pub ciphertext: String,
    pub iv: String,
    pub auth_tag: String,
    pub wrapped_key: String,
    pub key_version: u64,
}

#[derive(Debug)]
pub struct EnvelopeError;
impl std::fmt::Display for EnvelopeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("encrypted envelope operation failed")
    }
}
impl std::error::Error for EnvelopeError {}

pub trait KeyProvider {
    fn wrap(&self, key: &[u8; 32]) -> Result<String, EnvelopeError>;
    fn unwrap(&self, wrapped: &str) -> Result<Zeroizing<[u8; 32]>, EnvelopeError>;
}

pub fn key_version(wrapped: &str) -> Result<u64, EnvelopeError> {
    let parts: Vec<_> = wrapped.split(':').collect();
    if parts.len() != 3
        || parts[0] != "vault"
        || !parts[1].starts_with('v')
        || parts[2].is_empty()
        || parts[2].len() > 4096
        || !parts[2]
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
    {
        return Err(EnvelopeError);
    }
    let decoded = STANDARD.decode(parts[2]).map_err(|_| EnvelopeError)?;
    if STANDARD.encode(&decoded) != parts[2] {
        return Err(EnvelopeError);
    }
    let version: u64 = parts[1][1..].parse().map_err(|_| EnvelopeError)?;
    if version == 0 || version > 9_007_199_254_740_991 || parts[1] != format!("v{version}") {
        return Err(EnvelopeError);
    }
    Ok(version)
}

pub fn wallet_aad(tenant: &str, wallet: &str, network: &str) -> Result<String, EnvelopeError> {
    for id in [tenant, wallet] {
        if id.is_empty()
            || id.len() > 19
            || id.starts_with('0')
            || !id.bytes().all(|b| b.is_ascii_digit())
        {
            return Err(EnvelopeError);
        }
    }
    if !["devnet", "testnet", "mainnet-beta"].contains(&network) {
        return Err(EnvelopeError);
    }
    Ok(format!(
        "blackchin:tenant:{tenant}:hd-wallet:{wallet}:network:{network}:purpose:mnemonic:v1"
    ))
}

fn check_aad(aad: &str) -> Result<(), EnvelopeError> {
    if aad.is_empty() || aad.len() > 1024 {
        return Err(EnvelopeError);
    }
    Ok(())
}

pub fn encrypt(
    provider: &impl KeyProvider,
    plaintext: &[u8],
    aad: &str,
) -> Result<Envelope, EnvelopeError> {
    check_aad(aad)?;
    if plaintext.is_empty() || plaintext.len() > 65536 {
        return Err(EnvelopeError);
    }
    let mut key = Zeroizing::new([0u8; 32]);
    OsRng
        .try_fill_bytes(key.as_mut())
        .map_err(|_| EnvelopeError)?;
    let mut iv = [0u8; 12];
    OsRng.try_fill_bytes(&mut iv).map_err(|_| EnvelopeError)?;
    let cipher = Aes256Gcm::new_from_slice(key.as_ref()).map_err(|_| EnvelopeError)?;
    let mut buffer = Zeroizing::new(plaintext.to_vec());
    let tag = cipher
        .encrypt_in_place_detached(Nonce::from_slice(&iv), aad.as_bytes(), &mut buffer)
        .map_err(|_| EnvelopeError)?;
    let wrapped = provider.wrap(&key)?;
    Ok(Envelope {
        version: 1,
        algorithm: "aes-256-gcm".into(),
        ciphertext: hex::encode(&buffer),
        iv: hex::encode(iv),
        auth_tag: hex::encode(tag),
        key_version: key_version(&wrapped)?,
        wrapped_key: wrapped,
    })
}

pub fn decrypt(
    provider: &impl KeyProvider,
    envelope: &Envelope,
    aad: &str,
) -> Result<Zeroizing<Vec<u8>>, EnvelopeError> {
    check_aad(aad)?;
    if envelope.version != 1
        || envelope.algorithm != "aes-256-gcm"
        || envelope.iv.len() != 24
        || envelope.auth_tag.len() != 32
        || envelope.ciphertext.is_empty()
        || envelope.ciphertext.len() > 131072
        || envelope.key_version != key_version(&envelope.wrapped_key)?
    {
        return Err(EnvelopeError);
    }
    let iv = hex::decode(&envelope.iv).map_err(|_| EnvelopeError)?;
    let tag = hex::decode(&envelope.auth_tag).map_err(|_| EnvelopeError)?;
    let mut plaintext =
        Zeroizing::new(hex::decode(&envelope.ciphertext).map_err(|_| EnvelopeError)?);
    let key = provider.unwrap(&envelope.wrapped_key)?;
    let cipher = Aes256Gcm::new_from_slice(key.as_ref()).map_err(|_| EnvelopeError)?;
    cipher
        .decrypt_in_place_detached(
            Nonce::from_slice(&iv),
            aad.as_bytes(),
            &mut plaintext,
            Tag::from_slice(&tag),
        )
        .map_err(|_| EnvelopeError)?;
    Ok(plaintext)
}

#[cfg(test)]
mod tests {
    use super::*;
    struct TestProvider;
    impl KeyProvider for TestProvider {
        fn wrap(&self, _: &[u8; 32]) -> Result<String, EnvelopeError> {
            Err(EnvelopeError)
        }
        fn unwrap(&self, _: &str) -> Result<Zeroizing<[u8; 32]>, EnvelopeError> {
            Ok(Zeroizing::new([7; 32]))
        }
    }
    #[test]
    fn node_fixture_decrypts_and_rejects_tampering() {
        let mut envelope: Envelope =
            serde_json::from_str(include_str!("../test-vectors/node-envelope.json")).unwrap();
        let aad = wallet_aad("42", "7", "devnet").unwrap();
        assert_eq!(
            decrypt(&TestProvider, &envelope, &aad).unwrap().as_slice(),
            b"cross-language-test-data"
        );
        assert!(decrypt(
            &TestProvider,
            &envelope,
            &wallet_aad("43", "7", "devnet").unwrap()
        )
        .is_err());
        envelope.auth_tag.replace_range(0..2, "00");
        assert!(decrypt(&TestProvider, &envelope, &aad).is_err());
        envelope.iv = "00".into();
        assert!(decrypt(&TestProvider, &envelope, &aad).is_err());
    }
    #[test]
    fn rejects_ambiguous_identity_and_key_versions() {
        assert!(wallet_aad("42:7", "7", "devnet").is_err());
        assert!(wallet_aad("042", "7", "devnet").is_err());
        assert!(key_version("vault:v01:AA==").is_err());
        assert!(key_version("vault:v0:AA==").is_err());
    }
}
