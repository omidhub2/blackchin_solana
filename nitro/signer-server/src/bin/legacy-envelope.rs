//! Explicit offline legacy HD validation and envelope conversion.
//! This binary never connects to an application or signer database.
use blackchin_signer_core::{
    derive_solana_public_key,
    envelope::{self, Envelope, EnvelopeError, KeyProvider},
    vault::VaultTransit,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::OpenOptionsExt,
    path::Path,
};
use zeroize::{Zeroize, Zeroizing};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Child {
    account_index: u32,
    public_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Snapshot {
    tenant_id: String,
    hd_wallet_id: String,
    network: String,
    key_version: u32,
    ciphertext: String,
    iv: String,
    auth_tag: String,
    children: Vec<Child>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyKeys {
    versions: BTreeMap<String, String>,
}
impl Drop for LegacyKeys {
    fn drop(&mut self) {
        for value in self.versions.values_mut() {
            value.zeroize();
        }
    }
}

struct LegacyProvider {
    key: Zeroizing<[u8; 32]>,
}
impl KeyProvider for LegacyProvider {
    fn wrap(&self, _: &[u8; 32]) -> std::result::Result<String, EnvelopeError> {
        Err(EnvelopeError)
    }
    fn unwrap(&self, wrapped: &str) -> std::result::Result<Zeroizing<[u8; 32]>, EnvelopeError> {
        if wrapped != "vault:v1:AA==" {
            return Err(EnvelopeError);
        }
        Ok(self.key.clone())
    }
}

fn bounded_read(path: &Path, max: u64) -> Result<Zeroizing<Vec<u8>>> {
    let metadata = fs::metadata(path)?;
    if !metadata.is_file() || metadata.len() > max {
        return Err("invalid input file".into());
    }
    use std::io::Read;
    let mut output = Zeroizing::new(Vec::new());
    fs::File::open(path)?
        .take(max + 1)
        .read_to_end(&mut output)?;
    if output.len() as u64 > max {
        return Err("input file too large".into());
    }
    Ok(output)
}

fn atomic_output(path: &Path, value: &serde_json::Value) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(value)?;
    let temporary = path.with_extension(format!("partial-{}", std::process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temporary)?;
    let result = (|| -> Result<()> {
        file.write_all(&bytes)?;
        file.sync_all()?;
        fs::hard_link(&temporary, path)?;
        fs::File::open(
            path.parent()
                .filter(|parent| !parent.as_os_str().is_empty())
                .unwrap_or(Path::new(".")),
        )?
        .sync_all()?;
        Ok(())
    })();
    drop(file);
    fs::remove_file(&temporary)?;
    result
}

fn run() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.len() != 2 && !(args.len() == 4 && args[2] == "--seal-output") {
        return Err(
            "usage: legacy-envelope SNAPSHOT_JSON KEY_FILE_JSON [--seal-output NEW_FILE_JSON]"
                .into(),
        );
    }
    let source = bounded_read(Path::new(&args[0]), 2 * 1024 * 1024)?;
    let source_hash = hex::encode(Sha256::digest(source.as_slice()));
    let snapshot: Snapshot = serde_json::from_slice(&source)?;
    let aad = envelope::wallet_aad(
        &snapshot.tenant_id,
        &snapshot.hd_wallet_id,
        &snapshot.network,
    )?;
    if snapshot.network != "devnet"
        || snapshot.key_version == 0
        || snapshot.children.is_empty()
        || snapshot.children.len() > 10000
    {
        return Err("unsupported legacy snapshot".into());
    }
    let key_path = Path::new(&args[1]);
    if fs::metadata(key_path)?.permissions().mode() & 0o077 != 0 {
        return Err("legacy key file must have mode 0600".into());
    }
    let key_bytes = bounded_read(key_path, 16384)?;
    let keys: LegacyKeys = serde_json::from_slice(&key_bytes)?;
    let decoded = Zeroizing::new(hex::decode(
        keys.versions
            .get(&snapshot.key_version.to_string())
            .ok_or("missing legacy key version")?,
    )?);
    if decoded.len() != 32 {
        return Err("invalid legacy key length".into());
    }
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&decoded);
    drop(keys);
    let legacy = Envelope {
        version: 1,
        algorithm: "aes-256-gcm".into(),
        ciphertext: snapshot.ciphertext,
        iv: snapshot.iv,
        auth_tag: snapshot.auth_tag,
        wrapped_key: "vault:v1:AA==".into(),
        key_version: 1,
    };
    // This explicit converter accepts only the documented legacy AAD. It never
    // retries with another AAD or exposes this provider to the signing service.
    let phrase = envelope::decrypt(
        &LegacyProvider { key },
        &legacy,
        &format!("hd_wallets:{}:mnemonic:v1", snapshot.hd_wallet_id),
    )?;
    let mut indexes = HashSet::new();
    let mut addresses = HashSet::new();
    for child in &snapshot.children {
        if !indexes.insert(child.account_index) || !addresses.insert(&child.public_key) {
            return Err("duplicate legacy child".into());
        }
        let mut input = Zeroizing::new(phrase.to_vec());
        let derived = derive_solana_public_key(&mut input, child.account_index)?;
        if bs58::encode(derived).into_string() != child.public_key {
            return Err("legacy public key mismatch".into());
        }
    }
    let mut sealed = false;
    if args.len() == 4 {
        let vault = VaultTransit::new(
            &std::env::var("VAULT_ADDR")?,
            Path::new(&std::env::var("VAULT_SIGNER_TOKEN_FILE")?),
            "blackchin-envelope",
        )?;
        let encrypted = envelope::encrypt(&vault, &phrase, &aad)?;
        atomic_output(
            Path::new(&args[3]),
            &serde_json::json!({
                "version": 1, "sourceSha256": source_hash, "tenantId": snapshot.tenant_id,
                "hdWalletId": snapshot.hd_wallet_id, "network": snapshot.network,
                "children": snapshot.children, "envelope": encrypted
            }),
        )?;
        sealed = true;
    }
    println!(
        "{}",
        serde_json::json!({"validated": true, "sourceSha256": source_hash,
        "verifiedChildren": snapshot.children.len(), "sealedOutput": sealed, "databaseChanges": false})
    );
    Ok(())
}

fn main() {
    if run().is_err() {
        eprintln!("offline legacy validation or conversion failed");
        std::process::exit(1);
    }
}
