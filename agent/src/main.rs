use std::{
    env,
    process::Command,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use futures_util::{SinkExt, StreamExt};
use tokio::sync::watch;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{
        Message,
        client::IntoClientRequest,
        http::{HeaderValue, header::AUTHORIZATION},
    },
};

type Error = Box<dyn std::error::Error + Send + Sync>;
const VERSION: &str = env!("CARGO_PKG_VERSION");
const UPDATE_INTERVAL: Duration = Duration::from_secs(4 * 60 * 60);

#[derive(Clone)]
struct Config {
    endpoint: String,
    monitor_id: String,
    token: String,
    heartbeat: Duration,
}

impl Config {
    fn from_env() -> Result<Self, Error> {
        let endpoint = env::var("MONITOR_AGENT_ENDPOINT")
            .unwrap_or_else(|_| "wss://new.status.example.com/agent/ws".into());
        let monitor_id = required_env("MONITOR_AGENT_ID")?;
        let token = required_env("MONITOR_AGENT_TOKEN")?;
        let seconds = env::var("MONITOR_AGENT_HEARTBEAT_SECONDS")
            .ok()
            .map(|value| value.parse::<u64>())
            .transpose()?
            .unwrap_or(10)
            .clamp(5, 300);
        Ok(Self {
            endpoint,
            monitor_id,
            token,
            heartbeat: Duration::from_secs(seconds),
        })
    }

    fn websocket_url(&self) -> Result<String, Error> {
        let mut endpoint = self.endpoint.clone();
        if endpoint.starts_with("https://") {
            endpoint.replace_range(..5, "wss");
        } else if endpoint.starts_with("http://") {
            endpoint.replace_range(..4, "ws");
        }
        let separator = if endpoint.contains('?') { '&' } else { '?' };
        Ok(format!(
            "{endpoint}{separator}monitor_id={}",
            percent_encode(&self.monitor_id)
        ))
    }
}

fn required_env(name: &str) -> Result<String, Error> {
    env::var(name).map_err(|_| format!("{name} is required").into())
}

