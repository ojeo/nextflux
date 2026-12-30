use crate::portable::PortableState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::State;

#[cfg(windows)]
use windows_sys::Win32::Foundation::LocalFree;
#[cfg(windows)]
use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
};

const CREDENTIAL_MAGIC: &[u8] = b"NFCRED1\0";
const MAX_CREDENTIAL_BYTES: u64 = 64 * 1024;
const AI_CREDENTIAL_FILE: &str = "ai-provider.bin";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredCredential {
    pub server_url: String,
    pub auth_type: String,
    pub username: String,
    pub secret: String,
    #[serde(default)]
    pub user_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportArgs {
    pub account_id: String,
    pub server_url: String,
    pub auth_type: String,
    pub username: String,
    pub secret: String,
    pub user_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountIdArgs {
    pub account_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusArgs {
    pub account_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCredentialArgs {
    pub api_key: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatus {
    pub id: String,
    pub status: String,
}

fn validate_account_id(account_id: &str) -> Result<(), String> {
    if account_id.is_empty() || account_id.len() > 1024 {
        return Err("credential_invalid_id: 账户标识无效".to_string());
    }
    Ok(())
}

fn credential_path(credentials_dir: &Path, account_id: &str) -> Result<PathBuf, String> {
    validate_account_id(account_id)?;
    let mut hasher = Sha256::new();
    hasher.update(account_id.as_bytes());
    let digest = hex::encode(hasher.finalize());
    Ok(credentials_dir.join(format!("account-{digest}.bin")))
}

fn ai_credential_path(credentials_dir: &Path) -> PathBuf {
    credentials_dir.join(AI_CREDENTIAL_FILE)
}

#[cfg(windows)]
fn protect(plaintext: &[u8], entropy: &[u8]) -> Result<Vec<u8>, String> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: plaintext.len() as u32,
        pbData: plaintext.as_ptr() as *mut u8,
    };
    let entropy_blob = CRYPT_INTEGER_BLOB {
        cbData: entropy.len() as u32,
        pbData: entropy.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptProtectData(
            &input,
            std::ptr::null(),
            &entropy_blob,
            std::ptr::null(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 {
        return Err(format!(
            "dpapi_protect_failed: DPAPI 加密失败：{}",
            std::io::Error::last_os_error()
        ));
    }
    let encrypted =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        LocalFree(output.pbData as _);
    }
    Ok(encrypted)
}

#[cfg(windows)]
fn unprotect(ciphertext: &[u8], entropy: &[u8]) -> Result<Vec<u8>, String> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: ciphertext.len() as u32,
        pbData: ciphertext.as_ptr() as *mut u8,
    };
    let entropy_blob = CRYPT_INTEGER_BLOB {
        cbData: entropy.len() as u32,
        pbData: entropy.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &input,
            std::ptr::null_mut(),
            &entropy_blob,
            std::ptr::null(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 {
        return Err(
            "credential_decrypt_failed: DPAPI 无法解密凭据（可能由其他 Windows 用户、其他电脑创建，或文件已损坏）。请重新登录；文章缓存和配置不会被删除。"
                .to_string(),
        );
    }
    let plaintext =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        LocalFree(output.pbData as _);
    }
    Ok(plaintext)
}

#[cfg(not(windows))]
fn protect(_plaintext: &[u8], _entropy: &[u8]) -> Result<Vec<u8>, String> {
    Err("DPAPI 仅支持 Windows。".to_string())
}

#[cfg(not(windows))]
fn unprotect(_ciphertext: &[u8], _entropy: &[u8]) -> Result<Vec<u8>, String> {
    Err("DPAPI 仅支持 Windows。".to_string())
}

fn write_encrypted(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes).map_err(|error| format!("credential_write_failed: {error}"))?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path).map_err(|error| {
        let _ = fs::remove_file(&tmp);
        format!("credential_write_failed: {error}")
    })
}

fn read_encrypted(path: &Path) -> Result<Option<Vec<u8>>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let metadata = fs::metadata(path).map_err(|error| format!("credential_read_failed: {error}"))?;
    if metadata.len() > MAX_CREDENTIAL_BYTES {
        return Err("credential_corrupt: 凭据文件大小异常".to_string());
    }
    let bytes = fs::read(path).map_err(|error| format!("credential_read_failed: {error}"))?;
    if !bytes.starts_with(CREDENTIAL_MAGIC) {
        return Err("credential_corrupt: 凭据文件格式无效".to_string());
    }
    Ok(Some(bytes[CREDENTIAL_MAGIC.len()..].to_vec()))
}

pub fn save_credential(
    credentials_dir: &Path,
    account_id: &str,
    credential: &StoredCredential,
) -> Result<(), String> {
    validate_account_id(account_id)?;
    if credential.secret.is_empty() {
        return Err("credential_invalid: 凭据内容为空".to_string());
    }
    let path = credential_path(credentials_dir, account_id)?;
    let mut plaintext = serde_json::to_vec(credential)
        .map_err(|error| format!("credential_encode_failed: {error}"))?;
    let encrypted = protect(&plaintext, account_id.as_bytes());
    plaintext.fill(0);
    let mut encrypted = encrypted?;
    let mut file_bytes = Vec::with_capacity(CREDENTIAL_MAGIC.len() + encrypted.len());
    file_bytes.extend_from_slice(CREDENTIAL_MAGIC);
    file_bytes.append(&mut encrypted);
    write_encrypted(&path, &file_bytes)?;

    // Verify the newly written secret can be read back before callers remove
    // any legacy plaintext copy.
    match load_credential(credentials_dir, account_id) {
        Ok(Some(loaded)) if &loaded == credential => Ok(()),
        Ok(_) => {
            let _ = fs::remove_file(&path);
            Err("credential_verify_failed: 新凭据写入后校验不一致".to_string())
        }
        Err(error) => {
            let _ = fs::remove_file(&path);
            Err(error)
        }
    }
}

pub fn load_credential(
    credentials_dir: &Path,
    account_id: &str,
) -> Result<Option<StoredCredential>, String> {
    let path = credential_path(credentials_dir, account_id)?;
    let Some(mut ciphertext) = read_encrypted(&path)? else {
        return Ok(None);
    };
    let decrypted = unprotect(&ciphertext, account_id.as_bytes());
    ciphertext.fill(0);
    let mut plaintext = decrypted?;
    let parsed: Result<StoredCredential, String> = serde_json::from_slice(&plaintext)
        .map_err(|_| "credential_corrupt: 凭据文件内容无效".to_string());
    plaintext.fill(0);
    let credential = parsed?;
    if credential.secret.is_empty() {
        return Err("credential_corrupt: 凭据内容为空".to_string());
    }
    Ok(Some(credential))
}

pub fn remove_credential(credentials_dir: &Path, account_id: &str) -> Result<(), String> {
    let path = credential_path(credentials_dir, account_id)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("credential_remove_failed: {error}")),
    }
}

