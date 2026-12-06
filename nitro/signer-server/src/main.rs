//! Independent Unix-domain signer. All operations require an Ed25519 authority
//! grant. The API holds only the socket token and authority public key.
use base64::{engine::general_purpose::STANDARD, Engine};
use blackchin_signer_core::{
    derive_solana_public_key,
    envelope::{self, Envelope, KeyProvider},
    sign_solana_message,
    vault::VaultTransit,
};
use ed25519_dalek::{Signature, VerifyingKey};
use postgres::{Client, NoTls};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    os::unix::{
        fs::PermissionsExt,
        net::{UnixListener, UnixStream},
    },
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
fn reject<T>() -> Result<T> {
    Err("request rejected".into())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Frame {
    token: String,
    payload: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Grant {
    version: u32,
    nonce: String,
    expires_at: u64,
    operation: String,
    tenant_id: String,
    hd_wallet_id: String,
    network: String,
    account_index: u32,
    public_key: Option<String>,
    message: Option<String>,
    to_public_key: Option<String>,
    lamports: Option<u64>,
    intent_id: Option<String>,
    active: Option<bool>,
    lifecycle_version: Option<i64>,
}

struct Service {
    db: Client,
    db_config: postgres::Config,
    vault: VaultTransit,
    authority: VerifyingKey,
    token: Zeroizing<String>,
    network: String,
}

fn public_key(value: &str) -> Result<[u8; 32]> {
    let bytes = bs58::decode(value).into_vec()?;
    let key: [u8; 32] = bytes.try_into().map_err(|_| "invalid public key")?;
    if bs58::encode(key).into_string() != value {
        return reject();
    }
    Ok(key)
}

/// Accept only the canonical legacy native SOL transfer with the sender as
/// fee payer. Versioned messages, lookup tables and extra instructions fail.
fn validate_transfer(message: &[u8], from: &[u8; 32], to: &[u8; 32], lamports: u64) -> Result<()> {
    if message.len() != 150
        || message[..4] != [1, 0, 1, 3]
        || message[4..36] != *from
        || message[36..68] != *to
        || message[68..100] != [0; 32]
        || message[100..132] == [0; 32]
        || message[132..138] != [1, 2, 2, 0, 1, 12]
        || message[138..142] != [2, 0, 0, 0]
        || message[142..150] != lamports.to_le_bytes()
        || lamports == 0
        || from == to
        || to == &[0; 32]
    {
        return reject();
    }
    Ok(())
}

impl Service {
    // Every worker owns a connection. A restart may invalidate all of them;
    // a read-only probe can safely reconnect before any nonce or intent write.
    // Never retry a transaction or a potentially committed signing operation.
    fn ensure_database_ready(&mut self) -> Result<()> {
        if self.db.is_closed() || self.db.simple_query("SELECT 1").is_err() {
            self.db = self.db_config.connect(NoTls)?;
        }
        Ok(())
    }

    fn authenticate(&self, supplied: &str) -> Result<()> {
        if supplied.len() != self.token.trim().len()
            || !bool::from(supplied.as_bytes().ct_eq(self.token.trim().as_bytes()))
        {
            return reject();
        }
        Ok(())
    }

    fn health(&mut self, token: &str) -> Result<Value> {
        self.authenticate(token)?;
        self.ensure_database_ready()?;
        let mut tx = self.db.transaction()?;
        tx.batch_execute("SET LOCAL statement_timeout='2s'")?;
        tx.query_one("SELECT 1", &[])?;
        tx.rollback()?;
        // Exercise both Vault capabilities using a disposable challenge. No
        // wallet, authority grant, nonce or business intent is touched.
        let mut challenge = Zeroizing::new([0u8; 32]);
        fs::File::open("/dev/urandom")?.read_exact(&mut *challenge)?;
        let wrapped = self.vault.wrap(&challenge)?;
        let recovered = self.vault.unwrap(&wrapped)?;
        if !bool::from(challenge.as_slice().ct_eq(recovered.as_slice())) {
            return reject();
        }
        Ok(json!({"ready": true}))
    }

    fn execute(&mut self, frame: &Frame) -> Result<Value> {
        self.authenticate(&frame.token)?;
        let payload = STANDARD.decode(&frame.payload)?;
        if STANDARD.encode(&payload) != frame.payload || payload.len() > 16384 {
            return reject();
        }
        let signature = Signature::from_slice(&STANDARD.decode(&frame.signature)?)?;
        self.authority.verify_strict(&payload, &signature)?;
        let grant: Grant = serde_json::from_slice(&payload)?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
        if grant.version != 1
            || grant.network != self.network
            || grant.expires_at <= now
            || grant.expires_at > now + 120
            || grant.nonce.len() < 16
            || grant.nonce.len() > 128
            || !grant
                .nonce
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
            || grant.account_index > 0x7fffffff
        {
            return reject();
        }
        if !grant.operation.starts_with("set-") && grant.lifecycle_version.is_some() { return reject(); }
        if grant.operation.starts_with("set-") &&
            ((self.network == "mainnet-beta" && grant.lifecycle_version.is_none()) || grant.lifecycle_version.is_some_and(|v| v < 1)) { return reject(); }
        let aad = envelope::wallet_aad(&grant.tenant_id, &grant.hd_wallet_id, &grant.network)?;
        let hash = hex::encode(Sha256::digest(&payload));
        self.ensure_database_ready()?;
        let mut tx = self.db.transaction()?;
        tx.batch_execute("SET LOCAL synchronous_commit=on; SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'")?;
        tx.execute(
            "INSERT INTO signer_requests(nonce,payload_hash) VALUES($1,$2) ON CONFLICT DO NOTHING",
            &[&grant.nonce, &hash],
        )?;
        let previous = tx.query_one(
            "SELECT payload_hash,response FROM signer_requests WHERE nonce=$1 FOR UPDATE",
            &[&grant.nonce],
        )?;
        if previous.get::<_, String>(0) != hash {
            return reject();
        }
        if let Some(response) = previous.get::<_, Option<String>>(1) {
            // A cached lifecycle acknowledgement must still describe current
            // signer state; an old activation cannot acknowledge a later freeze.
            if grant.operation.starts_with("set-") {
                let row = if grant.operation == "set-root-status" {
                    tx.query_one("SELECT active,lifecycle_version FROM signer_roots WHERE tenant_id=$1 AND wallet_id=$2 AND network=$3",
                        &[&grant.tenant_id,&grant.hd_wallet_id,&grant.network])?
                } else {
                    let index = i64::from(grant.account_index);
                    tx.query_one("SELECT c.active,c.lifecycle_version FROM signer_children c JOIN signer_roots r ON r.tenant_id=c.tenant_id AND r.wallet_id=c.wallet_id WHERE c.tenant_id=$1 AND c.wallet_id=$2 AND c.account_index=$3 AND r.network=$4",
                        &[&grant.tenant_id,&grant.hd_wallet_id,&index,&grant.network])?
                };
                if Some(row.get::<_,bool>(0)) != grant.active || row.get::<_,i64>(1) != grant.lifecycle_version.unwrap_or(0) { return reject(); }
            }
            let result = serde_json::from_str(&response)?;
            tx.commit()?;
            return Ok(result);
        }
        let result = match grant.operation.as_str() {
            "create" => {
                if grant.account_index != 0
                    || grant.message.is_some()
                    || grant.public_key.is_some()
                    || grant.to_public_key.is_some()
                    || grant.lamports.is_some()
                    || grant.intent_id.is_some()
                    || grant.active.is_some()
                {
                    return reject();
                }
                let mnemonic = bip39::Mnemonic::generate(24)?;
                let mut phrase = Zeroizing::new(mnemonic.to_string().into_bytes());
                drop(mnemonic);
                let encrypted = envelope::encrypt(&self.vault, &phrase, &aad)?;
                let key = derive_solana_public_key(&mut phrase, 0)?;
                let serialized = serde_json::to_string(&encrypted)?;
                tx.execute("INSERT INTO signer_roots(tenant_id,wallet_id,network,envelope) VALUES($1,$2,$3,$4::text::jsonb)",
                    &[&grant.tenant_id, &grant.hd_wallet_id, &grant.network, &serialized])?;
                let address = bs58::encode(key).into_string();
                tx.execute("INSERT INTO signer_children(tenant_id,wallet_id,account_index,public_key) VALUES($1,$2,0,$3)",
                    &[&grant.tenant_id, &grant.hd_wallet_id, &address])?;
                json!({"publicKey": address})
            }
            "lookup-intent" => {
                if grant.active.is_some() {
                    return reject();
                }
                let from = public_key(grant.public_key.as_deref().ok_or("missing sender")?)?;
                let to = public_key(
                    grant
                        .to_public_key
                        .as_deref()
                        .ok_or("missing destination")?,
                )?;
                let encoded = grant.message.as_deref().ok_or("missing message")?;
                let message = STANDARD.decode(encoded)?;
                if STANDARD.encode(&message) != encoded {
                    return reject();
                }
                validate_transfer(
                    &message,
                    &from,
                    &to,
                    grant.lamports.ok_or("missing amount")?,
                )?;
                let index = i64::from(grant.account_index);
                tx.query_one("SELECT c.public_key FROM signer_children c JOIN signer_roots r ON r.tenant_id=c.tenant_id AND r.wallet_id=c.wallet_id WHERE c.tenant_id=$1 AND c.wallet_id=$2 AND c.account_index=$3 AND r.network=$4 AND c.public_key=$5",
                    &[&grant.tenant_id, &grant.hd_wallet_id, &index, &grant.network, &grant.public_key])?;
                let intent = grant.intent_id.as_deref().ok_or("missing intent")?;
                let recorded = tx.query_one("SELECT r.response FROM signer_intents i JOIN signer_requests r ON r.nonce=i.nonce WHERE i.tenant_id=$1 AND i.intent_id=$2",
                    &[&grant.tenant_id, &intent])?;
                let response: Value = serde_json::from_str(&recorded.get::<_, String>(0))?;
                let digest = hex::encode(Sha256::digest(&message));
                if response["publicKey"].as_str() != grant.public_key.as_deref()
                    || response["messageSha256"].as_str() != Some(digest.as_str())
                {
                    return reject();
                }
                response
            }
            "set-root-status" | "set-child-status" => {
                if grant.message.is_some()
                    || grant.public_key.is_some()
                    || grant.to_public_key.is_some()
                    || grant.lamports.is_some()
                    || grant.intent_id.is_some()
                {
                    return reject();
                }
                let active = grant.active.ok_or("missing lifecycle status")?;
                let changed = if grant.operation == "set-root-status" {
                    if grant.account_index != 0 {
                        return reject();
                    }
                    tx.execute("UPDATE signer_roots SET active=$4,lifecycle_version=COALESCE($5,lifecycle_version) WHERE tenant_id=$1 AND wallet_id=$2 AND network=$3 AND (($5::bigint IS NULL AND lifecycle_version=0) OR lifecycle_version < $5 OR (lifecycle_version=$5 AND active=$4))",
                        &[&grant.tenant_id, &grant.hd_wallet_id, &grant.network, &active, &grant.lifecycle_version])?
                } else {
                    let index = i64::from(grant.account_index);
                    tx.execute("UPDATE signer_children c SET active=$4,lifecycle_version=COALESCE($6,c.lifecycle_version) FROM signer_roots r WHERE c.tenant_id=$1 AND c.wallet_id=$2 AND c.account_index=$3 AND r.tenant_id=c.tenant_id AND r.wallet_id=c.wallet_id AND r.network=$5 AND (($6::bigint IS NULL AND c.lifecycle_version=0) OR c.lifecycle_version < $6 OR (c.lifecycle_version=$6 AND c.active=$4))",
                        &[&grant.tenant_id, &grant.hd_wallet_id, &index, &active, &grant.network, &grant.lifecycle_version])?
                };
                if changed != 1 {
                    return reject();
                }
                json!({"active": active})
            }
            "derive" | "sign" => {
                let row = tx.query_one("SELECT envelope::text FROM signer_roots WHERE tenant_id=$1 AND wallet_id=$2 AND network=$3 AND active FOR SHARE",
                    &[&grant.tenant_id, &grant.hd_wallet_id, &grant.network])?;
                let encrypted: Envelope = serde_json::from_str(&row.get::<_, String>(0))?;
                let mut phrase = envelope::decrypt(&self.vault, &encrypted, &aad)?;
                if grant.operation == "derive" {
                    if grant.message.is_some()
                        || grant.public_key.is_some()
                        || grant.to_public_key.is_some()
                        || grant.lamports.is_some()
                        || grant.intent_id.is_some()
                        || grant.active.is_some()
                    {
                        return reject();
                    }
                    let key = derive_solana_public_key(&mut phrase, grant.account_index)?;
                    let address = bs58::encode(key).into_string();
                    let index = i64::from(grant.account_index);
                    tx.execute("INSERT INTO signer_children(tenant_id,wallet_id,account_index,public_key) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
                        &[&grant.tenant_id, &grant.hd_wallet_id, &index, &address])?;
                    let child = tx.query_one("SELECT public_key,active FROM signer_children WHERE tenant_id=$1 AND wallet_id=$2 AND account_index=$3 FOR SHARE",
                        &[&grant.tenant_id, &grant.hd_wallet_id, &index])?;
                    if child.get::<_, String>(0) != address || !child.get::<_, bool>(1) {
                        return reject();
                    }
                    json!({"publicKey": address})
                } else {
                    if grant.active.is_some() {
                        return reject();
                    }
                    let from = public_key(grant.public_key.as_deref().ok_or("missing sender")?)?;
                    let to = public_key(
                        grant
                            .to_public_key
                            .as_deref()
                            .ok_or("missing destination")?,
                    )?;
                    let encoded = grant.message.as_deref().ok_or("missing message")?;
                    let message = STANDARD.decode(encoded)?;
                    if STANDARD.encode(&message) != encoded {
                        return reject();
                    }
                    validate_transfer(
                        &message,
                        &from,
                        &to,
                        grant.lamports.ok_or("missing amount")?,
                    )?;
                    let index = i64::from(grant.account_index);
                    let child = tx.query_one("SELECT public_key FROM signer_children WHERE tenant_id=$1 AND wallet_id=$2 AND account_index=$3 AND active FOR SHARE",
                        &[&grant.tenant_id, &grant.hd_wallet_id, &index])?;
                    if child.get::<_, String>(0)
                        != grant.public_key.as_deref().ok_or("missing sender")?
                    {
                        return reject();
                    }
                    let intent = grant.intent_id.as_deref().ok_or("missing intent")?;
                    if intent.len() < 16
                        || intent.len() > 128
                        || !intent
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
                    {
                        return reject();
                    }
                    // An authority reissuing a grant with another nonce or blockhash
                    // cannot sign a second transaction for the same business intent.
                    tx.execute(
                        "INSERT INTO signer_intents(tenant_id,intent_id,nonce) VALUES($1,$2,$3)",
                        &[&grant.tenant_id, &intent, &grant.nonce],
                    )?;
                    let signature =
                        sign_solana_message(&mut phrase, grant.account_index, &from, &message)?;
                    json!({"publicKey": grant.public_key, "messageSha256": hex::encode(Sha256::digest(&message)), "signature": STANDARD.encode(signature)})
                }
            }
            _ => return reject(),
        };
        let response = serde_json::to_string(&result)?;
        tx.execute(
            "UPDATE signer_requests SET response=$2 WHERE nonce=$1",
            &[&grant.nonce, &response],
        )?;
        // Return a signature only after the durable nonce/result transaction commits.
        tx.commit()?;
        Ok(result)
    }
}

fn handle(stream: &mut UnixStream, service: &mut Service) -> Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    stream.set_write_timeout(Some(Duration::from_secs(3)))?;
    let mut bytes = Zeroizing::new(Vec::new());
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    loop {
        let remaining = deadline
            .checked_duration_since(std::time::Instant::now())
            .ok_or("request timed out")?;
        stream.set_read_timeout(Some(remaining))?;
        let mut chunk = [0u8; 1024];
        let count = stream.read(&mut chunk)?;
        if count == 0 {
            return reject();
        }
        bytes.extend_from_slice(&chunk[..count]);
        if bytes.len() > 32768 {
            return reject();
        }
        if bytes.contains(&b'\n') {
            break;
        }
    }
    if bytes.len() > 32768
        || bytes.last() != Some(&b'\n')
        || bytes[..bytes.len() - 1].contains(&b'\n')
    {
        return reject();
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Probe {
        token: String,
        probe: String,
    }
    use zeroize::Zeroize;
    let result = if let Ok(mut probe) = serde_json::from_slice::<Probe>(&bytes) {
        let result = if probe.probe == "health-v1" {
            service.health(&probe.token)
        } else {
            reject()
        };
        probe.token.zeroize();
        result
    } else {
        let mut frame: Frame = serde_json::from_slice(&bytes)?;
        let result = service.execute(&frame);
        frame.token.zeroize();
        result
    };
    let accepted = result.is_ok();
    let response = match result {
        Ok(value) => json!({"ok": true, "result": value}),
        Err(_) => json!({"ok": false, "error": "SIGNER_REQUEST_REJECTED"}),
    };
    writeln!(stream, "{}", response)?;
    eprintln!(
        "{}",
        if accepted {
            "signer_operation_completed"
        } else {
            "signer_operation_rejected"
        }
    );
    Ok(())
}

fn secret_file(name: &str) -> Result<Zeroizing<String>> {
    let path = PathBuf::from(std::env::var(name)?);
    let metadata = fs::metadata(&path)?;
    if !metadata.is_file() || metadata.len() > 4096 || metadata.permissions().mode() & 0o077 != 0 {
        return reject();
    }
    Ok(Zeroizing::new(fs::read_to_string(path)?))
}

fn run() -> Result<()> {
    let path = PathBuf::from(std::env::var("SIGNER_SOCKET_PATH")?);
    if !path.is_absolute() {
        return reject();
    }
    // Refuse to unlink any existing path. Operators verify stale sockets before removal.
    let listener = UnixListener::bind(&path)?;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o660))?;
    let token = secret_file("SIGNER_TOKEN_FILE")?;
    if token.trim().len() < 32 {
        return reject();
    }
    let db_config = secret_file("SIGNER_DATABASE_CONFIG_FILE")?;
    let mut config: postgres::Config = db_config.trim().parse()?;
    if config.get_hosts().len() != 1
        || !matches!(&config.get_hosts()[0], postgres::config::Host::Unix(_))
    {
        return reject();
    }
    config.connect_timeout(Duration::from_secs(3));
    let db = config.connect(NoTls)?;
    let authority =
        VerifyingKey::from_bytes(&public_key(&std::env::var("SIGNER_AUTHORITY_PUBLIC_KEY")?)?)?;
    let vault = VaultTransit::new(
        &std::env::var("VAULT_ADDR")?,
        &PathBuf::from(std::env::var("VAULT_SIGNER_TOKEN_FILE")?),
        "blackchin-envelope",
    )?;
    let network = std::env::var("SIGNER_SOLANA_NETWORK").unwrap_or_else(|_| "devnet".into());
    if !["devnet", "mainnet-beta"].contains(&network.as_str())
        || (network == "mainnet-beta" && std::env::var("MAINNET_CUSTODY_ENABLED").as_deref() != Ok("true")) {
        return reject();
    }
    let mut db = db;
    // A signer instance serves exactly one cluster. Never relabel Devnet roots.
    if db.query_one("SELECT count(*) FROM signer_roots WHERE network <> $1", &[&network])?.get::<_, i64>(0) != 0 {
        return reject();
    }
    let service = Service {
        db,
        db_config: config,
        vault,
        authority,
        token,
        network,
    };
    let workers: usize = std::env::var("SIGNER_WORKERS").unwrap_or_else(|_| "4".into()).parse()?;
    if workers == 0 || workers > 16 { return reject(); }
    let (sender, receiver) = std::sync::mpsc::sync_channel::<UnixStream>(32);
    let receiver = std::sync::Arc::new(std::sync::Mutex::new(receiver));
    let mut services = vec![service];
    for _ in 1..workers {
        let template = &services[0];
        services.push(Service {
            db: template.db_config.connect(NoTls)?, db_config: template.db_config.clone(),
            vault: template.vault.clone(), authority: template.authority,
            token: Zeroizing::new(template.token.to_string()), network: template.network.clone(),
        });
    }
    for mut service in services {
        let queue = receiver.clone();
        std::thread::spawn(move || loop {
            let next = queue.lock().expect("signer queue poisoned").recv();
            match next {
                Ok(mut stream) => if handle(&mut stream, &mut service).is_err() { eprintln!("signer_transport_rejected"); },
                Err(_) => break,
            }
        });
    }
    for stream in listener.incoming().flatten() {
        if sender.try_send(stream).is_err() { eprintln!("signer_queue_full"); }
    }
    Ok(())
}

fn main() {
    if run().is_err() {
        eprintln!("signer startup or runtime failure");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transfer_policy_rejects_extra_instructions_and_changed_intent() {
        let from = [7; 32];
        let to = [8; 32];
        let mut message = vec![1, 0, 1, 3];
        message.extend(from);
        message.extend(to);
        message.extend([0; 32]);
        message.extend([9; 32]);
        message.extend([1, 2, 2, 0, 1, 12, 2, 0, 0, 0]);
        message.extend(42u64.to_le_bytes());
        assert!(validate_transfer(&message, &from, &to, 42).is_ok());
        assert!(validate_transfer(&message, &from, &to, 43).is_err());
        assert!(validate_transfer(&message, &from, &[4; 32], 42).is_err());
        message.push(0);
        assert!(validate_transfer(&message, &from, &to, 42).is_err());
        message.truncate(10);
        assert!(validate_transfer(&message, &from, &to, 42).is_err());
    }
}