fn percent_encode(value: &str) -> String {
    value
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                (byte as char).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

#[derive(Debug, PartialEq)]
enum RunOutcome {
    Stopped,
    Updated,
}

async fn run_agent(mut stop: watch::Receiver<bool>) -> Result<RunOutcome, Error> {
    let config = Config::from_env()?;
    if install_update().await.unwrap_or_else(|error| {
        eprintln!("update check failed: {error}");
        false
    }) {
        return Ok(RunOutcome::Updated);
    }

    let mut update_tick = tokio::time::interval(UPDATE_INTERVAL);
    update_tick.tick().await;
    let mut retry_seconds = 1;

    loop {
        if *stop.borrow() {
            return Ok(RunOutcome::Stopped);
        }
        match connect(&config, &mut stop, &mut update_tick).await {
            Ok(Some(outcome)) => return Ok(outcome),
            Ok(None) => retry_seconds = 1,
            Err(error) => eprintln!("connection failed: {error}"),
        }
        let jitter = now_ms() % (retry_seconds * 500 + 1);
        let delay = Duration::from_millis(retry_seconds * 1_000 + jitter);
        retry_seconds = (retry_seconds * 2).min(60);
        tokio::select! {
            _ = tokio::time::sleep(delay) => {},
            _ = stop.changed() => return Ok(RunOutcome::Stopped),
            _ = update_tick.tick() => {
                if install_update().await.unwrap_or_else(|error| { eprintln!("update check failed: {error}"); false }) {
                    return Ok(RunOutcome::Updated);
                }
            }
        }
    }
}

async fn connect(
    config: &Config,
    stop: &mut watch::Receiver<bool>,
    update_tick: &mut tokio::time::Interval,
) -> Result<Option<RunOutcome>, Error> {
    let mut request = config.websocket_url()?.into_client_request()?;
    request.headers_mut().insert(
        AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {}", config.token))?,
    );
    let (socket, _) = connect_async(request).await?;
    eprintln!("connected as {}", config.monitor_id);
    let (mut write, mut read) = socket.split();
    let mut heartbeat = tokio::time::interval(config.heartbeat);
    let mut last_ack = Instant::now();

    loop {
        tokio::select! {
            _ = stop.changed() => {
                let _ = write.send(Message::Close(None)).await;
                return Ok(Some(RunOutcome::Stopped));
            }
            _ = update_tick.tick() => {
                if install_update().await.unwrap_or_else(|error| { eprintln!("update check failed: {error}"); false }) {
                    let _ = write.send(Message::Close(None)).await;
                    return Ok(Some(RunOutcome::Updated));
                }
            }
            _ = heartbeat.tick() => {
                if last_ack.elapsed() >= config.heartbeat.saturating_mul(3) {
                    return Err("heartbeat acknowledgement timed out".into());
                }
                let body = serde_json::json!({
                    "type": "heartbeat",
                    "device_id": config.monitor_id,
                    "agent_version": VERSION,
                    "sent_at": now_ms(),
                }).to_string();
                write.send(Message::Text(body.into())).await?;
            }
            message = read.next() => match message {
                Some(Ok(message)) if is_heartbeat_ack(&message) => last_ack = Instant::now(),
                Some(Ok(Message::Ping(payload))) => write.send(Message::Pong(payload)).await?,
                Some(Ok(Message::Close(_))) | None => return Ok(None),
                Some(Err(error)) => return Err(error.into()),
                _ => {},
            }
        }
    }
}

fn is_heartbeat_ack(message: &Message) -> bool {
    matches!(message, Message::Text(text) if serde_json::from_str::<serde_json::Value>(text.as_ref())
        .ok().and_then(|value| value.get("type")?.as_str().map(str::to_owned)).as_deref() == Some("heartbeat_ack"))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(test)]
mod heartbeat_tests {
    use super::{Message, is_heartbeat_ack};

    #[test]
    fn accepts_only_heartbeat_ack_messages() {
        assert!(is_heartbeat_ack(&Message::Text(
            r#"{"type":"heartbeat_ack"}"#.into()
        )));
        assert!(!is_heartbeat_ack(&Message::Text(
            r#"{"type":"heartbeat"}"#.into()
        )));
        assert!(!is_heartbeat_ack(&Message::Text("not json".into())));
    }
}

async fn install_update() -> Result<bool, Error> {
    match updater::find_update().await? {
        Some(release) => {
            eprintln!("installing monitor-agent {}", release.version);
            updater::install(release).await?;
            Ok(true)
        }
        None => Ok(false),
    }
}

fn restart_interactive() -> Result<(), Error> {
    Command::new(env::current_exe()?).arg("run").spawn()?;
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Error> {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.as_slice() {
        [command] if command == "version" || command == "--version" || command == "-V" => {
            println!("{VERSION}");
        }
        [command, flag] if command == "update" && flag == "--check" => {
            match updater::find_update().await? {
                Some(release) => println!("update available: {}", release.version),
                None => println!("monitor-agent {VERSION} is current"),
            }
        }
        [command] if command == "update" => {
            if install_update().await? {
                println!("updated; restart the service to run the new version");
            } else {
                println!("monitor-agent {VERSION} is current");
            }
        }
        [command] if command == "service" => {
            #[cfg(windows)]
            windows_service_host::start()?;
            #[cfg(not(windows))]
            return Err("the service command is only available on Windows".into());
        }
        _ if args.is_empty() || args == ["run"] => {
            let (_stop_tx, stop_rx) = watch::channel(false);
            if run_agent(stop_rx).await? == RunOutcome::Updated {
                if env::var("MONITOR_AGENT_SUPERVISED").as_deref() == Ok("1") {
                    std::process::exit(75);
                }
                restart_interactive()?;
            }
        }
        _ => return Err("usage: monitor-agent [run|service|version|update [--check]]".into()),
    }
    Ok(())
}

mod updater {
    use std::{
        fs::{self, OpenOptions},
        io::Write,
        path::PathBuf,
    };

    use semver::Version;
    use serde::Deserialize;
    use sha2::{Digest, Sha256};

    use super::{Error, VERSION};

    const LATEST_RELEASE: &str =
        "https://api.github.com/repos/inds-space/infra-monitoring-oss/releases/latest";

    #[derive(Deserialize)]
    struct Release {
        tag_name: String,
        draft: bool,
        prerelease: bool,
        assets: Vec<Asset>,
    }

    #[derive(Clone, Deserialize)]
    struct Asset {
        name: String,
        url: String,
    }

    pub struct AvailableRelease {
        pub version: Version,
        binary: Asset,
        checksums: Asset,
    }

    fn token() -> Option<String> {
        std::env::var("MONITOR_AGENT_GITHUB_TOKEN")
            .or_else(|_| std::env::var("GITHUB_TOKEN"))
            .ok()
    }

    fn client() -> Result<reqwest::Client, Error> {
        Ok(reqwest::Client::builder()
            .user_agent(format!("monitor-agent/{VERSION}"))
            .build()?)
    }

    fn request(client: &reqwest::Client, url: &str, accept: &str) -> reqwest::RequestBuilder {
        let request = client.get(url).header("accept", accept);
        match token() {
            Some(token) => request.bearer_auth(token),
            None => request,
        }
    }

    pub async fn find_update() -> Result<Option<AvailableRelease>, Error> {
        if std::env::var("MONITOR_AGENT_AUTO_UPDATE").as_deref() != Ok("1") {
            return Ok(None);
        }
        let client = client()?;
        let release: Release = request(&client, LATEST_RELEASE, "application/vnd.github+json")
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        if release.draft || release.prerelease {
            return Ok(None);
        }
        let version = Version::parse(release.tag_name.trim_start_matches('v'))?;
        if version <= Version::parse(VERSION)? {
            return Ok(None);
        }
        let wanted = asset_name()?;
        let binary = release
            .assets
            .iter()
            .find(|asset| asset.name == wanted)
            .cloned()
            .ok_or_else(|| format!("release asset {wanted} is missing"))?;
        let checksums = release
            .assets
            .iter()
            .find(|asset| asset.name == "SHA256SUMS")
            .cloned()
            .ok_or("release asset SHA256SUMS is missing")?;
        Ok(Some(AvailableRelease {
            version,
            binary,
            checksums,
        }))
    }

    pub async fn install(release: AvailableRelease) -> Result<(), Error> {
        let client = client()?;
        let checksums = String::from_utf8(
            request(&client, &release.checksums.url, "application/octet-stream")
                .send()
                .await?
                .error_for_status()?
                .bytes()
                .await?
                .to_vec(),
        )?;
        let expected = checksum_for(&checksums, &release.binary.name)
            .ok_or_else(|| format!("checksum for {} is missing", release.binary.name))?;
        let bytes = request(&client, &release.binary.url, "application/octet-stream")
            .send()
            .await?
            .error_for_status()?
            .bytes()
            .await?;
        let actual = hex(&Sha256::digest(&bytes));
        if actual != expected.to_ascii_lowercase() {
            return Err(format!("checksum mismatch: expected {expected}, got {actual}").into());
        }

        let path = temporary_path(&release.version);
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
        }
        let replace_result = self_replace::self_replace(&path);
        let _ = fs::remove_file(&path);
        replace_result?;
        Ok(())
    }

    fn temporary_path(version: &Version) -> PathBuf {
        std::env::temp_dir().join(format!(
            "monitor-agent-{}-{version}.new",
            std::process::id()
        ))
    }

    fn asset_name() -> Result<&'static str, Error> {
        match (std::env::consts::OS, std::env::consts::ARCH) {
            ("windows", "x86_64") => Ok("monitor-agent-windows-x86_64.exe"),
            ("linux", "x86_64") => Ok("monitor-agent-linux-x86_64"),
            ("linux", "aarch64") => Ok("monitor-agent-linux-aarch64"),
            (os, arch) => Err(format!("updates are unsupported on {os}/{arch}").into()),
        }
    }

    fn checksum_for(contents: &str, name: &str) -> Option<String> {
        contents.lines().find_map(|line| {
            let mut parts = line.split_whitespace();
            let hash = parts.next()?;
            let filename = parts.next()?.trim_start_matches('*');
            (filename == name).then(|| hash.to_string())
        })
    }

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    #[cfg(test)]
    mod tests {
        use super::checksum_for;

        #[test]
        fn finds_exact_checksum_entry() {
            let sums = "aaaa  other\nbbbb *monitor-agent-linux-x86_64\n";
            assert_eq!(
                checksum_for(sums, "monitor-agent-linux-x86_64").as_deref(),
                Some("bbbb")
            );
            assert_eq!(checksum_for(sums, "monitor-agent-linux-aarch64"), None);
        }
    }
}