pub fn save_ai_key(credentials_dir: &Path, api_key: &str) -> Result<(), String> {
    let api_key = api_key.trim();
    if api_key.is_empty() {
        return Err("ai_credential_invalid: API Key 为空".to_string());
    }
    let credential = StoredCredential {
        server_url: "ai-provider".to_string(),
        auth_type: "bearer".to_string(),
        username: String::new(),
        secret: api_key.to_string(),
        user_id: None,
    };
    let path = ai_credential_path(credentials_dir);
    let mut plaintext = serde_json::to_vec(&credential)
        .map_err(|error| format!("credential_encode_failed: {error}"))?;
    let encrypted = protect(&plaintext, b"nextflux-ai-provider");
    plaintext.fill(0);
    let mut encrypted = encrypted?;
    let mut file_bytes = Vec::with_capacity(CREDENTIAL_MAGIC.len() + encrypted.len());
    file_bytes.extend_from_slice(CREDENTIAL_MAGIC);
    file_bytes.append(&mut encrypted);
    write_encrypted(&path, &file_bytes)?;

    match load_ai_key(credentials_dir) {
        Ok(Some(loaded)) if loaded == api_key => Ok(()),
        Ok(_) => {
            let _ = fs::remove_file(&path);
            Err("credential_verify_failed: AI 凭据写入后校验不一致".to_string())
        }
        Err(error) => {
            let _ = fs::remove_file(&path);
            Err(error)
        }
    }
}

