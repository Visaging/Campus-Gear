//! CUIMS login, account state and attendance history belong to the interactive API.
//! Even a disconnected account can retain its row and snapshots.

/// Keep existing callers working without reading credentials or touching the database.
pub fn run() {
    tracing::info!("portal-sync skipped: CUIMS requires interactive CAPTCHA in the app");
}

// Retain the API storage contract as offline fixtures only. A scheduled worker
// has no reason to receive PORTAL_CRED_KEY or decrypt a student's credentials.
#[cfg(test)]
mod tests {
    use crate::db::BoxError;
    use chacha20poly1305::{
        aead::{Aead, KeyInit},
        ChaCha20Poly1305, Key, Nonce,
    };

    fn parse_cred_key(raw: &str) -> Option<[u8; 32]> {
        let value = raw.trim();
        // A 32-byte raw key may itself look like hex or start with "0x".
        if let Ok(key) = value.as_bytes().try_into() {
            return Some(key);
        }
        let mut key = [0; 32];
        hex::decode_to_slice(value.strip_prefix("0x").unwrap_or(value), &mut key).ok()?;
        Some(key)
    }

    fn decrypt_cred(encoded: &str, key: [u8; 32]) -> Result<String, BoxError> {
        let raw = hex::decode(encoded)?;
        let (nonce, ciphertext) = raw.split_first_chunk::<12>().ok_or("missing nonce")?;
        let cipher = ChaCha20Poly1305::new(&Key::from(key));
        let plaintext = cipher.decrypt(&Nonce::from(*nonce), ciphertext)?;
        Ok(String::from_utf8(plaintext)?)
    }

    const RAW: &str = "0123456789abcdef0123456789abcdef";
    const HEX: &str = "3031323334353637383961626364656630313233343536373839616263646566";
    // Independent ChaCha20-Poly1305 fixture: 12 nonce bytes, ciphertext, tag; no AAD.
    const RECORD: &str =
        "070707070707070707070707e93731dda21209fcf78e00ed682fb3ac1a903bc27314e66b308d05e2d7276b";

    #[test]
    fn raw_and_hex_keys_open_the_same_api_record() {
        for input in [HEX, &format!(" 0x{HEX} "), RAW] {
            let key = parse_cred_key(input).expect("valid test key");
            assert_eq!(&key, RAW.as_bytes());
            assert_eq!(decrypt_cred(RECORD, key).unwrap(), "offline-fixture");
        }
    }

    #[test]
    fn raw_key_length_counts_utf8_bytes() {
        for raw in [
            "z".repeat(32),
            "é".repeat(16),
            format!("0x{}", "a".repeat(30)),
        ] {
            assert_eq!(&parse_cred_key(&raw).unwrap(), raw.as_bytes());
        }
    }

    #[test]
    fn rejects_invalid_key_lengths_and_non_hex() {
        for input in ["", &"a".repeat(31), &"a".repeat(33), &"z".repeat(64)] {
            assert!(parse_cred_key(input).is_none());
        }
    }

    #[test]
    fn decrypt_cred_rejects_garbage_and_wrong_key() {
        for record in ["", "zzzz", "00112233445566778899aabb", RECORD] {
            assert!(decrypt_cred(record, [0; 32]).is_err());
        }
    }
}