#[cfg(windows)]
mod windows_service_host {
    use std::{ffi::OsString, time::Duration};

    use tokio::sync::watch;
    use windows_service::{
        define_windows_service,
        service::{
            ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus,
            ServiceType,
        },
        service_control_handler::{self, ServiceControlHandlerResult},
        service_dispatcher,
    };

    use super::{Error, RunOutcome, run_agent};

    const NAME: &str = "monitor-agent";
    define_windows_service!(ffi_service_main, service_main);

    pub fn start() -> Result<(), Error> {
        service_dispatcher::start(NAME, ffi_service_main)?;
        Ok(())
    }

    fn service_main(_arguments: Vec<OsString>) {
        if let Err(error) = run() {
            eprintln!("service failed: {error}");
        }
    }

    fn run() -> Result<(), Error> {
        let (stop_tx, stop_rx) = watch::channel(false);
        let handler = move |control| match control {
            ServiceControl::Stop => {
                let _ = stop_tx.send(true);
                ServiceControlHandlerResult::NoError
            }
            ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
            _ => ServiceControlHandlerResult::NotImplemented,
        };
        let status = service_control_handler::register(NAME, handler)?;
        status.set_service_status(ServiceStatus {
            service_type: ServiceType::OWN_PROCESS,
            current_state: ServiceState::Running,
            controls_accepted: ServiceControlAccept::STOP,
            exit_code: ServiceExitCode::Win32(0),
            checkpoint: 0,
            wait_hint: Duration::ZERO,
            process_id: None,
        })?;
        let runtime = tokio::runtime::Runtime::new()?;
        let outcome = runtime.block_on(run_agent(stop_rx))?;
        status.set_service_status(ServiceStatus {
            service_type: ServiceType::OWN_PROCESS,
            current_state: ServiceState::Stopped,
            controls_accepted: ServiceControlAccept::empty(),
            exit_code: if outcome == RunOutcome::Updated {
                ServiceExitCode::ServiceSpecific(75)
            } else {
                ServiceExitCode::Win32(0)
            },
            checkpoint: 0,
            wait_hint: Duration::ZERO,
            process_id: None,
        })?;
        Ok(())
    }
}