pub fn load_ai_key(credentials_dir: &Path) -> Result<Option<String>, String> {
    let path = ai_credential_path(credentials_dir);
    let Some(mut ciphertext) = read_encrypted(&path)? else {
        return Ok(None);
    };
    let decrypted = unprotect(&ciphertext, b"nextflux-ai-provider");
    ciphertext.fill(0);
    let mut plaintext = decrypted?;
    let parsed: Result<StoredCredential, String> = serde_json::from_slice(&plaintext)
        .map_err(|_| "credential_corrupt: AI 凭据文件内容无效".to_string());
    plaintext.fill(0);
    Ok(Some(parsed?.secret))
}

#[tauri::command]
pub fn credentials_status(
    state: State<'_, PortableState>,
    args: StatusArgs,
) -> Result<Vec<CredentialStatus>, String> {
    let mut result = Vec::with_capacity(args.account_ids.len());
    for id in args.account_ids {
        if validate_account_id(&id).is_err() {
            result.push(CredentialStatus {
                id,
                status: "missing".to_string(),
            });
            continue;
        }
        let path = credential_path(&state.credentials_dir, &id)?;
        let status = if !path.exists() {
            "missing"
        } else {
            match load_credential(&state.credentials_dir, &id) {
                Ok(Some(_)) => "ok",
                Ok(None) => "missing",
                Err(_) => "unreadable",
            }
        };
        result.push(CredentialStatus {
            id,
            status: status.to_string(),
        });
    }
    Ok(result)
}

#[tauri::command]
pub fn credential_import(
    state: State<'_, PortableState>,
    args: ImportArgs,
) -> Result<(), String> {
    let parsed = url::Url::parse(&args.server_url)
        .map_err(|_| "credential_invalid: 服务器地址无效".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("credential_invalid: 仅支持不含内嵌凭据的 HTTP/HTTPS 服务器地址".to_string());
    }
    if !matches!(args.auth_type.as_str(), "basic" | "token") {
        return Err("credential_invalid: 认证类型无效".to_string());
    }
    if args.username.trim().is_empty() || args.secret.is_empty() {
        return Err("credential_invalid: 用户名或凭据为空".to_string());
    }
    let credential = StoredCredential {
        server_url: args.server_url.trim().trim_end_matches('/').to_string(),
        auth_type: args.auth_type,
        username: args.username,
        secret: args.secret,
        user_id: args.user_id,
    };
    save_credential(&state.credentials_dir, &args.account_id, &credential)?;
    state
        .logger
        .info("legacy credential migrated to DPAPI storage");
    Ok(())
}

#[tauri::command]
pub fn credential_remove(
    state: State<'_, PortableState>,
    args: AccountIdArgs,
) -> Result<(), String> {
    remove_credential(&state.credentials_dir, &args.account_id)?;
    state.logger.info("credential removed");
    Ok(())
}

#[tauri::command]
pub fn ai_credential_save(
    state: State<'_, PortableState>,
    args: AiCredentialArgs,
) -> Result<(), String> {
    save_ai_key(&state.credentials_dir, &args.api_key)?;
    state.logger.info("AI provider credential saved");
    Ok(())
}

#[tauri::command]
pub fn ai_credential_load(state: State<'_, PortableState>) -> Result<Option<String>, String> {
    load_ai_key(&state.credentials_dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "nextflux-cred-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn dpapi_roundtrip_and_remove() {
        let dir = temp_dir("roundtrip");
        let id = r#"["http://127.0.0.1:8080","1"]"#;
        let credential = StoredCredential {
            server_url: "http://127.0.0.1:8080".to_string(),
            auth_type: "token".to_string(),
            username: "tester".to_string(),
            secret: "unit-test-secret".to_string(),
            user_id: Some("1".to_string()),
        };
        save_credential(&dir, id, &credential).unwrap();
        let path = credential_path(&dir, id).unwrap();
        let raw = fs::read(&path).unwrap();
        assert!(!raw.windows(credential.secret.len()).any(|w| w == credential.secret.as_bytes()));
        assert_eq!(load_credential(&dir, id).unwrap(), Some(credential));
        remove_credential(&dir, id).unwrap();
        assert_eq!(load_credential(&dir, id).unwrap(), None);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn ai_key_roundtrip() {
        let dir = temp_dir("ai");
        save_ai_key(&dir, "sk-test-123").unwrap();
        let raw = fs::read(ai_credential_path(&dir)).unwrap();
        assert!(!raw.windows(11).any(|w| w == b"sk-test-123"));
        assert_eq!(load_ai_key(&dir).unwrap().as_deref(), Some("sk-test-123"));
        let _ = fs::remove_dir_all(dir);
    }
}

