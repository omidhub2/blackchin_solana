//! Vault Transit provider. Tokens and unwrapped keys never implement Debug.
use crate::envelope::{key_version, EnvelopeError, KeyProvider};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{blocking::Client, redirect::Policy, Url};
use serde_json::{json, Value};
use std::{io::Read, time::Duration};
use zeroize::Zeroizing;

#[derive(Clone)]
pub struct VaultTransit {
    client: Client,
    origin: Url,
    token_file: std::path::PathBuf,
    key_name: String,
}

impl VaultTransit {
    /// The token file is re-read for each operation so Vault Agent can rotate it.
    /// Agent authentication and renewal run under the signer OS identity.
    pub fn new(
        address: &str,
        token_file: &std::path::Path,
        key_name: &str,
    ) -> Result<Self, EnvelopeError> {
        let origin = Url::parse(address).map_err(|_| EnvelopeError)?;
        if !["http", "https"].contains(&origin.scheme())
            || !origin.username().is_empty()
            || origin.password().is_some()
            || origin.query().is_some()
            || origin.fragment().is_some()
            || origin.path() != "/"
            || (origin.scheme() == "http"
                && ![Some("localhost"), Some("127.0.0.1"), Some("[::1]")]
                    .contains(&origin.host_str()))
            || key_name.is_empty()
            || key_name.len() > 64
            || !key_name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            return Err(EnvelopeError);
        }
        let client = Client::builder()
            .timeout(Duration::from_secs(3))
            .connect_timeout(Duration::from_secs(2))
            .redirect(Policy::none())
            .no_proxy()
            .build()
            .map_err(|_| EnvelopeError)?;
        Ok(Self {
            client,
            origin,
            token_file: token_file.into(),
            key_name: key_name.into(),
        })
    }

    fn request(&self, operation: &str, body: Value) -> Result<Value, EnvelopeError> {
        use std::os::unix::fs::PermissionsExt;
        let metadata = std::fs::metadata(&self.token_file).map_err(|_| EnvelopeError)?;
        if !metadata.is_file()
            || metadata.len() > 4096
            || metadata.permissions().mode() & 0o077 != 0
        {
            return Err(EnvelopeError);
        }
        let token =
            Zeroizing::new(std::fs::read_to_string(&self.token_file).map_err(|_| EnvelopeError)?);
        if token.trim().len() < 16 {
            return Err(EnvelopeError);
        }
        let endpoint = self
            .origin
            .join(&format!("/v1/transit/{}/{}", operation, self.key_name))
            .map_err(|_| EnvelopeError)?;
        let response = self
            .client
            .post(endpoint)
            .header("X-Vault-Token", token.trim())
            .json(&body)
            .send()
            .map_err(|_| EnvelopeError)?;
        if !response.status().is_success() {
            return Err(EnvelopeError);
        }
        let mut bytes = Zeroizing::new(Vec::new());
        response
            .take(16385)
            .read_to_end(&mut bytes)
            .map_err(|_| EnvelopeError)?;
        if bytes.len() > 16384 {
            return Err(EnvelopeError);
        }
        serde_json::from_slice(&bytes).map_err(|_| EnvelopeError)
    }
}

impl KeyProvider for VaultTransit {
    fn wrap(&self, key: &[u8; 32]) -> Result<String, EnvelopeError> {
        let response = self.request("encrypt", json!({"plaintext": STANDARD.encode(key)}))?;
        let wrapped = response["data"]["ciphertext"]
            .as_str()
            .ok_or(EnvelopeError)?;
        key_version(wrapped)?;
        Ok(wrapped.into())
    }
    fn unwrap(&self, wrapped: &str) -> Result<Zeroizing<[u8; 32]>, EnvelopeError> {
        key_version(wrapped)?;
        let mut response = self.request("decrypt", json!({"ciphertext": wrapped}))?;
        let encoded = match response["data"]["plaintext"].take() {
            Value::String(value) => Zeroizing::new(value),
            _ => return Err(EnvelopeError),
        };
        let bytes = Zeroizing::new(
            STANDARD
                .decode(encoded.as_bytes())
                .map_err(|_| EnvelopeError)?,
        );
        if bytes.len() != 32 || STANDARD.encode(bytes.as_slice()) != encoded.as_str() {
            return Err(EnvelopeError);
        }
        let mut key = Zeroizing::new([0u8; 32]);
        key.copy_from_slice(&bytes);
        Ok(key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::os::unix::fs::OpenOptionsExt;

    fn with_response(status: &str, body: String, check: impl FnOnce(VaultTransit)) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let path = std::env::temp_dir().join(format!(
            "blackchin-vault-test-{}-{}",
            std::process::id(),
            address.port()
        ));
        let mut token = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
            .unwrap();
        token.write_all(b"disposable-test-token-only").unwrap();
        drop(token);
        let response = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        let worker = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut request = [0u8; 8192];
            let _ = stream.read(&mut request);
            let _ = stream.write_all(response.as_bytes());
        });
        check(
            VaultTransit::new(&format!("http://{address}"), &path, "blackchin-envelope").unwrap(),
        );
        worker.join().unwrap();
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn rejects_insecure_or_ambiguous_vault_endpoints() {
        for address in [
            "http://vault.example",
            "https://user:pass@vault.example",
            "https://vault.example/path",
            "https://vault.example?token=x",
        ] {
            assert!(VaultTransit::new(
                address,
                std::path::Path::new("/unused"),
                "blackchin-envelope"
            )
            .is_err());
        }
    }
    #[test]
    fn rejects_redirects_and_permission_errors_without_body_disclosure() {
        for status in ["302 Found", "403 Forbidden"] {
            with_response(
                status,
                r#"{"errors":["sensitive diagnostic"]}"#.into(),
                |provider| {
                    assert_eq!(
                        provider.unwrap("vault:v1:AA==").unwrap_err().to_string(),
                        "encrypted envelope operation failed"
                    );
                },
            );
        }
    }
    #[test]
    fn rejects_oversized_vault_responses() {
        with_response("200 OK", "x".repeat(16385), |provider| {
            assert!(provider.unwrap("vault:v1:AA==").is_err());
        });
    }
    #[test]
    fn rejects_wrong_sized_unwrapped_key() {
        with_response(
            "200 OK",
            r#"{"data":{"plaintext":"AA=="}}"#.into(),
            |provider| {
                assert!(provider.unwrap("vault:v1:AA==").is_err());
            },
        );
    }
}
